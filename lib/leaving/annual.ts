import { addDays } from "@/lib/payroll/schedule";
import { serviceMonths } from "@/lib/requests/allowance";

/**
 * 特休(勞基法 38 條,純函式)。照每個人的到職日算,一年一輪:
 * 滿半年 3 天、1 年 7、2 年 10、3 年 14、5 年 15、10 年起每年多 1 天到 30。
 */
export function annualDays(months: number): number {
  if (months < 6) return 0;
  const years = Math.floor(months / 12);
  if (years < 1) return 3;
  if (years < 2) return 7;
  if (years < 3) return 10;
  if (years < 5) return 14;
  if (years < 10) return 15;
  return Math.min(30, years + 6);
}

/** 到職日之後第 n 個月的同一天;那個月沒有這一天就用月底的隔天(跟 serviceMonths 同一條) */
function monthsAfter(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const text = (day: number) => `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return d <= last ? text(d) : addDays(text(last), 1);
}

/** 這一天所在的特休年度:從哪天起、到哪天(含)、有幾天。還沒滿半年 → null */
export function annualYear(hiredOn: string, on: string): { from: string; to: string; days: number } | null {
  const months = serviceMonths(hiredOn, on);
  if (months < 6) return null;
  const start = months < 12 ? 6 : Math.floor(months / 12) * 12;
  return {
    from: monthsAfter(hiredOn, start),
    to: addDays(monthsAfter(hiredOn, start === 6 ? 12 : start + 12), -1),
    days: annualDays(months),
  };
}

export type AnnualBalance = { from: string; to: string; days: number; used: number; left: number };

/**
 * 這個年度還有幾天。
 *   leaves   假單上的特休,一天一列(半天 = 0.5)
 *   noted    出勤登記備註寫「特休」的日子(沒有走假單的),跟假單同一天只算一次
 *   before   系統上線前這個年度已經休掉的天數(人員管理填的),從 from 起算的那一年度才算
 */
export function annualBalance(input: {
  hiredOn: string | null;
  on: string;
  leaves: readonly { date: string; days: number }[];
  noted: readonly { date: string; days: number }[];
  before: { days: number; from: string } | null;
}): AnnualBalance | null {
  if (!input.hiredOn) return null;
  const year = annualYear(input.hiredOn, input.on);
  if (!year) return { from: input.hiredOn, to: input.on, days: 0, used: 0, left: 0 };
  const byDate = new Map<string, number>();
  for (const d of [...input.noted, ...input.leaves]) {
    if (d.date < year.from || d.date > year.to) continue;
    byDate.set(d.date, Math.min(1, Math.max(byDate.get(d.date) ?? 0, d.days)));
  }
  const before = input.before && input.before.from >= year.from && input.before.from <= year.to ? input.before.days : 0;
  const used = [...byDate.values()].reduce((t, n) => t + n, 0) + before;
  return { ...year, used, left: Math.max(0, year.days - used) };
}
