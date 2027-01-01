import { describe, expect, it } from "vitest";
import { gradeNotice, gradeState, monthsAfter, payGrade, payLadder, payNotice, type GradeChange } from "@/lib/payroll/grades";
import { INSURED_COMPANIES, insuredCompanyOn } from "@/lib/payroll/insured";
import { lateCut, lateDays, lateMinutes } from "@/lib/payroll/late";
import type { Slip } from "@/lib/payroll/month-close";
import { weekMark } from "@/lib/payroll/new-pay";
import { buildYear, yearCsv, yearMonths, type YearMonth } from "@/lib/payroll/year";

const RULES = { base: 1000, step: 10, months: 6 };

describe("日薪級距", () => {
  it("8 個職等各 3 級,每級差一樣多", () => {
    const l = payLadder(RULES);
    expect(l).toHaveLength(24);
    expect(l[0]).toEqual({ grade: 1, level: 1, amount: 1000 });
    expect(l[3]).toEqual({ grade: 2, level: 1, amount: 1030 });
    expect(l[23]).toEqual({ grade: 8, level: 3, amount: 1230 });
  });
  it("還沒設定就沒有級距", () => {
    expect(payLadder({ base: 0, step: 0, months: 6 })).toEqual([]);
    expect(payGrade(1000, { base: 0, step: 0, months: 6 })).toBeNull();
  });
  it("薪水落在哪一級", () => {
    expect(payGrade(1030, RULES)).toMatchObject({ grade: 2, level: 1, on: true });
    expect(payGrade(1035, RULES)).toMatchObject({ grade: 2, level: 1, on: false, next: { amount: 1040 } });
    expect(payGrade(900, RULES)).toMatchObject({ grade: null, next: { amount: 1000 } });
    expect(payGrade(9999, RULES)).toMatchObject({ grade: 8, level: 3, next: null });
  });
  it("滿幾個月:月底對月底", () => {
    expect(monthsAfter("2026-08-31", 6)).toBe("2027-02-28");
    expect(monthsAfter("2026-11-15", 6)).toBe("2027-05-15");
  });
  it("現在的職等 = 最近一次核定;退回的不算", () => {
    const c = (o: Partial<GradeChange>): GradeChange => ({
      id: "x", employee_id: "e", from: null, to: 3, reason: "r", status: "approved",
      proposedBy: null, proposedOn: "2027-01-01", decidedBy: null, decidedOn: "2027-01-02", ...o,
    });
    const s = gradeState([c({ to: 5, status: "pending", decidedOn: null }), c({ to: 4, status: "rejected" }), c({ to: 3 })]);
    expect(s.grade).toBe(3);
    expect(s.pending?.to).toBe(5);
  });
  it("升等可以公告,調降與第一次核定只給本人", () => {
    expect(gradeNotice("甲", 3, 4, "2027-01-02")).toMatchObject({ announce: true });
    expect(gradeNotice("甲", 4, 3, "2027-01-02")).toMatchObject({ announce: false });
    expect(gradeNotice("甲", null, 3, "2027-01-02").text).toContain("核定為 T3");
  });
  it("調薪通知:調升才說恭喜", () => {
    const d = (amount: number) => ({ employment_type: "daily" as const, amount });
    expect(payNotice("甲", d(1000), d(1100), "2027-02-01")).toMatch(/^恭喜 甲/);
    expect(payNotice("甲", d(1100), d(1000), "2027-02-01")).toMatch(/^甲，/);
    expect(payNotice("甲", d(1100), { employment_type: "monthly", amount: 30000 }, "2027-02-01")).toContain("改為月薪 30,000 元");
  });
});

describe("遲到", () => {
  const rules = { enabled: true, free_times: 3, free_each: 5, grace_minutes: 10 };
  const work = { monthly_divisor_days: 30, daily_hours: 8 };
  it("3 次、每次 5 分鐘以內不扣", () => {
    expect(lateCut([5, 3, 1], 24000, rules, work)).toMatchObject({ ok: true, amount: 0 });
  });
  it("超過就扣掉寬限 15 分鐘再照分鐘扣", () => {
    expect(lateCut([40], 24000, rules, work)).toMatchObject({ ok: false, minutes: 25, perMinute: 1.7, amount: 43 });
    expect(lateCut([2, 2, 2, 2], 24000, rules, work)).toMatchObject({ ok: false, minutes: 0, amount: 0 });
  });
  it("請假那天不算", () => {
    const clocks = { "a|2027-01-04": { in: "08:42", days: 1 }, "a|2027-01-05": { in: "13:00", days: 0.5 } } as never;
    expect(lateMinutes(undefined, "office")).toBe(0);
    const days = lateDays(clocks, { id: "a", group: "office", skip: (d) => d === "2027-01-05" }, ["2027-01-04", "2027-01-05", "2027-01-06"]);
    expect(days).toEqual([{ date: "2027-01-04", minutes: 12 }]);
  });
});

