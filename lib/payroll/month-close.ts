import type { RosterGroup } from "./attendance-days";
import { insuranceBreakdown, type EmployeeInsurance, type InsuranceMode } from "./insurance";
import { payLineTotals, type PayItemKind, type PayLine, type PayLineScope } from "./pay-items";
import { payProfileOn, type EmploymentType, type PayProfile } from "./pay-profiles";
import type { InsuranceRules } from "./settings";

/**
 * 月結(D3,migration-2.46):把一個薪資月份的出勤、薪制、加減項、勞健保算成每人一張薪資單。
 *
 * 照裕民現行做法(老闆娘的薪資 Excel):
 *   日薪人員  實領 = 出勤天數 × 日薪 + 加班費 + 加項 − 扣項 − 勞健保
 *   月薪人員  實領 = 月薪            + 加班費 + 加項 − 扣項 − 勞健保
 *   加班費    = 無條件進位( 日薪 ÷ 8 ÷ 1.33 × 1.67 × 加班小時 )
 *
 * 純函式:結算前畫面上的試算、按下「確認鎖定」時 server 重算、單元測試,都走這一支。
 * 鎖定後畫面讀的是存下來的快照(pay_slips.detail = 這裡的 Slip),不再重算 —
 * 之後調薪、改固定項目、改費率,都不會動到已經結算的月份。
 */

export type PayFormula = {
  /** 每日工時(work_rules.daily_hours) */
  dailyHours: number;
  /** 月薪人員算加班時,日薪 = 月薪 ÷ 這個天數(work_rules.monthly_divisor_days) */
  monthlyDivisorDays: number;
  otDivisor: number;
  otMultiplier: number;
};

/**
 * 加班費:ROUNDUP(日薪 ÷ 每日工時 ÷ 除數 × 倍數 × 小時, 0)。
 * 減一點點再進位,免得浮點誤差把剛好整數的結果多進 1 元。
 */
export function overtimePay(dayRate: number, hours: number, f: PayFormula): number {
  if (!(dayRate > 0) || !(hours > 0) || !(f.dailyHours > 0) || !(f.otDivisor > 0)) return 0;
  const raw = (dayRate / f.dailyHours / f.otDivisor) * f.otMultiplier * hours;
  return Math.max(0, Math.ceil(raw - 1e-6));
}

function roundHalfUp(n: number): number {
  return Math.floor(n + 0.5 + 1e-7);
}

/** 同一個月裡用同一個日薪算的那幾天(月中調薪時會有兩列) */
export type SlipRateRow = {
  rate: number;
  days: number;
  otHours: number;
  base: number;
  otPay: number;
};

export type SlipLine = {
  name: string;
  kind: PayItemKind;
  amount: number;
  note: string | null;
  scope: PayLineScope;
};

export type SlipInsurance = {
  source: "unset" | InsuranceMode;
  insuredSalary: number;
  dependents: number;
  labor: number;
  health: number;
  total: number;
};

export type SlipFlag =
  /** 還沒設定勞健保(以 0 計) */
  | "insurance_unset"
  /** 月薪人員有加班:日薪以月薪 ÷ 30 代入同一條公式(待確認的算法) */
  | "monthly_ot"
  /** 日薪人員這個月沒有任何出勤 */
  | "no_attendance"
  /** 實領是負的 */
  | "negative";

export const SLIP_FLAG_LABEL: Record<SlipFlag, string> = {
  insurance_unset: "勞健保還沒設定，先以 0 計",
  monthly_ot: "月薪人員的加班費：用月薪 ÷ 30 當日薪套同一條公式",
  no_attendance: "這個月沒有出勤紀錄",
  negative: "實領是負的，請確認扣項",
};

export type Slip = {
  user_id: string;
  name: string;
  group: RosterGroup;
  employment_type: EmploymentType;
  /** 月底生效的日薪 / 月薪 */
  rate: number;
  /** 出勤天數(半天 0.5) */
  days: number;
  ot_hours: number;
  /** 已點名的天數(含記沒來的) */
  recorded_days: number;
  rate_rows: SlipRateRow[];
  base_pay: number;
  ot_pay: number;
  lines: SlipLine[];
  add_total: number;
  deduct_total: number;
  insurance: SlipInsurance;
  /** 本薪 + 加班費 + 加項 */
  gross: number;
  net_pay: number;
  flags: SlipFlag[];
};

