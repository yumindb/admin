import { describe, expect, it } from "vitest";
import { insuranceInMonth } from "@/lib/payroll/insurance";
import { annualBalance, annualDays, annualYear } from "@/lib/leaving/annual";
import {
  FIRE_REASONS,
  LEAVING_TASKS,
  LEAVING_UNITS,
  fireDays,
  fireMessage,
  handoverDone,
  leavingProgress,
  noticeCheck,
  noticeDays,
  totalDebt,
  type Handovers,
} from "@/lib/leaving/types";

describe("特休天數(勞基法 38 條)", () => {
  it("年資到了才給,10 年起每年多 1 天,最多 30", () => {
    const table: [number, number][] = [
      [5, 0], [6, 3], [11, 3], [12, 7], [23, 7], [24, 10], [35, 10], [36, 14], [59, 14], [60, 15], [119, 15],
      [120, 16], [132, 17], [288, 30], [480, 30],
    ];
    for (const [months, days] of table) expect([months, annualDays(months)]).toEqual([months, days]);
  });

  it("一年一輪,從到職日起算;滿半年那一輪只有半年", () => {
    expect(annualYear("2026-03-10", "2026-09-09")).toBeNull();
    expect(annualYear("2026-03-10", "2026-09-10")).toEqual({ from: "2026-09-10", to: "2027-03-09", days: 3 });
    expect(annualYear("2026-03-10", "2027-03-10")).toEqual({ from: "2027-03-10", to: "2028-03-09", days: 7 });
    expect(annualYear("2020-03-10", "2027-01-01")).toEqual({ from: "2026-03-10", to: "2027-03-09", days: 15 });
  });

  it("月底到職:那個月沒有 31 號就從隔天起算,不會有空檔", () => {
    const first = annualYear("2026-08-31", "2027-03-01");
    expect(first).toEqual({ from: "2027-03-01", to: "2027-08-30", days: 3 });
    expect(annualYear("2026-08-31", "2027-08-31")?.from).toBe("2027-08-31");
  });

  it("剩幾天:假單與出勤備註同一天只算一次,別的年度不算", () => {
    const b = annualBalance({
      hiredOn: "2024-03-10",
      on: "2027-01-01",
      leaves: [{ date: "2026-05-04", days: 1 }, { date: "2026-06-01", days: 0.5 }, { date: "2026-02-02", days: 1 }],
      noted: [{ date: "2026-05-04", days: 1 }, { date: "2026-07-01", days: 1 }],
      before: null,
    });
    expect(b).toEqual({ from: "2026-03-10", to: "2027-03-09", days: 10, used: 2.5, left: 7.5 });
  });

  it("系統上線前休掉的天數只算在那一輪;休超過不會變負的", () => {
    const base = { hiredOn: "2024-03-10", on: "2027-01-01", leaves: [], noted: [] };
    expect(annualBalance({ ...base, before: { days: 4, from: "2026-03-10" } })?.left).toBe(6);
    expect(annualBalance({ ...base, before: { days: 4, from: "2025-03-10" } })?.left).toBe(10);
    expect(annualBalance({ ...base, before: { days: 40, from: "2026-03-10" } })?.left).toBe(0);
  });

  it("沒有到職日算不出來;不滿半年是 0 天", () => {
    const base = { on: "2027-01-01", leaves: [], noted: [], before: null };
    expect(annualBalance({ ...base, hiredOn: null })).toBeNull();
    expect(annualBalance({ ...base, hiredOn: "2026-10-01" })?.left).toBe(0);
  });
});

