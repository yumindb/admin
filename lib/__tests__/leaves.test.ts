import { describe, expect, it } from "vitest";
import { LEAVE_DAY, OFFICE_LEAVE_DAY } from "@/lib/leave";
import { leaveCloseChecks, leaveCuts, type CloseLeave } from "@/lib/leaves/close";
import {
  NOT_QUALIFIED,
  attendanceRows,
  checkLeave,
  leaveSpan,
  leaveTitle,
  leftDays,
  lengthText,
  overLimit,
  payRatio,
  periodText,
  signFacts,
  typesFor,
  type DayContext,
  type LeaveInput,
  type LeaveRules,
  type PastLeave,
} from "@/lib/leaves/rules";
import { monthlyBase } from "@/lib/payroll/new-pay";
import type { PayProfile } from "@/lib/payroll/pay-profiles";
import { LeaveLimitsSchema, LeavePayRatiosSchema } from "@/lib/payroll/settings";

// 2027-01-04 是週一
const holidays = new Map([
  ["2027-01-01", false],
  ["2027-01-16", true], // 補班的週六
]);
const monthly: DayContext = { payType: "monthly", holidays, dayOffs: new Set() };
const daily: DayContext = { payType: "daily", holidays, dayOffs: new Set(["2027-01-06"]) };
const limits = LeaveLimitsSchema.parse({});
const ratios = LeavePayRatiosSchema.parse({});

const rules = (over: Partial<LeaveRules> = {}): LeaveRules => ({
  ...monthly,
  today: "2027-01-04",
  work: LEAVE_DAY,
  limits,
  past: [],
  annual: { hiredOn: "2024-01-01", leaves: [], noted: [], before: null },
  comp: null,
  ...over,
});
const input = (over: Partial<LeaveInput> = {}): LeaveInput => ({
  type: "personal",
  from: "2027-01-05",
  to: "2027-01-05",
  part: "all",
  t1: "08:00",
  t2: "10:00",
  otherName: "",
  relative: null,
  stop: null,
  reason: "家裡有事",
  phone: "0900",
  agentId: "a",
  note: "",
  hasProof: false,
  ...over,
});
const error = (l: Partial<LeaveInput>, r: Partial<LeaveRules> = {}) => {
  const res = checkLeave(input(l), rules(r));
  return res.ok ? null : res.error;
};
const past = (type: PastLeave["type"], from: string, days: number): PastLeave => ({
  type,
  from,
  days,
  startAt: `${from}T08:00:00+08:00`,
  endAt: `${from}T17:00:00+08:00`,
});

describe("請幾天", () => {
  const span = (over: Partial<Parameters<typeof leaveSpan>[0]>, ctx = monthly, work = LEAVE_DAY) =>
    leaveSpan({ type: "personal", from: "2027-01-05", to: "2027-01-05", part: "all", t1: "08:00", t2: "10:00", ...over }, ctx, work);

  it("只算本來要上班的日子;補班的週六算、放假的週五不算", () => {
    expect(span({ from: "2027-01-01", to: "2027-01-11" }).days).toBe(6);
    expect(span({ from: "2027-01-15", to: "2027-01-18" }).days).toBe(3);
    expect(span({ from: "2027-01-09", to: "2027-01-09" }).hours).toBe(0);
  });
  it("日薪人員:沒有標排休的每一天", () => {
    expect(span({ type: "sick", from: "2027-01-05", to: "2027-01-10" }, daily).days).toBe(5);
  });
  it("產假、留職停薪算日曆天", () => {
    expect(span({ type: "maternity", from: "2027-01-04", to: "2027-04-11" }).days).toBe(98);
    expect(span({ type: "unpaid", from: "2027-01-01", to: "2027-01-31" }).days).toBe(31);
  });
  it("半天都是 0.5 天,辦公室的上午也一樣;自訂時間只算上班時間裡的", () => {
    expect(span({ part: "am" }).hours).toBe(4);
    expect(span({ part: "am" }, monthly, OFFICE_LEAVE_DAY)).toMatchObject({ days: 0.5, startAt: "2027-01-05T08:30:00+08:00", endAt: "2027-01-05T12:00:00+08:00" });
    expect(span({ part: "time", t1: "06:00", t2: "10:00" }).hours).toBe(2);
    expect(span({ part: "time", t1: "18:00", t2: "20:00" }).hours).toBe(0);
  });
  it("畫面上的文字", () => {
    const one = { type: "personal" as const, from: "2027-01-05", to: "2027-01-05", part: "time" as const, startAt: "2027-01-05T08:00:00+08:00", endAt: "2027-01-05T10:00:00+08:00", days: 0.25 };
    expect([periodText(one), lengthText(one)]).toEqual(["1/5（二） 08:00–10:00", "2 小時"]);
    expect(periodText({ ...one, to: "2027-01-08" })).toBe("1/5（二）到 1/8（五）");
    expect(leaveTitle({ leave_type: "sick", pay_type: "daily" })).toBe("生病");
    expect(leaveTitle({ leave_type: "other", pay_type: "monthly", other_name: "開庭" })).toBe("其他（開庭）");
  });
});

