import { NOTE_AWOL, NOTE_UNSCHEDULED } from "./attendance-days";
import { payProfileOn, type PayProfile } from "./pay-profiles";
import type { NewPayRules } from "./settings";

/**
 * 2027-01 起的薪資新制(純函式)。規則的數字全部來自設定 payroll.new_pay。
 *
 * 日薪人員:日薪總額不變,拆成「正常工資 + 定額假日工資」。
 *   定額拿來付休息日加給、國定假日出勤加發、國定假日放假工資;一個月合計不夠就補差額,有剩不收回、不留到下個月。
 *   加班費另外算,用(正常工資 + 回報獎金的每日平均)照勞基法第 24 條。
 *   另外加:回報獎金(合格天數 × 金額)、季績效獎金(2、5、8、11 月的薪水發上一季)。
 * 月薪人員:加班一律換補休;規則開放「給加班費」而且那天選了給錢,才照勞基法平日加班算錢。
 *
 * 一週 = 週一到週日。先算 5 天平日(國定假日不論上班或放假都占 1 天),再來 1 天是休息日,剩下的是例假。
 */

export type AttendanceInput = {
  work_date: string;
  days: number;
  ot_hours: number;
  /** 那天的回報合格 */
  reported?: boolean;
  /** 月薪人員:null/undefined 照規則、true 換補休、false 給加班費 */
  ot_comp?: boolean | null;
  note?: string | null;
};

/** 某一季的出勤 */
export type QuarterInput = {
  /** 「2026 年第 4 季」 */
  label: string;
  /** 那一季第一天 */
  start: string;
  days: number;
  /** 達標要幾天 */
  std: number;
  /** 有曠職就整季沒有 */
  absent: boolean;
  /** 曠職是哪幾天 */
  absent_dates?: string[];
};

export type DayKind = "work" | "rest" | "weekly" | "holiday";

export type PerfStatus = "ok" | "newcomer" | "none";

export function roundHalfUp(n: number): number {
  return Math.floor(n + 0.5 + 1e-7);
}

/** 平日加班:前 2 小時 × 4/3、之後 × 5/3 → 相當於幾個小時的時薪 */
export function weekdayOtWeight(hours: number): number {
  return (Math.min(hours, 2) * 4) / 3 + (Math.max(0, hours - 2) * 5) / 3;
}

function amountOn(table: readonly { from: string; amount: number }[], date: string): number {
  let best: { from: string; amount: number } | null = null;
  for (const row of table) if (row.from <= date && (!best || row.from >= best.from)) best = row;
  return best?.amount ?? 0;
}

export function minHourlyOn(rules: NewPayRules, date: string): number {
  return amountOn(rules.min_hourly, date);
}

export function minMonthlyOn(rules: NewPayRules, date: string): number {
  return amountOn(rules.min_monthly, date);
}

export function isNewPayMonth(rules: NewPayRules, month: string): boolean {
  return month >= rules.start_month;
}

export type RateSplit = { normal: number; quota: number; belowMin: boolean };

/** 日薪拆成正常工資 + 定額。定額 = 日薪 × 15% 取到 10 元;正常工資不能低於最低工資 × 每日工時,放不下就縮小定額 */
export function splitRate(rate: number, date: string, rules: NewPayRules, dailyHours: number): RateSplit {
  const floor = minHourlyOn(rules, date) * dailyHours;
  const want = roundHalfUp((rate * rules.quota_pct) / 1000) * 10;
  const quota = Math.max(0, Math.min(want, rate - floor));
  return { normal: rate - quota, quota, belowMin: rate < floor };
}

function mondayOf(date: string): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

/** 有上班的每一天是哪一種。workedDates 要含前後幾天,跨月的那一週才判斷得出來 */
export function dayKinds(
  workedDates: readonly string[],
  offHolidays: readonly string[],
  holidays: ReadonlySet<string>,
): Record<string, DayKind> {
  const weeks = new Map<string, { hol: number; list: string[] }>();
  const week = (d: string) => {
    const k = mondayOf(d);
    const w = weeks.get(k) ?? { hol: 0, list: [] };
    weeks.set(k, w);
    return w;
  };
  const kinds: Record<string, DayKind> = {};
  for (const d of offHolidays) week(d).hol += 1;
  for (const d of [...workedDates].sort()) {
    if (holidays.has(d)) {
      kinds[d] = "holiday";
      week(d).hol += 1;
    } else week(d).list.push(d);
  }
  for (const w of weeks.values()) {
    const work = Math.max(0, 5 - w.hol);
    w.list.forEach((d, i) => {
      kinds[d] = i < work ? "work" : i === work ? "rest" : "weekly";
    });
  }
  return kinds;
}

