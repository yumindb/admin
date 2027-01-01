import { describe, expect, it } from "vitest";
import { computeSlip, checkBeforeClose, wageDetailText, type PayFormula, type SlipInput } from "../payroll/month-close";
import {
  currentQuarter,
  dayKinds,
  maxWorkDays,
  missingDays,
  missingDaysKey,
  payoutQuarter,
  perfPay,
  perfStatus,
  perfStdDays,
  quarterInput,
  splitRate,
} from "../payroll/new-pay";
import type { PayProfile } from "../payroll/pay-profiles";
import { defaultPayrollSettings, parsePayrollSection } from "../payroll/settings";

describe("季標準天數的對照", () => {
  it("每週休 1 天、國定假日也放假,最多可上幾天", () => {
    // 2027 第 1 季 90 天、13 個週日 → 77;落在週日的假日不會多扣
    const sundays = 13;
    expect(maxWorkDays(2027, 1, [])).toBe(90 - sundays);
    expect(maxWorkDays(2027, 1, ["2027-01-01", "2027-01-03"])).toBe(90 - sundays - 1);
  });
});

const settings = defaultPayrollSettings();
const rules = settings.new_pay;
const formula: PayFormula = {
  dailyHours: 8,
  monthlyDivisorDays: 30,
  otDivisor: 1.33,
  otMultiplier: 1.67,
  newPay: rules,
  otMonthCap: 46,
};

function pay(type: "daily" | "monthly", amount: number, from = "2026-01-01"): PayProfile {
  return {
    id: from,
    user_id: "u",
    employment_type: type,
    amount,
    effective_from: from,
    note: null,
    created_by: null,
    created_at: `${from}T00:00:00Z`,
  };
}

function slip(over: Partial<SlipInput> & Pick<SlipInput, "payProfiles">, monthEnd = "2027-01-31", f = formula) {
  const s = computeSlip(
    {
      user: { id: "u", name: "甲", group: "site" },
      attendance: [],
      lines: [],
      insurance: { user_id: "u", mode: "none", insured_salary: 0, dependents: 0, fixed_amount: 0, note: null },
      ...over,
    },
    monthEnd,
    f,
    settings.insurance,
  );
  if (!s) throw new Error("沒有薪制");
  return s;
}

const day = (d: number, over = {}) => ({ work_date: `2027-01-${String(d).padStart(2, "0")}`, days: 1, ot_hours: 0, ...over });

describe("日薪拆成正常工資與定額假日工資", () => {
  it("定額是 15% 取到 10 元；正常工資不低於最低工資 × 8", () => {
    expect(splitRate(2450, "2027-01-15", rules, 8)).toEqual({ normal: 2080, quota: 370, belowMin: false });
    // 205 × 8 = 1,640，放不下 15% 就縮小
    expect(splitRate(1800, "2027-01-15", rules, 8)).toEqual({ normal: 1640, quota: 160, belowMin: false });
    expect(splitRate(1600, "2027-01-15", rules, 8)).toEqual({ normal: 1600, quota: 0, belowMin: true });
  });
  it("最低工資看那一天", () => {
    expect(splitRate(1600, "2026-12-31", rules, 8).belowMin).toBe(false);
  });
});

describe("一週裡哪一天是休息日、例假", () => {
  const week = ["2027-01-11", "2027-01-12", "2027-01-13", "2027-01-14", "2027-01-15", "2027-01-16", "2027-01-17"];
  it("週一到週日全上：前 5 天平日、第 6 天休息日、第 7 天例假", () => {
    const k = dayKinds(week, [], new Set());
    expect(week.map((d) => k[d])).toEqual(["work", "work", "work", "work", "work", "rest", "weekly"]);
  });
  it("平日休一天、週六補上班，還是平日", () => {
    const k = dayKinds(week.filter((d) => d !== "2027-01-13" && d !== "2027-01-17"), [], new Set());
    expect(k["2027-01-16"]).toBe("work");
  });
  it("國定假日放假也占一天，所以第 5 個上班日就是休息日", () => {
    const k = dayKinds(["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-02"], ["2027-01-01"], new Set(["2027-01-01"]));
    expect(k["2026-12-31"]).toBe("work");
    expect(k["2027-01-02"]).toBe("rest");
  });
});