export type SlipInput = {
  user: { id: string; name: string; group: RosterGroup };
  /** 這個人全部的薪制列(月中調薪要逐日查) */
  payProfiles: readonly PayProfile[];
  /** 這個月的出勤登記 */
  attendance: readonly { work_date: string; days: number; ot_hours: number }[];
  /** 這個月的加減項(每月固定 + 當月單筆,已對到名稱與方向) */
  lines: readonly PayLine[];
  insurance: EmployeeInsurance | null;
};

/**
 * 算一個人的薪資單。monthEnd = 那個月最後一天(YYYY-MM-DD)。
 * 月底沒有生效的薪制 → null(呼叫端列為「沒設薪制、不列入」)。
 */
export function computeSlip(
  input: SlipInput,
  monthEnd: string,
  formula: PayFormula,
  insuranceRules: InsuranceRules,
): Slip | null {
  const current = payProfileOn(input.payProfiles, monthEnd);
  if (!current) return null;
  const type = current.employment_type;

  let days = 0;
  let otHours = 0;
  const byRate = new Map<number, { days: number; otHours: number }>();
  for (const a of input.attendance) {
    days += a.days;
    otHours += a.ot_hours;
    // 日薪:那一天生效的日薪(月中調薪前後分開算);那天還沒有日薪制就用月底的
    let rate = current.amount;
    if (type === "daily") {
      const onDay = payProfileOn(input.payProfiles, a.work_date);
      if (onDay && onDay.employment_type === "daily") rate = onDay.amount;
    }
    const g = byRate.get(rate) ?? { days: 0, otHours: 0 };
    g.days += a.days;
    g.otHours += a.ot_hours;
    byRate.set(rate, g);
  }

  const rate_rows: SlipRateRow[] = [];
  let base_pay = 0;
  let ot_pay = 0;
  if (type === "daily") {
    for (const [rate, g] of [...byRate.entries()].sort((a, b) => a[0] - b[0])) {
      if (g.days === 0 && g.otHours === 0) continue;
      const base = roundHalfUp(rate * g.days);
      const otPay = overtimePay(rate, g.otHours, formula);
      rate_rows.push({ rate, days: g.days, otHours: g.otHours, base, otPay });
      base_pay += base;
      ot_pay += otPay;
    }
  } else {
    base_pay = current.amount;
    const dayRate = formula.monthlyDivisorDays > 0 ? current.amount / formula.monthlyDivisorDays : 0;
    ot_pay = overtimePay(dayRate, otHours, formula);
  }

  const lines: SlipLine[] = input.lines.map((l) => ({
    name: l.name,
    kind: l.kind,
    amount: l.amount,
    note: l.note,
    scope: l.scope,
  }));
  const totals = payLineTotals(lines);
  const ins = insuranceBreakdown(input.insurance, insuranceRules);
  const insurance: SlipInsurance = {
    source: ins.source,
    insuredSalary: ins.source === "grade" ? Math.round(input.insurance?.insured_salary ?? 0) : 0,
    dependents: ins.source === "grade" ? Math.max(0, ins.heads - 1) : 0,
    labor: ins.labor,
    health: ins.health,
    total: ins.total,
  };

  const gross = base_pay + ot_pay + totals.add;
  const net_pay = gross - totals.deduct - insurance.total;

  const flags: SlipFlag[] = [];
  if (insurance.source === "unset") flags.push("insurance_unset");
  if (type === "monthly" && ot_pay > 0) flags.push("monthly_ot");
  if (type === "daily" && days === 0) flags.push("no_attendance");
  if (net_pay < 0) flags.push("negative");

  return {
    user_id: input.user.id,
    name: input.user.name,
    group: input.user.group,
    employment_type: type,
    rate: current.amount,
    days,
    ot_hours: otHours,
    recorded_days: input.attendance.length,
    rate_rows,
    base_pay,
    ot_pay,
    lines,
    add_total: totals.add,
    deduct_total: totals.deduct,
    insurance,
    gross,
    net_pay,
    flags,
  };
}

export type RunTotals = {
  people: number;
  base: number;
  ot: number;
  add: number;
  deduct: number;
  insurance: number;
  net: number;
};

export function runTotals(slips: readonly Slip[]): RunTotals {
  const t: RunTotals = { people: slips.length, base: 0, ot: 0, add: 0, deduct: 0, insurance: 0, net: 0 };
  for (const s of slips) {
    t.base += s.base_pay;
    t.ot += s.ot_pay;
    t.add += s.add_total;
    t.deduct += s.deduct_total;
    t.insurance += s.insurance.total;
    t.net += s.net_pay;
  }
  return t;
}