/**
 * 那天上班的話,是這個人那一週的休息日還是例假(出勤登記上的標示)。
 *   日薪:照這一週已經上了幾天算(跟薪水同一條 dayKinds);月薪:週六休息日、週日例假,補班日不算。
 */
export function weekMark(input: {
  date: string;
  daily: boolean;
  worked: (date: string) => boolean;
  /** 那天標了「沒排班」 */
  unscheduled: (date: string) => boolean;
  holidays: ReadonlySet<string>;
  makeupDays: ReadonlySet<string>;
}): "rest" | "weekly" | null {
  const { date, holidays } = input;
  const monday = mondayOf(date);
  const week = Array.from({ length: 7 }, (_, i) => {
    const t = new Date(`${monday}T00:00:00Z`);
    t.setUTCDate(t.getUTCDate() + i);
    return t.toISOString().slice(0, 10);
  });
  if (!input.daily) {
    if (holidays.has(date) || input.makeupDays.has(date)) return null;
    return date === week[5] ? "rest" : date === week[6] ? "weekly" : null;
  }
  const worked = week.filter((d) => d === date || input.worked(d));
  const off = week.filter((d) => holidays.has(d) && !worked.includes(d) && !input.unscheduled(d));
  const kind = dayKinds(worked, off, holidays)[date];
  return kind === "rest" || kind === "weekly" ? kind : null;
}

export type StopPeriod = { from: string; to: string };
export type Employment = {
  hired_on?: string | null;
  left_on?: string | null;
  /** 已核准的留職停薪:那幾天沒有底薪、沒有假日工資,也不用有出勤紀錄 */
  stops?: readonly StopPeriod[];
};
export const isStopped = (e: Employment, date: string): boolean => !!e.stops?.some((s) => s.from <= date && date <= s.to);

/** 放假而且要給假日工資的國定假日:那天是日薪、在職、沒上班,沒有標「沒排班」,班表也不是本來就沒排(unplanned) */
export function offHolidaysOf(
  payProfiles: readonly PayProfile[],
  employment: Employment,
  attendance: readonly AttendanceInput[],
  holidays: readonly string[],
  unplanned: readonly string[] = [],
): string[] {
  const byDate = new Map(attendance.map((a) => [a.work_date, a]));
  return holidays.filter((d) => {
    const p = payProfileOn(payProfiles, d);
    if (!p || p.employment_type !== "daily") return false;
    if ((employment.hired_on && d < employment.hired_on) || (employment.left_on && d > employment.left_on)) return false;
    if (isStopped(employment, d)) return false;
    if (unplanned.includes(d)) return false;
    const a = byDate.get(d);
    return !(a && (a.days > 0 || (a.note ?? "").includes(NOTE_UNSCHEDULED)));
  });
}

/* ---------------- 季績效獎金 ---------------- */

/** 這個薪資月份發哪一季:2 月發去年第 4 季、5 月第 1 季、8 月第 2 季、11 月第 3 季;其他月份沒有 */
export function payoutQuarter(month: string): { year: number; quarter: number; from: string; to: string; label: string } | null {
  const [y, m] = month.split("-").map(Number);
  if (![2, 5, 8, 11].includes(m)) return null;
  return m === 2 ? quarterOf(y - 1, 4) : quarterOf(y, (m - 2) / 3);
}

export function quarterOf(year: number, quarter: number) {
  const first = (quarter - 1) * 3 + 1;
  const last = new Date(Date.UTC(year, first + 2, 0)).toISOString().slice(0, 10);
  return {
    year,
    quarter,
    from: `${year}-${String(first).padStart(2, "0")}-01`,
    to: last,
    label: `${year} 年第 ${quarter} 季`,
  };
}

