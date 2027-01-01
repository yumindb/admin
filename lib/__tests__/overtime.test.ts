import { describe, expect, it } from "vitest";
import { compLedger, compPayout, compUsableOn, overdueRows } from "@/lib/overtime/comp";
import {
  checkOvertime,
  overtimeDayKind,
  overtimeHours,
  parseHm,
  type OvertimeContext,
  type OvertimeRow,
} from "@/lib/overtime/form";
import { firstOpenMonth } from "@/lib/overtime/settle";
import { compSlotHours, LEAVE_DAY, OFFICE_LEAVE_DAY } from "@/lib/leave";
import { convertClockDay, summarizeClocks } from "@/lib/payroll/attendance-days";
import type { PayProfile } from "@/lib/payroll/pay-profiles";

const hm = (s: string) => parseHm(s)!;
const none = { holidays: new Map<string, boolean>(), recorded: new Map<string, number>() };

// 2027-01-04 是週一
const ctx = (over: Partial<OvertimeContext> = {}): OvertimeContext => ({
  ...none,
  today: "2027-01-06",
  payType: "daily",
  workDay: { start: hm("08:00"), end: hm("17:00") },
  existing: [],
  rules: { lateDays: 7, weekdayCap: 4, offDayCap: 12, monthCap: 46 },
  punches: null,
  ...over,
});
const row = (date: string, start: string, end: string, reason = "三樓配管趕進度"): OvertimeRow => ({
  date,
  start: hm(start),
  end: hm(end),
  reason,
});
const errorOf = (r: OvertimeRow, over?: Partial<OvertimeContext>) => checkOvertime([r], ctx(over))[0].error;

describe("加班時數", () => {
  it("扣中午、每滿半小時算一次", () => {
    expect(overtimeHours(hm("17:00"), hm("19:00"))).toBe(2);
    expect(overtimeHours(hm("17:00"), hm("18:50"))).toBe(1.5);
    expect(overtimeHours(hm("08:00"), hm("17:00"))).toBe(8);
    expect(overtimeHours(hm("12:00"), hm("13:00"))).toBe(0);
    expect(overtimeHours(hm("20:00"), hm("24:00"))).toBe(4);
    expect(overtimeHours(hm("19:00"), hm("17:00"))).toBe(0);
  });
  it("看不懂的時間", () => {
    expect(parseHm("24:30")).toBeNull();
    expect(parseHm("8:75")).toBeNull();
    expect(parseHm("abc")).toBeNull();
  });
});

describe("那一天算哪一種", () => {
  it("月薪:週六是假日加班、週日一定要休息", () => {
    expect(overtimeDayKind("2027-01-08", "monthly", none)).toBe("weekday");
    expect(overtimeDayKind("2027-01-09", "monthly", none)).toBe("rest");
    expect(overtimeDayKind("2027-01-10", "monthly", none)).toBe("weekly");
  });
  it("假日行事曆優先:國定假日、補班日", () => {
    const holidays = new Map([
      ["2027-01-01", false],
      ["2027-01-09", true],
    ]);
    expect(overtimeDayKind("2027-01-01", "monthly", { ...none, holidays })).toBe("holiday");
    expect(overtimeDayKind("2027-01-09", "monthly", { ...none, holidays })).toBe("weekday");
  });
  it("日薪:一週先算 5 天平日,第 6 天假日加班,第 7 天要休息", () => {
    expect(overtimeDayKind("2027-01-09", "daily", none)).toBe("rest"); // 週一到週五當成有上班
    expect(overtimeDayKind("2027-01-10", "daily", none)).toBe("rest"); // 週六沒登記 = 沒上班
    expect(overtimeDayKind("2027-01-10", "daily", { ...none, recorded: new Map([["2027-01-09", 1]]) })).toBe("weekly");
    // 週三沒來 → 週六還是平日
    expect(overtimeDayKind("2027-01-09", "daily", { ...none, recorded: new Map([["2027-01-06", 0]]) })).toBe("weekday");
    // 國定假日占掉 1 天,就算登記是沒來
    const wed = { holidays: new Map([["2027-01-06", false]]), recorded: new Map([["2027-01-06", 0]]) };
    expect(overtimeDayKind("2027-01-09", "daily", wed)).toBe("rest");
  });
});

