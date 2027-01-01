import { dayKinds, type DayKind } from "./new-pay";
import { addDays, tooLongRun, weekDates, weekStartOf } from "./schedule";

/**
 * 日薪人員每個月自己排班(migration-2.70)的純函式。
 *   本人排 → 主管確認才算數 → 確認後要改,一方提出、另一方同意。
 *   一週的第 7 天不能排(國定假日不論上班放假都占 1 天)、不能連續上班超過 6 天,跨月一起看。
 */

/** 最多先排到幾個月後 */
export const PLAN_MONTHS_AHEAD = 2;
export const CHANGE_REASON_MAX = 100;

export const nextMonth = (month: string, n = 1): string => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};

export function monthDates(month: string): string[] {
  const first = `${month}-01`;
  const out: string[] = [];
  for (let d = first; d.startsWith(month); d = addDays(d, 1)) out.push(d);
  return out;
}

const isSunday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0;

/** 還沒排過的月份先帶這個:週一到週六,扣掉國定假日與標過的排休 */
export function defaultPlan(month: string, from: string, holidays: ReadonlySet<string>, dayOffs: ReadonlySet<string>): string[] {
  return monthDates(month).filter((d) => d >= from && !isSunday(d) && !holidays.has(d) && !dayOffs.has(d));
}

export type PlanProblems = {
  /** 一定要休的日子(那一週的第 7 天) */
  mustRest: string[];
  /** 那幾週有放假的國定假日(國定假日不能當作休息的那一天) */
  offHoliday: boolean;
  /** 連續上班超過 6 天的那一段 */
  run: { from: string; to: string; days: number } | null;
};

const offHolidays = (all: ReadonlySet<string>, holidays: ReadonlySet<string>) => [...holidays].filter((h) => !all.has(h));

/** 加上 days 之後行不行。others = 其他已經要上班的日子(前後月份、還在等同意的改班) */
export function planProblems(days: readonly string[], others: Iterable<string>, holidays: ReadonlySet<string>): PlanProblems {
  const rest = [...others];
  const all = new Set([...rest, ...days]);
  const off = offHolidays(all, holidays);
  const kinds = dayKinds([...all], off, holidays);
  const mustRest: string[] = [];
  let offHoliday = false;
  for (const week of new Set(days.map(weekStartOf))) {
    const dates = weekDates(week);
    if (!dates.some((d) => kinds[d] === "weekly")) continue;
    // 要休哪天都可以,先標這次排的最後一天
    mustRest.push(days.filter((d) => dates.includes(d)).sort().at(-1)!);
    offHoliday ||= dates.some((d) => off.includes(d));
  }
  return { mustRest: mustRest.sort(), offHoliday, run: tooLongRun(rest, days) };
}

/** 每個上班日是哪一種(主管看:休息日、國定假日上班要給加給) */
export function planKinds(days: readonly string[], around: readonly string[], holidays: ReadonlySet<string>): Record<string, DayKind> {
  const all = new Set([...around, ...days]);
  return dayKinds([...all], offHolidays(all, holidays), holidays);
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;

export function problemText(p: PlanProblems): string | null {
  if (p.mustRest.length > 0) {
    return `${p.mustRest.map(md).join("、")} 那一週排太滿，${p.offHoliday ? "除了國定假日，還要再空一天休息" : "要空一天休息"}`;
  }
  if (p.run) return `${md(p.run.from)} 到 ${md(p.run.to)} 連續上班 ${p.run.days} 天，最多 6 天，中間要休 1 天`;
  return null;
}

/* ---------------- 送出 ---------------- */

export type PlanDraft = {
  month: string;
  /** 從哪一天開始排(已經過去的日子不能改) */
  from: string;
  around: readonly string[];
  holidays: ReadonlySet<string>;
};

/** 可以送出就是 null */
export function checkPlan(days: readonly string[], plan: PlanDraft): string | null {
  if (days.length === 0) return "還沒排要上班的日子";
  const inMonth = new Set(monthDates(plan.month));
  if (new Set(days).size !== days.length || days.some((d) => !inMonth.has(d) || d < plan.from)) {
    return "日期不對，請重新整理再排一次";
  }
  return problemText(planProblems(days, plan.around, plan.holidays));
}

/* ---------------- 改班 ---------------- */

export type OpenChange = { work_date: string; to_work: boolean };

/** 這一天改得了嗎。days = 這個月確認過的上班日;pending = 其他還在等同意的改班(當作會通過,免得一個一個同意後連成 7 天) */
export function checkChange(
  date: string,
  toWork: boolean,
  plan: { days: readonly string[]; around: readonly string[]; holidays: ReadonlySet<string>; today: string },
  pending: readonly OpenChange[],
): string | null {
  if (date < plan.today) return "那天已經過了，不能再改班";
  const on = plan.days.includes(date);
  if (on === toWork) return toWork ? "那天本來就要上班" : "那天本來就沒有排班";
  if (!toWork) return null;
  const others = [...plan.days, ...plan.around, ...pending.filter((c) => c.to_work).map((c) => c.work_date)].filter((d) => d !== date);
  const p = planProblems([date], others, plan.holidays);
  if (p.mustRest.length > 0) return `那一週已經排滿，不能再加一天（${p.offHoliday ? "國定假日不算休息日，" : ""}等同意的改班也算）`;
  if (p.run) return `會連續上班 ${p.run.days} 天，最多 6 天（等同意的改班也算）`;
  return null;
}

/* ---------------- 那天有沒有排班 ---------------- */

export type PlanBook = {
  has: (userId: string, date: string) => boolean;
  /** 本來就沒有排班:那個月雙方確認過、那天沒有排;沒有確認過的月份,看那一週辦公室有沒有排別天 */
  off: (userId: string, date: string) => boolean;
  /** 那個月的班表雙方確認過(從 from_date 起) */
  confirmed: (userId: string, date: string) => boolean;
};

export function planBook(
  entries: readonly { user_id: string; work_date: string }[],
  confirmed: readonly { user_id: string; month: string; from_date: string }[],
): PlanBook {
  const on = new Map<string, Set<string>>();
  for (const e of entries) (on.get(e.user_id) ?? on.set(e.user_id, new Set()).get(e.user_id)!).add(e.work_date);
  const since = new Map(confirmed.map((c) => [`${c.user_id}|${c.month}`, c.from_date]));
  const has = (id: string, d: string) => on.get(id)?.has(d) ?? false;
  const isConfirmed = (id: string, d: string) => {
    const from = since.get(`${id}|${d.slice(0, 7)}`);
    return from !== undefined && d >= from;
  };
  return {
    has,
    confirmed: isConfirmed,
    off: (id, d) => !has(id, d) && (isConfirmed(id, d) || weekDates(weekStartOf(d)).some((x) => has(id, x) && !isConfirmed(id, x))),
  };
}
