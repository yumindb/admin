import { describe, expect, it } from "vitest";
import { defaultPayrollSettings, parsePayrollSection } from "../payroll/settings";
import {
  describeInsurance,
  healthPremiumPerHead,
  insuranceBreakdown,
  laborPremium,
  normalizeGrades,
} from "../payroll/insurance";
import {
  buildPayLines,
  formatSigned,
  payItemNameProblem,
  payLineTotals,
  shiftMonth,
  sortPayItems,
  type MonthPayItem,
  type PayItem,
  type RecurringPayItem,
} from "../payroll/pay-items";

const rules = defaultPayrollSettings().insurance;

const ITEMS: PayItem[] = [
  { id: "bonus", name: "績效獎金", kind: "add", sort_order: 10, is_active: true },
  { id: "meal", name: "伙食津貼", kind: "add", sort_order: 20, is_active: true },
  { id: "skill", name: "技能加給", kind: "add", sort_order: 30, is_active: true },
  { id: "sport", name: "運動津貼", kind: "add", sort_order: 40, is_active: true },
  { id: "late", name: "請假／遲到", kind: "deduct", sort_order: 210, is_active: true },
  { id: "loan", name: "借支", kind: "deduct", sort_order: 220, is_active: true },
];

function rec(user: string, item: string, amount: number): RecurringPayItem {
  return { id: `${user}-${item}`, user_id: user, item_id: item, amount, note: null };
}
function one(user: string, item: string, amount: number, note: string | null = null): MonthPayItem {
  return { id: `${user}-${item}-m`, user_id: user, item_id: item, amount, note, pay_month: "2026-10" };
}

describe("勞健保自付額", () => {
  it("重現老闆娘 2026-10 的三個金額", () => {
    // B、C、D:投保 29,500、沒有眷屬
    expect(insuranceBreakdown({ mode: "grade", insured_salary: 29500, dependents: 0, fixed_amount: 0 }, rules)).toMatchObject({
      labor: 738,
      health: 458,
      total: 1196,
    });
    // E:投保 33,300
    expect(insuranceBreakdown({ mode: "grade", insured_salary: 33300, dependents: 0, fixed_amount: 0 }, rules).total).toBe(1349);
    // A、F:投保 29,500 + 1 位眷屬(健保 458 × 2)
    expect(insuranceBreakdown({ mode: "grade", insured_salary: 29500, dependents: 1, fixed_amount: 0 }, rules)).toMatchObject({
      labor: 738,
      healthPerHead: 458,
      heads: 2,
      health: 916,
      total: 1654,
    });
  });

  it("勞保普通事故與就保各自四捨五入(29,500:678.5 → 679,加 59)", () => {
    expect(laborPremium(29500, rules)).toBe(738);
    expect(laborPremium(33300, rules)).toBe(833);
    expect(healthPremiumPerHead(33300, rules)).toBe(516);
  });

  it("勞保超過投保上限以上限計;健保不受勞保上限影響", () => {
    expect(laborPremium(60800, rules)).toBe(laborPremium(45800, rules));
    expect(healthPremiumPerHead(60800, rules)).toBeGreaterThan(healthPremiumPerHead(45800, rules));
  });

  it("眷屬最多計 3 口", () => {
    const three = insuranceBreakdown({ mode: "grade", insured_salary: 29500, dependents: 3, fixed_amount: 0 }, rules);
    const five = insuranceBreakdown({ mode: "grade", insured_salary: 29500, dependents: 5, fixed_amount: 0 }, rules);
    expect(three.heads).toBe(4);
    expect(five.total).toBe(three.total);
  });

  it("還沒設定、不投保都是 0,但分得出來;直接填金額照填的", () => {
    expect(insuranceBreakdown(null, rules)).toMatchObject({ source: "unset", total: 0 });
    expect(insuranceBreakdown({ mode: "none", insured_salary: 29500, dependents: 2, fixed_amount: 999 }, rules)).toMatchObject({
      source: "none",
      total: 0,
    });
    expect(insuranceBreakdown({ mode: "fixed", insured_salary: 0, dependents: 0, fixed_amount: 1500 }, rules)).toMatchObject({
      source: "fixed",
      total: 1500,
    });
  });

  it("一句話說明", () => {
    expect(describeInsurance(null)).toBe("還沒設定");
    expect(describeInsurance({ mode: "grade", insured_salary: 29500, dependents: 1 })).toBe("投保 29,500・眷屬 1 人");
    expect(describeInsurance({ mode: "grade", insured_salary: 33300, dependents: 0 })).toBe("投保 33,300");
    expect(describeInsurance({ mode: "none", insured_salary: 0, dependents: 0 })).toBe("不在公司投保");
  });

  it("費率設定壞掉的欄位回預設、級距去重排序", () => {
    const parsed = parsePayrollSection("insurance", { health_rate_pct: "x", labor_rate_pct: 12 });
    expect(parsed.health_rate_pct).toBe(5.17);
    expect(parsed.labor_rate_pct).toBe(12);
    expect(normalizeGrades([33300, 29500, 29500, 0, 30300.5])).toEqual([29500, 33300]);
  });
});

