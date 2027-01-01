import { isStopped, type StopPeriod } from "@/lib/payroll/new-pay";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";

/**
 * 預支薪水(純函式,2027-01)。
 *
 * 金額超過「這個月已經做到的薪水 × 幾 %」要寫還款計畫(每個月扣多少)。
 * 這個比例是設定 payroll.requests.advance_pct,**只給簽核的人看**:
 * 員工那一側的畫面與 server action 的回應都只能說「要寫還款計畫」,不能帶數字出去。
 */

/** 加減項目錄裡的項目;停用狀態 = 不能手動加,只能從申請單來 */
export const ADVANCE_ITEM = "預支扣回";

export const ADVANCE_REASON_MAX = 120;

/** 簽名前要勾的兩項 */
export const ADVANCE_AGREE = [
  "我同意公司照上面的方式，從我的薪水扣回預支的錢。",
  "離職時還沒扣完的，我同意從最後的薪水一次扣回；不夠扣的，我會另外還給公司。",
] as const;

/** 排扣款最多幾期;排不完的併進最後一期 */
const MAX_PERIODS = 600;

export type PlanRow = { month: string; amount: number };

function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** 從 month 開始每月扣 per 元,最後一期扣剩下的。總額一定等於 amount */
export function advancePlan(amount: number, per: number, month: string): PlanRow[] {
  const out: PlanRow[] = [];
  let left = amount;
  let m = month;
  while (left > 0 && per > 0) {
    const pay = out.length === MAX_PERIODS - 1 ? left : Math.min(per, left);
    out.push({ month: m, amount: pay });
    left -= pay;
    m = nextMonth(m);
  }
  return out;
}

const yuan = (n: number) => Math.round(n).toLocaleString("zh-TW");

/** 「3 月」;跟 base 不同年才寫年份 */
function monthName(month: string, base: string): string {
  const y = month.slice(0, 4);
  return `${y === base.slice(0, 4) ? "" : `${y} 年 `}${Number(month.slice(5))} 月`;
}

/** 「1 月薪水一次扣回 5,000 元」「1 月薪水開始，每月扣 5,000 元，共 4 期，最後一期 2,000 元，4 月還完」 */
export function planText(rows: readonly PlanRow[]): string {
  if (rows.length === 0) return "";
  const first = rows[0];
  const last = rows[rows.length - 1];
  const start = monthName(first.month, first.month);
  if (rows.length === 1) return `${start}薪水一次扣回 ${yuan(first.amount)} 元`;
  const tail = last.amount === first.amount ? "" : `，最後一期 ${yuan(last.amount)} 元`;
  return `${start}薪水開始，每月扣 ${yuan(first.amount)} 元，共 ${rows.length} 期${tail}，${monthName(last.month, first.month)}還完`;
}

/** 每一期在薪資單上的備註。done = 已經鎖定的那幾期(只算期數,不改它的備註) */
export function planNotes(rows: readonly PlanRow[], done = 0): string[] {
  const total = done + rows.length;
  let left = rows.reduce((t, r) => t + r.amount, 0);
  return rows.map((r, i) => {
    left -= r.amount;
    return `第 ${done + i + 1}／${total} 期${left > 0 ? `，扣完還剩 ${yuan(left)} 元` : "，扣完還清"}`;
  });
}

/**
 * 改這一期的扣款:這一期改扣 to 元,剩下的從下個月起照原本每月的金額重排。
 * 已經離職的人後面沒有薪水可以扣 → 剩下的變成要本人另外還(due)。
 */
export function movePlan(input: {
  /** 還沒鎖定的那幾期,舊的在前 */
  open: readonly PlanRow[];
  per: number;
  to: number;
  active: boolean;
}): { rows: PlanRow[]; due: number } {
  const all = input.open.reduce((t, r) => t + r.amount, 0);
  const month = input.open[0].month;
  const rest = all - input.to;
  const now: PlanRow[] = input.to > 0 ? [{ month, amount: input.to }] : [];
  if (!input.active) return { rows: now, due: rest };
  return { rows: [...now, ...advancePlan(rest, input.per, nextMonth(month))], due: 0 };
}

/**
 * 這個月到今天已經做到的薪水,不含加班和獎金。
 *   日薪:登記過的出勤天數 × 那天的日薪
 *   月薪:在職的每一天 × 那天的月薪 ÷ 除數(30),不超過整個月;留職停薪的日子不算
 */
export function earnedThisMonth(input: {
  today: string;
  hiredOn: string | null;
  payProfiles: readonly PayProfile[];
  attendance: readonly { work_date: string; days: number }[];
  monthlyDivisor: number;
  stops?: readonly StopPeriod[];
}): { daily: boolean; days: number; pay: number } {
  const { today, hiredOn, payProfiles } = input;
  const first = `${today.slice(0, 7)}-01`;
  let dailyDays = 0;
  let dailyPay = 0;
  for (const a of input.attendance) {
    if (a.work_date < first || a.work_date > today || a.days <= 0) continue;
    const p = payProfileOn(payProfiles, a.work_date);
    if (p?.employment_type !== "daily") continue;
    dailyDays += a.days;
    dailyPay += a.days * p.amount;
  }
  let monthDays = 0;
  let sum = 0;
  let top = 0;
  for (let d = Number(hiredOn && hiredOn > first ? hiredOn.slice(8) : 1); d <= Number(today.slice(8)); d++) {
    if (hiredOn && hiredOn > today) break;
    const date = `${today.slice(0, 7)}-${String(d).padStart(2, "0")}`;
    const p = payProfileOn(payProfiles, date);
    if (p?.employment_type !== "monthly" || isStopped({ stops: input.stops }, date)) continue;
    monthDays += 1;
    sum += p.amount;
    top = Math.max(top, p.amount);
  }
  const monthPay = input.monthlyDivisor > 0 ? Math.min(top, sum / input.monthlyDivisor) : 0;
  const daily = payProfileOn(payProfiles, today)?.employment_type !== "monthly";
  return { daily, days: daily ? dailyDays : monthDays, pay: Math.round(dailyPay + monthPay) };
}

export function advanceLimit(earned: number, pct: number): number {
  return Math.floor((earned * pct) / 100);
}

/** 之前還沒扣回的 + 這次,超過上限 → 要寫還款計畫 */
export function needsPlan(amount: number, owed: number, limit: number): boolean {
  return owed + amount > limit;
}

/** 填的金額有沒有問題;null = 可以送 */
export function advanceProblem(input: { amount: number; reason: string; needPlan: boolean; per: number }): string | null {
  const { amount, reason, needPlan, per } = input;
  if (!Number.isInteger(amount) || amount <= 0) return "要填預支金額";
  if (amount > 10_000_000) return "金額太大了，請再確認";
  if (reason.trim().length === 0) return "要寫為什麼要預支";
  if (reason.trim().length > ADVANCE_REASON_MAX) return `原因最多 ${ADVANCE_REASON_MAX} 個字`;
  if (!needPlan) return null;
  if (!Number.isInteger(per) || per <= 0) return "這個金額要寫還款計畫，填每個月扣多少";
  if (per > amount) return "每個月扣的比預支的還多";
  return null;
}