describe("預告期", () => {
  it("不滿 3 個月不用,3 個月 10 天、1 年 20 天、3 年 30 天", () => {
    const on = (hired: string) => noticeDays(hired, "2027-01-01");
    expect(["2026-10-02", "2026-10-01", "2026-01-02", "2026-01-01", "2024-01-02", "2024-01-01", "2017-01-01"].map(on)).toEqual([
      0, 10, 10, 20, 20, 30, 30,
    ]);
    expect(noticeDays(null, "2027-01-01")).toBeNull();
  });

  it("少幾天照本人原本寫的離職日算", () => {
    expect(noticeCheck({ need_days: 20, applied_on: "2027-01-01", plan_on: "2027-01-16" })).toEqual({ need: 20, given: 15, short: 5 });
    expect(noticeCheck({ need_days: 10, applied_on: "2027-01-01", plan_on: "2027-01-31" })?.short).toBe(0);
    expect(noticeCheck({ need_days: null, applied_on: "2027-01-01", plan_on: "2027-01-31" })).toBeNull();
  });
});

describe("移交", () => {
  it("不用移交,或填了事項、接收人、主管,才算完成", () => {
    expect(handoverDone(undefined)).toBe(false);
    expect(handoverDone({ skip: true })).toBe(true);
    expect(handoverDone({ items: "鑰匙", receiver: "甲" })).toBe(false);
    expect(handoverDone({ items: "鑰匙", receiver: "甲", boss: "乙" })).toBe(true);
  });

  it("未清物加總,進度把四個單位和要辦的事一起算", () => {
    const hand: Handovers = {
      [LEAVING_UNITS[0]]: { items: "工具", debt: 500, receiver: "甲", boss: "乙" },
      [LEAVING_UNITS[1]]: { skip: true },
      [LEAVING_UNITS[3]]: { items: "鑰匙", debt: 300 },
    };
    expect(totalDebt(hand)).toBe(800);
    const p = leavingProgress(hand, { [LEAVING_TASKS[0].key]: "2027-01-01" });
    expect(p).toEqual({ done: 3, all: LEAVING_UNITS.length + LEAVING_TASKS.length });
  });
});

describe("曠職列為離職", () => {
  const p = { dates: ["2027-01-05", "2027-01-06"], hit: { dates: ["2027-01-04", "2027-01-05", "2027-01-06"] }, blank: ["2027-01-07", "2027-01-08"] };

  it("不給薪的日子 = 登記的曠職,加上到通知那天為止還沒登記的上班日", () => {
    expect(fireDays(p, "2027-01-07")).toEqual(["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"]);
    expect(fireDays({ ...p, hit: null, blank: [] }, "2027-01-08")).toEqual(["2027-01-05", "2027-01-06"]);
  });

  it("曠職的通知引法條;其他原因只講離職日", () => {
    const base = { name: "王小明", company: "裕民", days: ["2027-01-04", "2027-01-05", "2027-01-06"], on: "2027-01-07", today: "2027-01-07" };
    const awol = fireMessage({ ...base, reason: FIRE_REASONS[0] });
    expect(awol).toContain("從 1 月 4 日起");
    expect(awol).toContain("曠職 3 天");
    expect(awol).toContain("第 12 條第 1 項第 6 款，自今天起終止");
    const quit = fireMessage({ ...base, reason: FIRE_REASONS[2], today: "2027-01-08" });
    expect(quit).not.toContain("勞動基準法");
    expect(quit).toContain("離職日記為 1 月 7 日");
  });
});

describe("離職之後的勞健保", () => {
  const row = { user_id: "u", mode: "grade" as const, insured_salary: 29500, dependents: 1, fixed_amount: 0, note: null };
  const month = { userId: "u", monthStart: "2027-02-01" };

  it("離職那個月照扣;之後的月份(只剩補的加減項)不再扣", () => {
    expect(insuranceInMonth(row, { ...month, leftOn: null })).toBe(row);
    expect(insuranceInMonth(row, { ...month, leftOn: "2027-02-10" })).toBe(row);
    expect(insuranceInMonth(row, { ...month, leftOn: "2027-01-31" })?.mode).toBe("none");
    expect(insuranceInMonth(null, { ...month, leftOn: null })).toBeNull();
  });
});