describe("加班單檢查", () => {
  it("正常的可以送", () => {
    const [c] = checkOvertime([row("2027-01-07", "17:00", "19:00")], ctx());
    expect(c).toEqual({ kind: "weekday", hours: 2, late: false, error: null });
  });
  it("平日上班時間不能算加班,早到的可以", () => {
    expect(errorOf(row("2027-01-07", "16:00", "19:00"))).toContain("上班時間");
    expect(errorOf(row("2027-01-07", "07:00", "08:00"))).toBeNull();
  });
  it("第 7 天、日期太遠、時間顛倒、不到半小時", () => {
    expect(errorOf(row("2027-01-10", "08:00", "12:00"), { payType: "monthly" })).toContain("一定要休息");
    expect(errorOf(row("2027-06-01", "17:00", "19:00"))).toContain("60 天");
    expect(errorOf(row("2027-01-07", "19:00", "17:00"))).toContain("24:00");
    expect(errorOf(row("2027-01-07", "17:00", "17:20"))).toContain("半小時");
    expect(errorOf(row("", "17:00", "19:00"))).toBe("請選日期");
    expect(errorOf(row("2027-02-30", "17:00", "19:00"))).toBe("請選日期");
  });
  it("事後補單:過了天數不行、原因要夠長、要有打卡", () => {
    const why = "主任臨時要求收尾，把水管接完";
    expect(errorOf(row("2026-12-29", "17:00", "19:00", why))).toContain("7 天");
    expect(errorOf(row("2027-01-05", "17:00", "19:00", "趕工"))).toContain("10 個字");
    expect(checkOvertime([row("2027-01-05", "17:00", "19:00", why)], ctx())[0]).toMatchObject({ late: true, error: null });
    const punches = new Map([["2027-01-05", [[hm("08:00"), hm("18:30")] as const]]]);
    expect(errorOf(row("2027-01-05", "17:00", "19:00", why), { punches })).toBeNull();
    expect(errorOf(row("2027-01-05", "19:00", "20:00", why), { punches })).toContain("補登打卡");
    expect(errorOf(row("2027-01-04", "17:00", "19:00", why), { punches })).toContain("補登打卡");
    // 今天、以後的不用打卡
    expect(errorOf(row("2027-01-06", "17:00", "19:00"), { punches })).toBeNull();
  });
  it("重複的時段:跟之前的單、同一張單的另一列", () => {
    const existing = [{ date: "2027-01-07", start: hm("17:00"), end: hm("18:00"), kind: "weekday" as const, hours: 1 }];
    expect(errorOf(row("2027-01-07", "17:30", "19:00"), { existing })).toContain("已經申請過");
    expect(errorOf(row("2027-01-07", "18:00", "19:00"), { existing })).toBeNull();
    const two = checkOvertime([row("2027-01-07", "17:00", "19:00"), row("2027-01-07", "18:00", "20:00")], ctx());
    expect(two.map((c) => c.error !== null)).toEqual([false, true]);
  });
  it("每天、每月的上限;國定假日不占每月上限", () => {
    expect(errorOf(row("2027-01-07", "17:00", "21:30"))).toContain("最多 4 小時");
    const existing = [{ date: "2027-01-05", start: hm("17:00"), end: hm("19:00"), kind: "weekday" as const, hours: 45 }];
    expect(errorOf(row("2027-01-07", "17:00", "19:00"), { existing })).toContain("每月上限 46");
    expect(errorOf(row("2027-02-01", "17:00", "19:00"), { existing })).toBeNull();
    const holidays = new Map([["2027-01-07", false]]);
    expect(errorOf(row("2027-01-07", "08:00", "17:00"), { existing, holidays })).toBeNull();
  });
});

describe("打卡配加班單", () => {
  const day = (from: string, to: string) => [[hm(from), hm(to)] as [number, number]];
  const form = (from: string, to: string, off?: boolean) => ({ windows: day(from, to), ...(off ? { off } : {}) });
  it("現場:下班一小時內打卡,有單才算;早到有單才算", () => {
    expect(convertClockDay(day("08:00", "17:50"), "site").otHours).toBe(0);
    expect(convertClockDay(day("08:00", "17:50"), "site", form("17:00", "19:00")).otHours).toBe(0.5);
    expect(convertClockDay(day("07:00", "17:00"), "site").otHours).toBe(0);
    expect(convertClockDay(day("07:00", "17:00"), "site", form("07:00", "08:00"))).toMatchObject({ otHours: 1, days: 1 });
  });
  it("現場:超過一小時才下班,不看單子也算,不會重複", () => {
    expect(convertClockDay(day("08:00", "20:00"), "site").otHours).toBe(3);
    expect(convertClockDay(day("08:00", "20:00"), "site", form("17:00", "19:00")).otHours).toBe(3);
  });
  it("辦公室:只算單子上的時段;沒有單就標出來", () => {
    expect(convertClockDay(day("08:30", "20:30"), "office")).toMatchObject({ otHours: 0, noForm: 3 });
    const c = convertClockDay(day("08:30", "20:30"), "office", form("17:30", "19:30"));
    expect(c.otHours).toBe(2);
    expect(c.noForm).toBeUndefined();
    expect(convertClockDay(day("08:30", "18:00"), "office").noForm).toBeUndefined();
  });
  it("月薪人員放假的日子:整段都是加班,扣中午,不算出勤", () => {
    expect(convertClockDay(day("08:00", "17:00"), "office", form("08:30", "17:30", true))).toMatchObject({
      days: 0,
      otHours: 7.5,
      unsure: false,
    });
  });
  it("summarizeClocks 照「人|日期」套用", () => {
    const at = (t: string) => `2027-01-07T${t}:00+08:00`;
    const events = [
      { user_id: "a", event_type: "clock_in", created_at: at("08:00") },
      { user_id: "a", event_type: "clock_out", created_at: at("17:40") },
    ];
    expect(summarizeClocks(events, () => "site")["a|2027-01-07"].otHours).toBe(0);
    expect(summarizeClocks(events, () => "site", { "a|2027-01-07": form("17:00", "18:00") })["a|2027-01-07"].otHours).toBe(0.5);
  });
});