describe("投保公司", () => {
  it("照那一天看保在哪一家;沒有紀錄用名冊的公司", () => {
    const rows = [
      { employee_id: "e", from_on: "2000-01-01", company: INSURED_COMPANIES[0] },
      { employee_id: "e", from_on: "2027-02-01", company: INSURED_COMPANIES[1] },
    ];
    expect(INSURED_COMPANIES).toHaveLength(2);
    expect(insuredCompanyOn(rows, "2027-01-31", null)).toBe(INSURED_COMPANIES[0]);
    expect(insuredCompanyOn(rows, "2027-02-28", null)).toBe(INSURED_COMPANIES[1]);
    expect(insuredCompanyOn([], "2027-02-28", "甲公司")).toBe("甲公司");
  });
});

describe("休息日、例假標示", () => {
  const base = { daily: true, worked: () => false, unscheduled: () => false, holidays: new Set<string>(), makeupDays: new Set<string>() };
  const week = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"];
  it("日薪:這一週第 6 天休息日、第 7 天例假", () => {
    const worked = (n: number) => (d: string) => week.slice(0, n).includes(d);
    expect(weekMark({ ...base, date: "2027-01-08", worked: worked(4) })).toBeNull();
    expect(weekMark({ ...base, date: "2027-01-09", worked: worked(5) })).toBe("rest");
    expect(weekMark({ ...base, date: "2027-01-10", worked: worked(6) })).toBe("weekly");
    // 中間有一天沒來:週日才第 6 天
    expect(weekMark({ ...base, date: "2027-01-10", worked: worked(5) })).toBe("rest");
  });
  it("日薪:放假的國定假日占一天,標沒排班的不占", () => {
    const holidays = new Set(["2027-01-04"]);
    const worked = (d: string) => week.slice(1, 5).includes(d);
    expect(weekMark({ ...base, date: "2027-01-09", worked, holidays })).toBe("rest");
    expect(weekMark({ ...base, date: "2027-01-09", worked, holidays, unscheduled: (d) => d === "2027-01-04" })).toBeNull();
  });
  it("月薪:週六休息日、週日例假,補班日與國定假日不標", () => {
    const m = { ...base, daily: false };
    expect(weekMark({ ...m, date: "2027-01-08" })).toBeNull();
    expect(weekMark({ ...m, date: "2027-01-09" })).toBe("rest");
    expect(weekMark({ ...m, date: "2027-01-10" })).toBe("weekly");
    expect(weekMark({ ...m, date: "2027-01-09", makeupDays: new Set(["2027-01-09"]) })).toBeNull();
  });
});

describe("年度薪資總表", () => {
  const slip = (o: Partial<Slip>): Slip =>
    ({
      user_id: "a", name: "甲", company: "裕民", employment_type: "daily", gross: 1000, ot_pay: 100, deduct_total: 70, net_pay: 880,
      lines: [{ name: "自提 6%", kind: "deduct", amount: 50, note: null, scope: "recurring" }, { name: "借資", kind: "deduct", amount: 20, note: null, scope: "month" }],
      insurance: { source: "grade", insuredSalary: 0, dependents: 0, labor: 30, health: 20, total: 50 },
      ...o,
    }) as Slip;
  const months = (by: "paid" | "work", slips: Record<string, Slip[]>): YearMonth[] =>
    yearMonths(2027, by).map((month) => ({ month, state: slips[month] ? "closed" : "later", slips: slips[month] ?? [] }));

  it("依發薪日 = 前一年 12 月到當年 11 月", () => {
    const m = yearMonths(2027, "paid");
    expect([m[0], m[11]]).toEqual(["2026-12", "2027-11"]);
    expect(yearMonths(2027, "work")[0]).toBe("2027-01");
  });
  it("同一個人年中換公司,兩家各一列;自提與其他扣項分開", () => {
    const g = buildYear(months("work", { "2027-01": [slip({})], "2027-02": [slip({ company: "銘毅" })], "2027-03": [slip({ company: "銘毅" })] }));
    expect(g.map((x) => [x.company, x.rows.length])).toEqual([["裕民", 1], ["銘毅", 1]]);
    expect(g[1].rows[0].t).toEqual({ gross: 2000, ot: 200, labor: 60, health: 40, insOther: 0, pension: 100, deduct: 40, net: 1760 });
    expect(g[0].rows[0].gross.slice(0, 3)).toEqual([1000, null, null]);
  });
  it("下載檔:公式開頭的字加單引號,有合計與總計", () => {
    const m = months("work", { "2027-01": [slip({ name: "=1+1" }), slip({ user_id: "b", name: "乙", company: "銘毅" })] });
    const csv = yearCsv(m, buildYear(m), new Map([["a", { hired: "2026-01-02", left: null }]]));
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=1+1");
    expect(csv).toContain("2026-01-02");
    expect(csv).toContain("總計,2 人");
  });
});