describe("日薪新制的薪資單", () => {
  const holidays = ["2027-01-01"];
  it("2026 年照舊制，不多不少", () => {
    const s = slip(
      { payProfiles: [pay("daily", 2450)], attendance: [{ work_date: "2026-12-01", days: 1, ot_hours: 1, reported: true }] },
      "2026-12-31",
    );
    expect(s).toMatchObject({ base_pay: 2450, ot_pay: 385, extra: null, extra_total: 0, net_pay: 2835 });
  });
  it("元旦放假有一天假日工資；定額夠付就不用補", () => {
    const s = slip({ payProfiles: [pay("daily", 2450)], attendance: [4, 5, 6, 7, 8, 11].map((d) => day(d)), holidays });
    expect(s.extra).toMatchObject({ holiday_off: 1, holiday_off_pay: 2080, quota_total: 2220, topup: 0 });
    expect(s.net_pay).toBe(6 * 2450);
    expect(wageDetailText(s.rate, s.extra!)).toBe(
      "日薪 2,450 元＝正常工資 2,080＋定額假日工資 370。休息日上班 0 天 0 元、國定假日上班 0 天 0 元、國定假日放假 1 天 2,080 元，假日應付 2,080 元，日薪已含 2,220 元，補 0 元。",
    );
  });
  it("定額不夠付就補差額；標「沒排班」的國定假日不給", () => {
    const attendance = [4, 5].map((d) => day(d));
    const a = slip({ payProfiles: [pay("daily", 2450)], attendance, holidays });
    expect(a.extra?.topup).toBe(2080 - 740);
    const b = slip({
      payProfiles: [pay("daily", 2450)],
      attendance: [{ ...day(1), days: 0, note: "沒排班" }, ...attendance],
      holidays,
    });
    expect(b.extra).toMatchObject({ holiday_off: 0, topup: 0 });
  });
  it("回報獎金 = 合格天數 × 50，並攤進加班的時薪", () => {
    const s = slip({ payProfiles: [pay("daily", 2450)], attendance: [day(4, { reported: true, ot_hours: 2 }), day(5)] });
    expect(s.extra).toMatchObject({ report_days: 1, report_pay: 50 });
    // (2,080 + 25) ÷ 8 × 2 × 4/3 = 701.67 → 702
    expect(s.ot_pay).toBe(702);
    expect(s.net_pay).toBe(4900 + 702 + 50);
  });
  it("第 7 天上班會標出來；加班上限連休息日的時數一起算", () => {
    const s = slip({ payProfiles: [pay("daily", 2450)], attendance: Array.from({ length: 31 }, (_, i) => day(i + 1)) });
    expect(s.flags).toEqual(expect.arrayContaining(["weekly_work", "over_cap"]));
    expect(wageDetailText(s.rate, s.extra!)).toContain("其中例假上班 4 天（1/10、1/17、1/24、1/31）");
  });
  it("到職日以前的國定假日不給假日工資", () => {
    const s = slip({
      user: { id: "u", name: "甲", group: "site", hired_on: "2027-01-04" },
      payProfiles: [pay("daily", 2450)],
      attendance: [day(4)],
      holidays,
    });
    expect(s.extra?.holiday_off).toBe(0);
  });
});

describe("季績效獎金", () => {
  it("2 月發去年第 4 季、5 月發第 1 季；1 月不發", () => {
    expect(payoutQuarter("2027-02")).toMatchObject({ from: "2026-10-01", to: "2026-12-31" });
    expect(payoutQuarter("2027-05")).toMatchObject({ from: "2027-01-01", to: "2027-03-31" });
    expect(payoutQuarter("2027-01")).toBeNull();
    expect(currentQuarter("2027-05")).toMatchObject({ quarter: 2, from: "2027-04-01" });
  });
  it("標準天數沒填的年度沿用最近一年", () => {
    expect(perfStdDays(rules, 2026, 4)).toBe(74);
    expect(perfStdDays(rules, 2027, 1)).toBe(69);
    const r = parsePayrollSection("new_pay", { perf_std: { "2026": [69, 71, 74, 74], "2027": [70, 72, 75, 74] } });
    expect(perfStdDays(r, 2028, 2)).toBe(72);
  });
  it("達標 = 天數 × 200；差半天、有曠職、新人、不適用都沒有", () => {
    const q = { label: "", start: "2026-10-01", days: 74.5, std: 74, absent: false };
    expect(perfPay("ok", q, rules)).toBe(14900);
    expect(perfPay("ok", { ...q, days: 73.5 }, rules)).toBe(0);
    expect(perfPay("ok", { ...q, absent: true }, rules)).toBe(0);
    expect(perfPay(perfStatus(true, "2026-10-02", q.start), q, rules)).toBe(0);
    expect(perfPay(perfStatus(true, "2026-10-01", q.start), q, rules)).toBe(14900);
    expect(perfPay(perfStatus(false, null, q.start), q, rules)).toBe(0);
  });
});