describe("補休餘額", () => {
  const entries = [
    { date: "2027-01-05", hours: 3 },
    { date: "2027-03-02", hours: 4 },
    { date: "2028-01-04", hours: 2 },
  ];
  const make = (over: Partial<Parameters<typeof compLedger>[0]> = {}) =>
    compLedger({ entries, leaves: [], payouts: [], today: "2027-04-01", ...over });

  it("先賺的先用;只能用同一年、那天以前的", () => {
    const l = make({ leaves: [{ date: "2027-03-10", hours: 4 }] });
    expect(l.rows.map((r) => r.left)).toEqual([0, 3, 2]);
    expect(l.left).toBe(5);
    expect(l.next).toEqual({ due: "2027-12-31", hours: 3 });
    expect(compUsableOn(l, "2027-02-01")).toBe(0);
    expect(compUsableOn(l, "2027-03-20")).toBe(3);
    expect(compUsableOn(l, "2028-02-01")).toBe(2);
  });
  it("過年之後沒休完的算過期,不能再休", () => {
    const l = make({ today: "2028-01-10" });
    expect([l.left, l.overdue]).toEqual([2, 7]);
    expect(compUsableOn(l, "2028-01-10")).toBe(2);
  });
  it("自動改發的只有過期那幾批,今年的不動", () => {
    const l = make({ today: "2028-01-10" });
    expect(overdueRows(l, "2028-01-10").map((r) => r.left)).toEqual([3, 4]);
    expect(overdueRows(make({ today: "2027-12-31" }), "2027-12-31")).toEqual([]);
  });
  it("結清過的扣掉;刪掉結清就回來", () => {
    const payouts = [{ lines: [{ date: "2027-01-05", hours: 3 }] }];
    expect(make({ payouts }).left).toBe(6);
    expect(make().left).toBe(9);
  });
  it("事後把加班改少、或休的比賺的多 → short", () => {
    expect(make({ payouts: [{ lines: [{ date: "2027-01-05", hours: 4 }] }] }).short).toBe(1);
    expect(make({ payouts: [{ lines: [{ date: "2027-02-02", hours: 2 }] }] }).short).toBe(2);
    expect(make({ leaves: [{ date: "2027-01-20", hours: 8 }] }).short).toBe(5);
    expect(make().short).toBe(0);
  });
  it("結清金額:照加班那天的月薪,前 2 小時 4/3、之後 5/3,用掉一部分照比例", () => {
    const pay = (amount: number, from: string): PayProfile =>
      ({ id: from, user_id: "u", employment_type: "monthly", amount, effective_from: from, note: null, created_by: null, created_at: `${from}T00:00:00Z` }) as PayProfile;
    const profiles = [pay(36000, "2026-01-01"), pay(48000, "2027-03-01")];
    const l = make({ entries: entries.slice(0, 2), leaves: [{ date: "2027-02-01", hours: 0 }] });
    // 150 × (2×4/3 + 1×5/3) = 650;200 × (2×4/3 + 2×5/3) = 1200
    expect(compPayout(l.rows, profiles, 48000, 30, 8)).toMatchObject({ amount: 1850, hours: 7 });
    const used = make({ entries: [{ date: "2027-03-02", hours: 4 }], leaves: [{ date: "2027-03-10", hours: 2 }] });
    expect(compPayout(used.rows, profiles, 48000, 30, 8)).toEqual({ amount: 600, hours: 2, lines: [{ date: "2027-03-02", hours: 2 }] });
  });
});

describe("補休假單與結清月份", () => {
  it("只能全天、上午、下午", () => {
    const h = (a: string, b: string, day = LEAVE_DAY) => compSlotHours(`2027-01-07T${a}`, `2027-01-07T${b}`, day);
    expect([h("08:00", "17:00"), h("08:00", "12:00"), h("13:00", "17:00"), h("09:00", "17:00")]).toEqual([8, 4, 4, 0]);
    expect([h("08:30", "17:30", OFFICE_LEAVE_DAY), h("08:30", "12:00", OFFICE_LEAVE_DAY), h("13:00", "17:30", OFFICE_LEAVE_DAY)]).toEqual([8, 4, 4]);
    expect(compSlotHours("2027-01-07T08:00", "2027-01-08T17:00", LEAVE_DAY)).toBe(0);
  });
  it("從上個月往後找第一個沒鎖的,不早於新制開始", () => {
    expect(firstOpenMonth("2027-01-06", "2027-01", new Set())).toBe("2027-01");
    expect(firstOpenMonth("2027-03-06", "2027-01", new Set())).toBe("2027-02");
    expect(firstOpenMonth("2027-03-06", "2027-01", new Set(["2027-02", "2027-03"]))).toBe("2027-04");
  });
});