/** 把一季的出勤加總成 QuarterInput;until = 只算到哪一天(這一季還沒過完時) */
export function quarterInput(
  q: { year: number; quarter: number; from: string; to: string; label: string },
  rows: readonly { work_date: string; days: number; note?: string | null }[],
  rules: NewPayRules,
  until: string = q.to,
  /** 有排班、沒來也沒請假、還沒登記的日子 */
  noShows: readonly string[] = [],
): QuarterInput {
  const list = rows.filter((r) => r.work_date >= q.from && r.work_date <= q.to && r.work_date <= until);
  const absent = [
    ...list.filter((r) => r.days === 0 && (r.note ?? "").includes(NOTE_AWOL)).map((r) => r.work_date),
    ...noShows.filter((d) => d >= q.from && d <= q.to && d <= until),
  ].sort();
  return {
    label: q.label,
    start: q.from,
    days: list.reduce((t, r) => t + r.days, 0),
    std: perfStdDays(rules, q.year, q.quarter),
    absent: absent.length > 0,
    ...(absent.length > 0 ? { absent_dates: absent } : {}),
  };
}

/** 這個月所在的那一季 */
export function currentQuarter(month: string) {
  const [y, m] = month.split("-").map(Number);
  return quarterOf(y, Math.ceil(m / 3));
}

/** 那一季的標準天數;沒填的年度沿用最近一年 */
export function perfStdDays(rules: NewPayRules, year: number, quarter: number): number {
  const years = Object.keys(rules.perf_std).map(Number).sort((a, b) => a - b);
  if (years.length === 0) return 0;
  const pick = [...years].reverse().find((y) => y <= year) ?? years[0];
  return rules.perf_std[String(pick)][quarter - 1] ?? 0;
}

/** 那一季每週休 1 天(週日)、國定假日也放假,最多可以上班幾天。設標準天數時拿來對照 */
export function maxWorkDays(year: number, quarter: number, holidays: readonly string[]): number {
  const { from, to } = quarterOf(year, quarter);
  const off = new Set(holidays);
  let days = 0;
  for (const t = new Date(`${from}T00:00:00Z`); t.toISOString().slice(0, 10) <= to; t.setUTCDate(t.getUTCDate() + 1)) {
    if (t.getUTCDay() !== 0 && !off.has(t.toISOString().slice(0, 10))) days += 1;
  }
  return days;
}

/** 那一季第一天以前就到職 = 做滿一整季,才算;沒填到職日當作做滿 */
export function perfStatus(eligible: boolean, hiredOn: string | null | undefined, quarterStart: string): PerfStatus {
  if (!eligible) return "none";
  if (hiredOn && hiredOn > quarterStart) return "newcomer";
  return "ok";
}

export function perfPay(status: PerfStatus, quarter: QuarterInput | null | undefined, rules: NewPayRules): number {
  if (!quarter || quarter.absent || status !== "ok") return 0;
  // 標準天數是 0 = 還沒設定,不發(不然每個人都達標)
  if (!(quarter.std > 0) || quarter.days < quarter.std) return 0;
  return roundHalfUp(quarter.days * rules.perf_bonus);
}

/* ---------------- 日薪新制的一個月 ---------------- */

export type PerfInfo = { label: string; days: number; std: number; status: PerfStatus; absent: boolean; absent_dates?: string[] };

export type NewDailyExtra = {
  /** 第 6 天上班(休息日)幾天、加給多少 */
  rest_days: number;
  rest_pay: number;
  /** 第 7 天上班(例假):照休息日的方式算,月結會提醒 */
  weekly_days: number;
  weekly_pay: number;
  weekly_dates: string[];
  /** 國定假日上班、放假各幾天 */
  holiday_work: number;
  holiday_work_pay: number;
  holiday_off: number;
  holiday_off_pay: number;
  /** 上面四項合計(應付的假日工資) */
  due: number;
  /** 日薪裡已經含的定額 */
  quota_total: number;
  /** 補差額 = 應付 − 已含,不夠才補 */
  topup: number;
  report_days: number;
  report_pay: number;
  perf_pay: number;
  perf: PerfInfo | null;
  /** 這個月所在的那一季,到月底累計幾天(薪資單上給本人看進度) */
  progress?: PerfInfo | null;
  /** 回報獎金一天多少 */
  report_rate?: number;
  /** 績效獎金一天多少 */
  perf_rate?: number;
  /** 算進每月加班上限的時數(休息日出勤也算) */
  ot_cap_hours: number;
  /** 月底生效的日薪怎麼拆 */
  split: { normal: number; quota: number };
  below_min: boolean;
};

