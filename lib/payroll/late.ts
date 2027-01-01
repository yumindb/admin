import { CLOCK_DAY, type ClockDay, type RosterGroup } from "./attendance-days";
import { roundHalfUp } from "./new-pay";
import type { LateRules } from "./settings";

/**
 * 遲到(業主定的規則,員工守則第十條)— 純函式。
 *
 *   一個月幾次以內、每次幾分鐘以內都不扣;超過任何一項 → 全勤及績效獎金取消,
 *   遲到總分鐘減掉寬限(次數 × 分鐘)之後,照每分鐘薪資扣。
 *   每分鐘 = 月薪 ÷ 30 ÷ 60 ÷ 8,取到 0.1 元。只算月薪人員;日薪人員只標出來。
 */

/** 第一張上班卡比上班時間晚幾分鐘 */
export function lateMinutes(clockIn: string | undefined, group: RosterGroup): number {
  if (!clockIn) return 0;
  const [h, m] = clockIn.split(":").map(Number);
  return Math.max(0, h * 60 + m - CLOCK_DAY[group].start);
}

export type LateCut = { count: number; total: number; ok: boolean; minutes: number; perMinute: number; amount: number };

export function lateCut(
  list: readonly number[],
  monthly: number,
  rules: LateRules,
  work: { monthly_divisor_days: number; daily_hours: number },
): LateCut {
  const l = list.filter((x) => x > 0);
  const total = l.reduce((a, b) => a + b, 0);
  const ok = l.length <= rules.free_times && l.every((x) => x <= rules.free_each);
  const minutes = ok ? 0 : Math.max(0, total - rules.free_times * rules.free_each);
  const days = work.monthly_divisor_days;
  const perMinute = days > 0 && work.daily_hours > 0 ? Math.round((monthly / days / 60 / work.daily_hours) * 10) / 10 : 0;
  return { count: l.length, total, ok, minutes, perMinute, amount: roundHalfUp(perMinute * minutes) };
}

/**
 * 這個月哪幾天遲到、各幾分鐘。
 * 不算的日子:那天請了假(早上請假、下午才來)、放假的日子來加班、還沒過完的今天照算(卡已經打了)。
 */
export function lateDays(
  clocks: Readonly<Record<string, ClockDay>>,
  p: { id: string; group: RosterGroup; skip: (date: string) => boolean },
  dates: readonly string[],
): { date: string; minutes: number }[] {
  return dates.flatMap((date) => {
    const minutes = p.skip(date) ? 0 : lateMinutes(clocks[`${p.id}|${date}`]?.in, p.group);
    return minutes > 0 ? [{ date, minutes }] : [];
  });
}
