import type { RosterGroup } from "@/lib/payroll/attendance-days";

/**
 * 加班單(2027-01,業主定的規則)— 純函式,表單預覽與伺服器檢查用同一份。
 *
 * 一張單最多 10 列,每列一天的一段時間。平日、假日由系統照日期判斷,不用選。
 * 時數:扣掉中午 12:00–13:00,每滿半小時算一次。
 * 送出後:直屬主管(現場人員沒登記直屬主管就是工地主任)→ 協理 → 核定人(資料庫的 overtime_signers 決定是誰)。
 */

/** weekday 平日、rest 休息日、holiday 國定假日(不占每月上限) */
export type OvertimeKind = "weekday" | "rest" | "holiday";
/** weekly = 一定要休息的那一天,不能申請 */
export type OvertimeDayKind = OvertimeKind | "weekly";
export type OvertimeStep = "lead" | "deputy" | "owner";
export type OvertimeStatus = "pending" | "approved" | "rejected" | "cancelled";
export type PayType = "daily" | "monthly";

export const OVERTIME_KIND_LABEL: Record<OvertimeKind, string> = {
  weekday: "平日加班",
  rest: "假日加班",
  holiday: "國定假日加班",
};
export const OVERTIME_STEP_LABEL: Record<OvertimeStep, string> = {
  lead: "直屬主管",
  deputy: "協理",
  owner: "核定人",
};
export const OVERTIME_STATUS_LABEL: Record<OvertimeStatus, string> = {
  pending: "簽核中",
  approved: "已核准",
  rejected: "已退回",
  cancelled: "已取消",
};

export const MAX_OVERTIME_ROWS = 10;
export const OVERTIME_REASON_MAX = 60;
/** 事後補單的原因至少幾個字:要寫誰臨時要求、做了什麼 */
export const LATE_REASON_MIN = 10;
/** 最多可以先申請幾天後的加班 */
export const MAX_DAYS_AHEAD = 60;

const LUNCH = [12 * 60, 13 * 60] as const;
export type Span = readonly [number, number];

const lap = (a: number, b: number, x: number, y: number) => Math.max(0, Math.min(b, y) - Math.max(a, x));