export function newDailyMonth(input: {
  month: string;
  monthEnd: string;
  payProfiles: readonly PayProfile[];
  employment: Employment;
  perfEligible: boolean;
  /** 這個月的出勤 */
  attendance: readonly AttendanceInput[];
  /** 含前後 6 天的出勤;沒給就只看這個月 */
  around?: readonly AttendanceInput[];
  holidays: readonly string[];
  /** 那一週有排班、這天卻沒排的國定假日 */
  unplanned?: readonly string[];
  quarter?: QuarterInput | null;
  progress?: QuarterInput | null;
  rules: NewPayRules;
  dailyHours: number;
}): { otPay: number; extra: NewDailyExtra } {
  const { month, monthEnd, payProfiles, employment, attendance, rules, dailyHours } = input;
  const around = input.around ?? attendance;
  const off = offHolidaysOf(payProfiles, employment, around, input.holidays, input.unplanned);
  const kinds = dayKinds(
    around.filter((a) => a.days > 0).map((a) => a.work_date),
    off,
    new Set(input.holidays),
  );

  const worked = attendance.filter((a) => a.days > 0);
  const totalDays = worked.reduce((x, a) => x + a.days, 0);
  const report_days = worked.filter((a) => a.reported).length;
  const report_pay = report_days * rules.report_bonus;
  // 回報獎金是工資的一部分,平均攤進每天再算加班與假日;績效獎金不算進來
  const perDayExtra = totalDays > 0 ? report_pay / totalDays : 0;
  const monthEndRate = payProfileOn(payProfiles, monthEnd)?.amount ?? 0;
  const splitOn = (d: string) => splitRate(payProfileOn(payProfiles, d)?.amount ?? monthEndRate, d, rules, dailyHours);
  const daily = (d: string) => splitOn(d).normal + perDayExtra;

  let ot = 0;
  let otCap = 0;
  let quota = 0;
  let below_min = false;
  const pay = { rest: 0, weekly: 0, holWork: 0, holOff: 0 };
  const count = { rest: 0, weekly: 0, holWork: 0, holOff: 0 };
  const weekly_dates: string[] = [];

  for (const a of attendance) {
    const hour = daily(a.work_date) / dailyHours;
    if (!(a.days > 0)) {
      // 那天只有加班、沒有正常出工:照平日加班算
      if (a.ot_hours > 0) {
        otCap += a.ot_hours;
        ot += hour * weekdayOtWeight(a.ot_hours);
      }
      continue;
    }
    const s = splitOn(a.work_date);
    if (s.belowMin) below_min = true;
    quota += s.quota * a.days;
    otCap += a.ot_hours;
    const kind = kinds[a.work_date];
    if (kind === "rest" || kind === "weekly") {
      const hours = dailyHours * a.days;
      // 前 2 小時加給 1/3、之後 2/3(日薪本身已經給了一倍)
      const more = hour * (Math.min(hours, 2) / 3 + (Math.max(0, hours - 2) * 2) / 3);
      pay[kind] += more;
      count[kind] += a.days;
      if (kind === "weekly") weekly_dates.push(a.work_date);
      otCap += hours;
      ot += (hour * a.ot_hours * 5) / 3;
    } else {
      ot += hour * weekdayOtWeight(a.ot_hours);
      if (kind === "holiday") {
        count.holWork += 1;
        pay.holWork += daily(a.work_date);
      }
    }
  }
  for (const d of off) {
    if (!d.startsWith(month)) continue;
    count.holOff += 1;
    pay.holOff += daily(d);
  }

  const rest_pay = roundHalfUp(pay.rest);
  const weekly_pay = roundHalfUp(pay.weekly);
  const holiday_work_pay = roundHalfUp(pay.holWork);
  const holiday_off_pay = roundHalfUp(pay.holOff);
  const quota_total = roundHalfUp(quota);
  const due = rest_pay + weekly_pay + holiday_work_pay + holiday_off_pay;

  const info = (q: QuarterInput | null | undefined): PerfInfo | null =>
    q
      ? {
          label: q.label,
          days: q.days,
          std: q.std,
          status: perfStatus(input.perfEligible, employment.hired_on, q.start),
          absent: q.absent,
          ...(q.absent_dates ? { absent_dates: q.absent_dates } : {}),
        }
      : null;
  const perf = info(input.quarter);
  // 整個月沒出工也要看得出日薪太低
  const end = splitRate(monthEndRate, monthEnd, rules, dailyHours);

  return {
    otPay: Math.ceil(ot - 1e-6),
    extra: {
      rest_days: count.rest,
      rest_pay,
      weekly_days: count.weekly,
      weekly_pay,
      weekly_dates,
      holiday_work: count.holWork,
      holiday_work_pay,
      holiday_off: count.holOff,
      holiday_off_pay,
      due,
      quota_total,
      topup: Math.max(0, due - quota_total),
      report_days,
      report_pay,
      report_rate: rules.report_bonus,
      perf_pay: perfPay(perf?.status ?? "none", input.quarter, rules),
      perf_rate: rules.perf_bonus,
      perf,
      progress: info(input.progress),
      ot_cap_hours: otCap,
      split: { normal: end.normal, quota: end.quota },
      below_min: below_min || end.belowMin,
    },
  };
}