describe("送出前的檢查", () => {
  it("日薪只有四種;月薪要選代理人", () => {
    expect(typesFor("daily")).toEqual(["absence", "sick", "injury", "unpaid"]);
    expect(error({}, daily)).toBe("先選請假類別");
    expect(error({ agentId: null })).toBe("要選代理人");
    expect(error({ type: "sick", agentId: null }, daily)).toBeNull();
  });
  it("一定要附的證明", () => {
    expect(error({ type: "marriage" })).toBe("要附喜帖或結婚登記");
    expect(error({ type: "marriage", hasProof: true })).toBeNull();
    expect(error({ type: "sick" })).toBeNull();
  });
  it("同一段時間不能請兩次;上午請過,下午還能請", () => {
    const am = { ...past("sick", "2027-01-05", 0.5), endAt: "2027-01-05T12:00:00+08:00" };
    expect(error({}, { past: [am] })).toBe("這段時間已經請過假了");
    expect(error({ part: "pm" }, { past: [am] })).toBeNull();
  });
  it("超過天數擋下來,訊息不帶上限;病假寫了備註可以超過", () => {
    const used = [past("personal", "2027-01-04", 14)];
    const msg = error({}, { past: used });
    expect(msg).toContain("超過可以請的天數");
    expect(msg).not.toMatch(/\d/);
    const sick = [past("sick", "2027-01-04", 30)];
    expect(error({ type: "sick" }, { past: sick })).toContain("備註");
    expect(error({ type: "sick", note: "住院" }, { past: sick })).toBeNull();
  });
  it("特休照年資:滿三年 14 天;沒有到職日不擋", () => {
    const annual = { hiredOn: "2024-01-01", leaves: Array.from({ length: 13 }, (_, i) => ({ date: `2027-02-${10 + i}`, days: 1 })), noted: [], before: null };
    expect(error({ type: "annual", from: "2027-01-05", to: "2027-01-05" }, { annual })).toBeNull();
    expect(error({ type: "annual", from: "2027-01-05", to: "2027-01-06" }, { annual })).toBe("特休只剩 1 天");
    expect(error({ type: "annual", to: "2027-01-08" }, { annual: { ...annual, hiredOn: null } })).toBeNull();
  });
  it("補休只能半天、全天,不能超過剩下的", () => {
    const comp = { rows: [], left: 4, overdue: 0, next: null, short: 0 };
    expect(error({ type: "comp", part: "time" }, { comp })).toContain("半天為單位");
    expect(error({ type: "comp" }, { comp: null })).toContain("目前不能請");
    expect(error({ type: "comp" }, { comp })).toContain("補休只剩");
  });
  it("育嬰留停:到職未滿半年不能申請,只說資格不符", () => {
    const annual = { hiredOn: "2026-10-01", leaves: [], noted: [], before: null };
    expect(error({ type: "unpaid", stop: "parental", to: "2027-03-31" }, { annual })).toBe(NOT_QUALIFIED);
    expect(error({ type: "unpaid", stop: "sick", to: "2027-03-31" }, { annual })).toBeNull();
  });
});

describe("還能請幾天", () => {
  it("家庭照顧假併入事假", () => {
    const r = { limits, past: [past("personal", "2027-02-01", 10), past("family_care", "2027-03-01", 2)] };
    expect(leftDays({ type: "personal", from: "2027-05-01" }, r)).toBe(2);
    expect(leftDays({ type: "family_care", from: "2027-05-01" }, r)).toBe(2);
    expect(leftDays({ type: "personal", from: "2028-05-01" }, r)).toBe(14);
  });
  it("生理假看當月;喪假看親屬", () => {
    const r = { limits, past: [past("menstrual", "2027-02-01", 1)] };
    expect(overLimit("menstrual", { from: "2027-02-20", days: 1 }, r)).toBe(true);
    expect(overLimit("menstrual", { from: "2027-03-01", days: 1 }, r)).toBe(false);
    expect(leftDays({ type: "bereavement", from: "2027-02-01", relative: "far" }, r)).toBe(3);
  });
  it("簽核的人看得到薪水、上限與法律規定", () => {
    const l = { from: "2027-01-05", to: "2027-01-05", days: 1, relative: null, stop: null };
    const f = signFacts({ ...l, type: "menstrual" }, rules(), ratios);
    expect(f.rows.map((r) => r.label)).toEqual(["薪水", "上限", "請完剩下"]);
    expect(f.notes.join()).toContain("不能拒絕");
    expect(signFacts({ ...l, type: "annual" }, rules({ annual: { hiredOn: null, leaves: [], noted: [], before: null } }), ratios).notes[0]).toContain("沒有到職日");
  });
});