/** 名單上沒設薪制的人。hasData = 這個月有出勤 / 加減項(不處理的話會漏發) */
export type UnpaidPerson = { id: string; name: string; hasData: boolean };

export type CloseCheck = {
  /** 擋住「確認鎖定」的原因 */
  blockers: string[];
  /** 可以鎖,但值得先看一眼 */
  warnings: string[];
};

/**
 * 結算前的檢查。today / monthEnd 都是 YYYY-MM-DD。
 *   擋:月份還沒過完、沒有人可以結、有人有出勤或加減項卻沒設薪制
 *   提醒:帳號已停用但這個月要結、勞健保沒設定、日薪人員整月沒出勤、實領為負、月薪人員加班
 */
export function checkBeforeClose(input: {
  today: string;
  monthEnd: string;
  slips: readonly Slip[];
  unpaid: readonly UnpaidPerson[];
  /** 帳號已停用、但這個月有出勤或加減項的人(月中離職)*/
  inactiveNames?: readonly string[];
}): CloseCheck {
  const { today, monthEnd, slips, unpaid, inactiveNames = [] } = input;
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (today < monthEnd) blockers.push("這個月還沒過完，月底最後一天點完名才能結算");
  if (slips.length === 0) blockers.push("沒有可以結算的人：名單上的人都還沒設定薪制");
  const missing = unpaid.filter((u) => u.hasData);
  if (missing.length > 0) {
    blockers.push(`${missing.map((u) => u.name).join("、")} 這個月有出勤或加減項，但還沒設定薪制（到薪資首頁的「人員薪制」設定）`);
  }

  if (inactiveNames.length > 0) {
    warnings.push(`${inactiveNames.join("、")} 的帳號已停用，但這個月有出勤或加減項，所以照樣列入。月薪人員月中離職的話，底薪要用扣項調整`);
  }

  const names = (flag: SlipFlag) => slips.filter((s) => s.flags.includes(flag)).map((s) => s.name);
  const unset = names("insurance_unset");
  if (unset.length > 0) warnings.push(`${unset.join("、")} 還沒設定勞健保，先以 0 計`);
  const negative = names("negative");
  if (negative.length > 0) warnings.push(`${negative.join("、")} 的實領是負的`);
  const idle = names("no_attendance");
  if (idle.length > 0) warnings.push(`${idle.join("、")} 是日薪但這個月沒有出勤紀錄，本薪是 0`);
  const monthlyOt = names("monthly_ot");
  if (monthlyOt.length > 0) {
    warnings.push(`${monthlyOt.join("、")} 是月薪但有加班，加班費用月薪 ÷ 30 當日薪計算`);
  }
  const skipped = unpaid.filter((u) => !u.hasData);
  if (skipped.length > 0) {
    // 人多的時候只列前幾個,不然一整排名字把真正要看的提醒擠掉
    const shown = skipped.slice(0, 4).map((u) => u.name).join("、");
    warnings.push(
      skipped.length > 4
        ? `${skipped.length} 人沒設薪制，這個月不列入（${shown} 等）`
        : `${shown} 沒設薪制，這個月不列入`,
    );
  }

  return { blockers, warnings };
}

/** 「17 天 × 2,450」「月薪」這種一句話(表格用) */
export function describeBase(s: Pick<Slip, "employment_type" | "rate" | "days" | "rate_rows">): string {
  const n = (v: number) => Math.round(v).toLocaleString("zh-TW");
  const d = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  if (s.employment_type === "monthly") return "月薪";
  if (s.rate_rows.length > 1) return s.rate_rows.map((r) => `${d(r.days)} 天 × ${n(r.rate)}`).join(" + ");
  return `${d(s.days)} 天 × ${n(s.rate)}`;
}

/** DB 讀回來的 detail(jsonb)→ Slip;形狀不對回 null(不讓一筆壞資料把整頁弄壞) */
export function parseSlip(raw: unknown): Slip | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<Slip>;
  if (typeof r.user_id !== "string" || typeof r.name !== "string") return null;
  if (r.employment_type !== "monthly" && r.employment_type !== "daily") return null;
  if (typeof r.net_pay !== "number" || typeof r.base_pay !== "number") return null;
  if (!Array.isArray(r.lines) || !Array.isArray(r.rate_rows) || !r.insurance) return null;
  return {
    ...(r as Slip),
    group: r.group === "office" ? "office" : "site",
    flags: Array.isArray(r.flags) ? r.flags : [],
  };
}
