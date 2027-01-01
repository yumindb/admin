import type { InsuranceRules } from "./settings";

/**
 * 勞健保員工自付額(employee_insurance + app_settings `payroll.insurance`,migration-2.45)。
 *
 * 算法照勞保局 / 健保署的分擔表:
 *   勞保 = round(投保薪資 × 普通事故費率 × 員工負擔) + round(投保薪資 × 就保費率 × 員工負擔)
 *          (兩項各自四捨五入;投保薪資超過勞保上限以上限計)
 *   健保 = round(投保金額 × 健保費率 × 員工負擔) × (1 + 眷屬人數,最多計 3 口)
 *
 * 已用老闆娘 2026-10 的三個金額驗過(見 lib/__tests__/pay-items.test.ts):
 *   29,500 → 738 + 458 = 1,196;33,300 → 833 + 516 = 1,349;29,500 + 1 眷屬 → 738 + 916 = 1,654。
 *
 * 不處理:月中到職 / 離職的按日計(勞保按天、健保整月)— 那個月用「直接填金額」。
 */

export type InsuranceMode = "grade" | "fixed" | "none";

export type EmployeeInsurance = {
  user_id: string;
  /** grade = 照投保薪資算;fixed = 直接指定;none = 不在公司投保 */
  mode: InsuranceMode;
  insured_salary: number;
  dependents: number;
  fixed_amount: number;
  note: string | null;
};

/**
 * 這個月要用哪一份勞健保。這個月之前就離職的人,薪資單上只剩補的加減項 —
 * 勞健保早就退了,不能再扣。
 */
export function insuranceInMonth(
  row: EmployeeInsurance | null,
  p: { userId: string; leftOn: string | null; monthStart: string },
): EmployeeInsurance | null {
  if (!p.leftOn || p.leftOn >= p.monthStart) return row;
  return { user_id: p.userId, mode: "none", insured_salary: 0, dependents: 0, fixed_amount: 0, note: null };
}

export const INSURANCE_MODE_LABEL: Record<InsuranceMode, string> = {
  grade: "照投保級距算",
  fixed: "直接填金額",
  none: "不在公司投保",
};

export function isInsuranceMode(v: unknown): v is InsuranceMode {
  return v === "grade" || v === "fixed" || v === "none";
}

/** 四捨五入到整數;先消掉浮點誤差(678.5 在浮點可能是 678.49999…) */
function roundHalfUp(n: number): number {
  return Math.floor(n + 0.5 + 1e-7);
}

/** 勞保 + 就保的員工自付額 */
export function laborPremium(insuredSalary: number, rules: InsuranceRules): number {
  if (!(insuredSalary > 0)) return 0;
  const base = rules.labor_max_salary > 0 ? Math.min(insuredSalary, rules.labor_max_salary) : insuredSalary;
  const share = rules.labor_employee_share_pct / 100;
  return (
    roundHalfUp((base * rules.labor_rate_pct * share) / 100) +
    roundHalfUp((base * rules.employment_rate_pct * share) / 100)
  );
}

/** 健保:一個人的自付額(本人或一位眷屬) */
export function healthPremiumPerHead(insuredSalary: number, rules: InsuranceRules): number {
  if (!(insuredSalary > 0)) return 0;
  return roundHalfUp((insuredSalary * rules.health_rate_pct * (rules.health_employee_share_pct / 100)) / 100);
}

export type InsuranceBreakdown = {
  /** unset = 還沒設定(沒有列);其餘同 mode */
  source: "unset" | InsuranceMode;
  labor: number;
  /** 健保一個人的金額 */
  healthPerHead: number;
  /** 健保計費人數(本人 + 眷屬,眷屬以上限計) */
  heads: number;
  health: number;
  /** 每月從薪水扣的合計 */
  total: number;
};

const EMPTY: Omit<InsuranceBreakdown, "source"> = { labor: 0, healthPerHead: 0, heads: 0, health: 0, total: 0 };

/** 某個人每月的勞健保自付額。ins = null / undefined → 還沒設定(金額 0,由畫面提醒) */
export function insuranceBreakdown(
  ins: Pick<EmployeeInsurance, "mode" | "insured_salary" | "dependents" | "fixed_amount"> | null | undefined,
  rules: InsuranceRules,
): InsuranceBreakdown {
  if (!ins) return { source: "unset", ...EMPTY };
  if (ins.mode === "none") return { source: "none", ...EMPTY };
  if (ins.mode === "fixed") {
    const total = Math.max(0, Math.round(ins.fixed_amount || 0));
    return { source: "fixed", ...EMPTY, total };
  }
  const salary = Math.max(0, Math.round(ins.insured_salary || 0));
  const labor = laborPremium(salary, rules);
  const healthPerHead = healthPremiumPerHead(salary, rules);
  const dependents = Math.min(Math.max(0, Math.floor(ins.dependents || 0)), rules.health_max_dependents);
  const heads = salary > 0 ? 1 + dependents : 0;
  const health = healthPerHead * heads;
  return { source: "grade", labor, healthPerHead, heads, health, total: labor + health };
}

/** 「投保 29,500・眷屬 1 人」這種一句話(列表用) */
export function describeInsurance(
  ins: Pick<EmployeeInsurance, "mode" | "insured_salary" | "dependents"> | null | undefined,
): string {
  if (!ins) return "還沒設定";
  if (ins.mode === "none") return "不在公司投保";
  if (ins.mode === "fixed") return "直接指定金額";
  const salary = Math.round(ins.insured_salary || 0).toLocaleString("zh-TW");
  return ins.dependents > 0 ? `投保 ${salary}・眷屬 ${ins.dependents} 人` : `投保 ${salary}`;
}

/** 級距清單整理:去重、由小到大、丟掉不合理的數字 */
export function normalizeGrades(grades: readonly number[]): number[] {
  return [...new Set(grades.filter((g) => Number.isInteger(g) && g > 0))].sort((a, b) => a - b);
}