/** 「17:30」→ 1050;「24:00」→ 1440;看不懂 → null */
export function parseHm(hm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m) return null;
  const n = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[2]) < 60 && n <= 1440 ? n : null;
}
export function formatHm(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

/** 扣掉午休,每滿半小時算一次 */
export function overtimeHours(start: number, end: number): number {
  if (end <= start) return 0;
  return Math.floor((end - start - lap(start, end, LUNCH[0], LUNCH[1])) / 30) / 2;
}

const DAY_MS = 86_400_000;
const utc = (d: string) => Date.parse(`${d}T00:00:00Z`);
const shift = (d: string, n: number) => new Date(utc(d) + n * DAY_MS).toISOString().slice(0, 10);
const weekday = (d: string) => new Date(utc(d)).getUTCDay();

export type DayContext = {
  /** 假日行事曆:日期 → 是不是補班日(false = 放假) */
  holidays: ReadonlyMap<string, boolean>;
  /** 出勤登記已經有的天數(日期 → 0 / 0.5 / 1) */
  recorded: ReadonlyMap<string, number>;
  /** 日薪人員雙方確認過的班表(日期 → 有沒有排);沒有確認過的月份不在裡面 */
  planned?: ReadonlyMap<string, boolean>;
};

/**
 * 這一天加班算哪一種。
 *   國定假日 → holiday、補班日 → 平日。
 *   月薪:週日一定要休息、週六是假日加班。
 *   日薪:跟薪水同一套 — 一週先算 5 天平日(國定假日占 1 天),再來 1 天是假日加班,第 7 天一定要休息。
 *         還沒登記出勤的日子看班表;沒有確認過的班表,週一到週五當成有上班。
 *         班表上沒有排班的日子來上班 → 假日加班;加上那天就滿 7 天的 → 一定要休息。
 */
export function overtimeDayKind(date: string, payType: PayType, ctx: DayContext): OvertimeDayKind {
  const h = ctx.holidays.get(date);
  if (h !== undefined) return h ? "weekday" : "holiday";
  const wd = weekday(date);
  if (payType === "monthly") return wd === 0 ? "weekly" : wd === 6 ? "rest" : "weekday";
  const off = ctx.planned?.get(date) === false;
  let others = 0;
  for (let i = 0, n = (wd + 6) % 7; i < 7; i++) {
    const d = shift(date, i - n);
    // 沒排班的日子要連那一週後面的一起看;其他的只看前面幾天
    if (i === n || (i > n && !off)) continue;
    const days = ctx.recorded.get(d);
    if (ctx.holidays.get(d) === false) others += 1;
    else if (days !== undefined) others += days > 0 ? 1 : 0;
    else others += (ctx.planned?.get(d) ?? (weekday(d) >= 1 && weekday(d) <= 5)) ? 1 : 0;
  }
  return others >= 6 ? "weekly" : others === 5 || off ? "rest" : "weekday";
}

export type OvertimeRow = { date: string; start: number; end: number; reason: string };
/** 本人其他還有效(簽核中、已核准)的列 */
export type ExistingRow = { date: string; start: number; end: number; kind: OvertimeKind; hours: number };

export type OvertimeRules = {
  /** 幾天內可以補單 */
  lateDays: number;
  /** 一天最多幾小時 */
  weekdayCap: number;
  offDayCap: number;
  /** 一個月最多幾小時(國定假日不算) */
  monthCap: number;
};

export type OvertimeContext = DayContext & {
  today: string;
  payType: PayType;
  /** 上班時間(從 0 點起算的分鐘) */
  workDay: { start: number; end: number };
  existing: readonly ExistingRow[];
  rules: OvertimeRules;
  /** 過去幾天的打卡:日期 → 上下班都有打的段;null = 不檢查(打卡功能沒開) */
  punches: ReadonlyMap<string, readonly Span[]> | null;
};

export type CheckedRow = {
  kind: OvertimeDayKind | null;
  hours: number;
  late: boolean;
  error: string | null;
};

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(utc(d)) && shift(d, 0) === d;

/** 一張單逐列檢查;error 都是 null 才能送。順序 = 先看這一列自己,再看跟其他列加起來 */
export function checkOvertime(rows: readonly OvertimeRow[], ctx: OvertimeContext): CheckedRow[] {
  const { rules, workDay } = ctx;
  const out: CheckedRow[] = [];
  const accepted: ExistingRow[] = [...ctx.existing];
  for (const r of rows) {
    if (!isDate(r.date)) {
      out.push({ kind: null, hours: 0, late: false, error: "請選日期" });
      continue;
    }
    const kind = overtimeDayKind(r.date, ctx.payType, ctx);
    const hours = overtimeHours(r.start, r.end);
    const late = r.date < ctx.today;
    const row: CheckedRow = { kind, hours, late, error: null };
    out.push(row);
    const reason = r.reason.trim();
    const fail = (error: string) => {
      row.error = error;
    };

    if (r.date > shift(ctx.today, MAX_DAYS_AHEAD)) fail(`最多先申請 ${MAX_DAYS_AHEAD} 天內的加班`);
    else if (late && r.date < shift(ctx.today, -rules.lateDays)) fail(`加班過了 ${rules.lateDays} 天就不能補單`);
    else if (kind === "weekly") fail(`${md(r.date)} 是一定要休息的那一天，不能申請加班`);
    else if (r.end <= r.start) fail("結束時間要比開始晚；做到半夜的分兩列，前一天寫到 24:00");
    else if (hours < 0.5) fail("加班至少半小時（中午 12:00–13:00 不算）");
    else if (kind === "weekday" && lap(r.start, r.end, workDay.start, workDay.end) > 0) {
      fail(`平日 ${formatHm(workDay.start)}–${formatHm(workDay.end)} 是上班時間，不能算加班`);
    } else if (reason.length < 2) fail("請寫加班要做什麼");
    else if (late && reason.length < LATE_REASON_MIN) fail(`補單的原因至少 ${LATE_REASON_MIN} 個字：誰臨時要求的、做了什麼`);
    else if (reason.length > OVERTIME_REASON_MAX) fail(`原因最多 ${OVERTIME_REASON_MAX} 個字`);
    else if (late && ctx.punches && !(ctx.punches.get(r.date) ?? []).some(([a, b]) => lap(a, b, r.start, r.end) > 0)) {
      fail(`${md(r.date)} 這段時間沒有上下班都有打的紀錄，請先申請補打卡`);
    } else if (kind !== null) {
      const clash = accepted.find((x) => x.date === r.date && lap(x.start, x.end, r.start, r.end) > 0);
      const cap = kind === "weekday" ? rules.weekdayCap : rules.offDayCap;
      const day = accepted.filter((x) => x.date === r.date).reduce((t, x) => t + x.hours, 0);
      const month = accepted
        .filter((x) => x.date.slice(0, 7) === r.date.slice(0, 7) && x.kind !== "holiday")
        .reduce((t, x) => t + x.hours, 0);
      if (clash) fail(`${md(r.date)} ${formatHm(clash.start)}–${formatHm(clash.end)} 已經申請過了`);
      else if (day + hours > cap) fail(`${OVERTIME_KIND_LABEL[kind]}一天最多 ${cap} 小時，${md(r.date)} 加起來是 ${day + hours} 小時`);
      else if (kind !== "holiday" && month + hours > rules.monthCap) {
        fail(`${Number(r.date.slice(5, 7))} 月加起來 ${month + hours} 小時，超過每月上限 ${rules.monthCap} 小時`);
      } else accepted.push({ date: r.date, start: r.start, end: r.end, kind, hours });
    }
  }
  return out;
}

/** 新增一列時的預設時間:下班後兩小時 */
export function defaultRange(workDay: { start: number; end: number }): Span {
  return [workDay.end, workDay.end + 120];
}

/** 這個人是現場(8–17)還是辦公室(8:30–17:30);跟打卡換算同一套分法 */
export type OvertimeGroup = RosterGroup;