/* ---------------- 月薪 ---------------- */

/**
 * 一個月當 divisor 天(30)攤:月中調薪、月中到離職都照「那一天生效的月薪」平均。
 * 留職停薪的每一天扣掉那天的月薪 ÷ divisor;在職的日子全部停薪 → 0。
 */
export function monthlyBase(input: {
  payProfiles: readonly PayProfile[];
  employment: Employment;
  current: number;
  monthEnd: string;
  divisor: number;
}): { base: number; payDays: number | null; stopDays: number } {
  const full = employedBase(input);
  const { payProfiles, employment, current, monthEnd, divisor } = input;
  if (!employment.stops?.length || !(divisor > 0)) return { ...full, stopDays: 0 };
  let worked = 0;
  let stopDays = 0;
  let off = 0;
  for (let n = 1; n <= Number(monthEnd.slice(8)); n++) {
    const d = `${monthEnd.slice(0, 8)}${String(n).padStart(2, "0")}`;
    if ((employment.hired_on && d < employment.hired_on) || (employment.left_on && d > employment.left_on)) continue;
    if (!isStopped(employment, d)) worked += 1;
    else {
      stopDays += 1;
      off += monthlyRateOn(payProfiles, d, current);
    }
  }
  if (stopDays === 0) return { ...full, stopDays };
  return { ...full, stopDays, base: worked === 0 ? 0 : Math.max(0, roundHalfUp(full.base - off / divisor)) };
}

function employedBase(input: {
  payProfiles: readonly PayProfile[];
  employment: Employment;
  current: number;
  monthEnd: string;
  divisor: number;
}): { base: number; payDays: number | null } {
  const { payProfiles, employment, current, monthEnd, divisor } = input;
  const first = `${monthEnd.slice(0, 7)}-01`;
  const lastDay = Number(monthEnd.slice(8));
  const dayOf = (n: number) => `${monthEnd.slice(0, 8)}${String(n).padStart(2, "0")}`;
  let base = current;

  if (divisor > 0) {
    const slots = Array.from({ length: Math.round(divisor) }, (_, i) =>
      payProfileOn(payProfiles, dayOf(Math.min(i + 1, lastDay))),
    );
    if (slots.every((p) => p?.employment_type === "monthly") && slots.some((p) => p?.amount !== current)) {
      base = roundHalfUp(slots.reduce((t, p) => t + (p?.amount ?? 0), 0) / slots.length);
    }
  }

  const from = employment.hired_on && employment.hired_on > first ? employment.hired_on : first;
  const to = employment.left_on && employment.left_on < monthEnd ? employment.left_on : monthEnd;
  if (from === first && to === monthEnd) return { base, payDays: null };
  if (from > to) return { base: divisor > 0 ? 0 : base, payDays: 0 };

  const a = Number(from.slice(8));
  const b = Number(to.slice(8));
  if (divisor > 0) {
    let sum = 0;
    for (let n = a; n <= b; n++) sum += monthlyRateOn(payProfiles, dayOf(n), current);
    base = Math.min(base, roundHalfUp(sum / divisor));
  }
  return { base, payDays: b - a + 1 };
}