describe("核准之後", () => {
  it("整天寫進出勤,半天不寫;兩張半天湊滿一天才寫", () => {
    const l = { type: "personal" as const, from: "2027-01-05", to: "2027-01-05", part: "am" as const, days: 0.5 };
    expect(attendanceRows(l, monthly, [])).toEqual([]);
    expect(attendanceRows(l, monthly, [{ type: "sick", days: 0.5 }])).toEqual([{ date: "2027-01-05", note: "病假、事假" }]);
    expect(attendanceRows({ ...l, from: "2027-01-08", to: "2027-01-11", part: "all", days: 2 }, monthly, []).map((r) => r.date)).toEqual([
      "2027-01-08",
      "2027-01-11",
    ]);
  });

  const pay = (amount: number, from: string, employment_type: PayProfile["employment_type"] = "monthly"): PayProfile => ({
    id: from,
    user_id: "u",
    employment_type,
    amount,
    effective_from: from,
    note: null,
    created_by: null,
    created_at: `${from}T00:00:00Z`,
  });
  const facts = { hiredOn: "2024-01-01", payProfiles: [pay(36000, "2024-01-01")], holidays, ratios, divisor: 30 };
  const cut = (leave_type: CloseLeave["leave_type"], from: string, to: string, days: number, over = {}) =>
    leaveCuts({ leave_type, pay_type: "monthly", from, to, days }, { ...facts, ...over });

  it("最多可以扣多少:月薪 ÷ 30 × 天數 ×(1 − 給薪比例),跨月分開", () => {
    expect(cut("personal", "2027-01-05", "2027-01-05", 1)).toMatchObject([{ month: "2027-01", days: 1, amount: 1200 }]);
    expect(cut("sick", "2027-01-05", "2027-01-05", 0.5)).toMatchObject([{ amount: 300 }]);
    expect(cut("personal", "2027-01-28", "2027-02-02", 4).map((c) => [c.month, c.days, c.amount])).toEqual([
      ["2027-01", 2, 2400],
      ["2027-02", 2, 2400],
    ]);
    expect(cut("annual", "2027-01-05", "2027-01-05", 1)).toEqual([]);
  });
  it("產假:到職未滿半年給一半", () => {
    expect(payRatio("maternity", ratios, 3)).toBe(0.5);
    expect(payRatio("maternity", ratios, 8)).toBe(1);
  });
  it("留職停薪:1/16 到 3/31,1 月底薪 16,800、2 月 0", () => {
    const base = (monthEnd: string) =>
      monthlyBase({
        payProfiles: facts.payProfiles,
        employment: { hired_on: "2024-01-01", left_on: null, stops: [{ from: "2027-01-16", to: "2027-03-31" }] },
        current: 36000,
        monthEnd,
        divisor: 30,
      });
    expect(base("2027-01-31")).toMatchObject({ base: 16800, stopDays: 16 });
    expect(base("2027-02-28").base).toBe(0);
    expect(base("2027-04-30")).toMatchObject({ base: 36000, stopDays: 0 });
  });
  it("結算前提醒:還沒簽完、半天沒點名、該扣還沒記", () => {
    const leave = (over: Partial<CloseLeave>): CloseLeave => ({
      id: "1",
      applicant_id: "u",
      applicant: "甲",
      leave_type: "personal",
      pay_type: "monthly",
      other_name: null,
      relative: null,
      stop_reason: null,
      from: "2027-01-05",
      to: "2027-01-05",
      part: "am",
      days: 0.5,
      status: "approved",
      ...over,
    });
    const checks = (leaves: CloseLeave[], cutIds: string[] = [], recorded = new Map<string, number>()) =>
      leaveCloseChecks({
        month: "2027-01",
        leaves,
        cut: new Set(cutIds),
        people: new Map([["u", { hiredOn: facts.hiredOn, payProfiles: facts.payProfiles }]]),
        recorded,
        holidays,
        ratios,
        divisor: 30,
      });
    expect(checks([leave({})])).toEqual({
      pending: [],
      half: [{ name: "甲", dates: ["2027-01-05"] }],
      uncut: [{ name: "甲", title: "事假", amount: 600 }],
    });
    expect(checks([leave({})], ["1"], new Map([["u|2027-01-05", 0.5]]))).toEqual({ pending: [], half: [], uncut: [] });
    expect(checks([leave({ status: "pending" })]).pending).toEqual(["甲"]);
    expect(checks([leave({ applicant_id: "x", status: "pending" })]).pending).toEqual([]);
  });
});