describe("月薪", () => {
  const attendance = [day(5, { ot_hours: 2, ot_comp: false }), day(12, { ot_hours: 3 })];
  it("加班預設一律換補休，就算那天選了給錢也一樣（還沒開放）", () => {
    const s = slip({ payProfiles: [pay("monthly", 36000)], attendance });
    expect(s).toMatchObject({ comp_hours: 5, ot_hours: 0, ot_pay: 0, net_pay: 36000 });
  });
  it("開放之後，選了給加班費的那天才算錢", () => {
    const f = { ...formula, newPay: { ...rules, monthly_ot_payable: true } };
    const s = slip({ payProfiles: [pay("monthly", 36000)], attendance }, "2027-01-31", f);
    // 36,000 ÷ 30 ÷ 8 × 2 × 4/3 = 400
    expect(s).toMatchObject({ comp_hours: 3, ot_hours: 2, ot_pay: 400, net_pay: 36400 });
  });
  it("月中到職照在職天數、月中調薪照 30 天平均", () => {
    const hired = slip({
      user: { id: "u", name: "甲", group: "office", hired_on: "2027-01-16" },
      payProfiles: [pay("monthly", 36000)],
    });
    expect(hired).toMatchObject({ pay_days: 16, base_pay: 19200 });
    const raised = slip({ payProfiles: [pay("monthly", 36000), pay("monthly", 39000, "2027-01-16")] });
    expect(raised.base_pay).toBe(37500);
  });
  it("低於最低工資、實領是負的不能結算", () => {
    const low = slip({ payProfiles: [pay("monthly", 30000)] });
    const neg = slip({
      payProfiles: [pay("monthly", 36000)],
      lines: [{ key: "a", scope: "month", id: "a", item_id: "a", name: "借資", kind: "deduct", amount: 40000, note: null }],
    });
    const c = checkBeforeClose({ today: "2027-02-01", monthEnd: "2027-01-31", slips: [low, neg], unpaid: [] });
    expect(c.blockers).toHaveLength(2);
  });
});

describe("一季的出勤加總", () => {
  const rules = defaultPayrollSettings().new_pay;
  const q = currentQuarter("2027-02");
  const rows = [
    { work_date: "2027-01-04", days: 1 },
    { work_date: "2027-01-05", days: 0, note: "病假" },
  ];
  it("有排班沒來也沒請假的日子算曠職;別季的、還沒到的不算", () => {
    expect(quarterInput(q, rows, rules)).toMatchObject({ days: 1, absent: false });
    expect(quarterInput(q, rows, rules, q.to, ["2026-12-31", "2027-04-01"]).absent).toBe(false);
    expect(quarterInput(q, rows, rules, "2027-01-31", ["2027-02-01"]).absent).toBe(false);
    expect(quarterInput(q, rows, rules, q.to, ["2027-01-06"])).toMatchObject({ absent: true, absent_dates: ["2027-01-06"] });
  });
});

describe("沒有出勤紀錄的日子", () => {
  const person = (id: string, type: "daily" | "monthly", recorded: string[], employment = {}) => ({
    id,
    name: id,
    employment,
    payProfiles: [pay(type, 36000)],
    recorded: new Set(recorded),
  });
  const base = { month: "2027-01", monthEnd: "2027-01-31", holidays: new Set(["2027-01-01"]) };

  it("只算到今天；週日、放假的國定假日不問；週六有別的日薪人員上班才問日薪的人", () => {
    const people = [person("a", "daily", ["2027-01-04"]), person("m", "monthly", ["2027-01-04"])];
    const dates = (dailyWorked: string[]) =>
      missingDays({ ...base, today: "2027-01-05", people, dailyWorked: new Set(dailyWorked) }).map((p) => p.dates);
    expect(dates([])).toEqual([["2027-01-05"], ["2027-01-05"]]);
    expect(dates(["2027-01-02"])).toEqual([["2027-01-02", "2027-01-05"], ["2027-01-05"]]);
  });
  it("班表排休的不問；原因不一樣就是不一樣的清單", () => {
    const people = [person("a", "daily", [])];
    const off = (_: string, d: string) => d === "2027-01-04";
    expect(missingDays({ ...base, today: "2027-01-05", people, dailyWorked: new Set(), off })[0].dates).toEqual(["2027-01-05"]);
    const one = { id: "a", dates: ["2027-01-05"] };
    expect(missingDaysKey([one])).not.toBe(missingDaysKey([{ ...one, why: "備註寫「請核對」" }]));
    // 同一個人好幾列,順序不影響
    const two = { ...one, why: "x" };
    expect(missingDaysKey([one, two])).toBe(missingDaysKey([two, one]));
  });
  it("到職前不問；補了紀錄，確認過的清單就不算數", () => {
    const list = (recorded: string[]) =>
      missingDays({
        ...base,
        today: "2027-01-06",
        people: [person("a", "daily", recorded, { hired_on: "2027-01-05" })],
        dailyWorked: new Set(),
      });
    expect(list([])[0].dates).toEqual(["2027-01-05", "2027-01-06"]);
    expect(missingDaysKey(list([]))).not.toBe(missingDaysKey(list(["2027-01-05"])));
    expect(list(["2027-01-05", "2027-01-06"])).toEqual([]);
  });
});