export function monthlyRateOn(payProfiles: readonly PayProfile[], date: string, current: number): number {
  const p = payProfileOn(payProfiles, date);
  return p && p.employment_type === "monthly" ? p.amount : current;
}

/** 這天的加班是不是換補休 */
export function isComp(a: Pick<AttendanceInput, "ot_comp">, rules: NewPayRules): boolean {
  return !(rules.monthly_ot_payable && a.ot_comp === false);
}

/** 月薪人員的加班費(只算選了給錢的那幾天),照那天生效的月薪、勞基法平日加班 */
export function monthlyOtPay(input: {
  rows: readonly AttendanceInput[];
  payProfiles: readonly PayProfile[];
  current: number;
  divisor: number;
  dailyHours: number;
}): number {
  const { rows, payProfiles, current, divisor, dailyHours } = input;
  if (!(divisor > 0) || !(dailyHours > 0)) return 0;
  const sum = rows.reduce(
    (t, a) => t + (monthlyRateOn(payProfiles, a.work_date, current) / divisor / dailyHours) * weekdayOtWeight(a.ot_hours),
    0,
  );
  return Math.max(0, Math.ceil(sum - 1e-6));
}

/* ---------------- 沒有出勤紀錄的日子 ---------------- */

/** 鎖定前要看過的日子。why 沒寫 = 沒有出勤紀錄;有寫 = 有打卡還沒確認、備註寫了要核對…同一個人可以有好幾列 */
export type MissingDay = { id: string; name: string; dates: string[]; why?: string };

/**
 * 該有紀錄卻沒有的日子(月結前要有人看過):週日不算;週六和國定假日只問日薪人員,而且那天有別的日薪人員上班才問。
 * 記了「沒來」(days = 0)的算有紀錄;班表排休的不問。
 */
export function missingDays(input: {
  month: string;
  monthEnd: string;
  today: string;
  people: readonly {
    id: string;
    name: string;
    employment: Employment;
    /** 那天是不是日薪(看生效的薪制) */
    payProfiles: readonly PayProfile[];
    recorded: ReadonlySet<string>;
  }[];
  holidays: ReadonlySet<string>;
  /** 那天有日薪人員上班 */
  dailyWorked: ReadonlySet<string>;
  /** 班表那天排休 */
  off?: (id: string, date: string) => boolean;
}): MissingDay[] {
  const { month, monthEnd, today, people, holidays, dailyWorked, off } = input;
  const last = Number(monthEnd.slice(8));
  const out: MissingDay[] = [];
  for (const p of people) {
    const dates: string[] = [];
    for (let n = 1; n <= last; n++) {
      const d = `${month}-${String(n).padStart(2, "0")}`;
      if (d > today || p.recorded.has(d) || off?.(p.id, d)) continue;
      const { hired_on, left_on } = p.employment;
      if ((hired_on && d < hired_on) || (left_on && d > left_on) || isStopped(p.employment, d)) continue;
      const pay = payProfileOn(p.payProfiles, d);
      if (!pay) continue;
      const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
      if (wd === 0) continue;
      if ((wd === 6 || holidays.has(d)) && !(pay.employment_type === "daily" && dailyWorked.has(d))) continue;
      dates.push(d);
    }
    if (dates.length > 0) out.push({ id: p.id, name: p.name, dates });
  }
  return out;
}

/** 確認的那一份清單;之後有人補了紀錄或又多一天,就要重新確認 */
export function missingDaysKey(list: readonly { id: string; dates: readonly string[]; why?: string }[]): string {
  return list
    .map((p) => `${p.id}${p.why ? `(${p.why})` : ""}:${p.dates.join(",")}`)
    .sort()
    .join("|");
}