describe("薪資加減項", () => {
  it("辦公室三位:底薪 + 加減項 − 勞健保 = 她 Excel 的總計(D 41,755 / E 34,651 / F 39,613)", () => {
    const recurring = [
      rec("D", "bonus", 6000), rec("D", "meal", 3000), rec("D", "skill", 2000),
      rec("E", "bonus", 2500), rec("E", "meal", 3000),
      rec("F", "bonus", 5000), rec("F", "meal", 3000), rec("F", "skill", 1000),
    ];
    const month = [one("D", "sport", 951, "憑發票"), one("F", "sport", 1267)];
    const cases = [
      { user: "D", base: 31000, salary: 29500, dependents: 0, expected: 41755 },
      { user: "E", base: 30500, salary: 33300, dependents: 0, expected: 34651 },
      { user: "F", base: 31000, salary: 29500, dependents: 1, expected: 39613 },
    ];
    for (const c of cases) {
      const totals = payLineTotals(buildPayLines(c.user, ITEMS, recurring, month));
      const ins = insuranceBreakdown({ mode: "grade", insured_salary: c.salary, dependents: c.dependents, fixed_amount: 0 }, rules);
      expect(c.base + totals.net - ins.total).toBe(c.expected);
    }
  });

  it("明細順序:每月固定在前、當月單筆在後,各自照目錄順序;別人的不混進來", () => {
    const lines = buildPayLines(
      "D",
      ITEMS,
      [rec("D", "skill", 2000), rec("D", "bonus", 6000), rec("E", "bonus", 2500)],
      [one("D", "loan", 5000), one("D", "sport", 951)],
    );
    expect(lines.map((l) => `${l.scope}:${l.name}`)).toEqual([
      "recurring:績效獎金",
      "recurring:技能加給",
      "month:運動津貼",
      "month:借支",
    ]);
    expect(payLineTotals(lines)).toEqual({ add: 8951, deduct: 5000, net: 3951 });
  });

  it("停用的項目:每月固定的不再算;當月特地記的那一筆照算", () => {
    const items = ITEMS.map((i) => (i.id === "skill" ? { ...i, is_active: false } : i));
    const lines = buildPayLines("D", items, [rec("D", "skill", 2000), rec("D", "bonus", 6000)], [one("D", "skill", 500)]);
    expect(lines.map((l) => `${l.scope}:${l.name}:${l.amount}`)).toEqual(["recurring:績效獎金:6000", "month:技能加給:500"]);
  });

  it("勞健保、代墊款不能加成項目", () => {
    expect(payItemNameProblem("勞健保")).toContain("勞健保");
    expect(payItemNameProblem("代墊材料費")).toContain("代墊");
    expect(payItemNameProblem("伙食津貼")).toBeNull();
  });

  it("對不到目錄的列略過,不讓整頁壞掉", () => {
    expect(buildPayLines("D", ITEMS, [rec("D", "ghost", 100)], [])).toEqual([]);
  });

  it("目錄排序:加項在前、扣項在後", () => {
    const sorted = sortPayItems([ITEMS[5], ITEMS[3], ITEMS[0], ITEMS[4]]);
    expect(sorted.map((i) => i.name)).toEqual(["績效獎金", "運動津貼", "請假／遲到", "借支"]);
  });

  it("帶正負號的金額、換月", () => {
    expect(formatSigned(6000)).toBe("+6,000");
    expect(formatSigned(-1196)).toBe("−1,196");
    expect(formatSigned(0)).toBe("0");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
  });
});
