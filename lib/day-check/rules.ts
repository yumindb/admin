import { OVERNIGHT_HOURS, taipeiClock, taipeiDay } from "@/lib/attendance/punch";
import {
  CLOCK_DAY,
  MAX_SITES,
  suggestDays,
  type AttendanceSite,
  type ClockDay,
  type DayValue,
  type Evidence,
  type RosterGroup,
} from "@/lib/payroll/attendance-days";
import { addDays } from "@/lib/payroll/schedule";

/**
 * 出工核對的規則(純函式)— 主管每天看打卡對不對,按確認才記成出勤。
 * 換算(幾天、加班幾小時)跟出勤登記是同一套:lib/payroll/attendance-days.ts。
 */

/* ---------------- 誰可以確認誰 ---------------- */

export type CheckPerson = {
  id: string;
  name: string;
  role: string;
  group: RosterGroup;
  /** 登記的直屬主管(帳號還在用的) */
  supervisorId: string | null;
  supervisor: string | null;
};

export type Checker = {
  id: string;
  role: string;
  /** 有「出勤登記」:本來就能點名 */
  rollCall: boolean;
};

/** 自己的不能自己確認。紅色數字與通知給誰另外看資料庫的 day_checkers(比這裡窄) */
export function canConfirm(actor: Checker, p: Pick<CheckPerson, "id" | "group" | "supervisorId">): boolean {
  if (p.id === actor.id) return false;
  if (p.supervisorId === actor.id) return true;
  if (p.group === "site") return actor.role === "site_supervisor" || actor.rollCall;
  return actor.role === "owner" || (actor.rollCall && p.supervisorId === null);
}

/* ---------------- 打卡 → 要記成的出勤 ---------------- */

export type DayFacts = {
  group: RosterGroup;
  clock?: ClockDay;
  evidence: readonly Evidence[];
  /** 去過的工地都回報合格了 */
  reported: boolean;
  /** 那天的加班單 */
  form?: { pending: boolean };
  /** 核准的假;all = 整天 */
  leave?: { name: string; all: boolean };
  /** 補休已經結清的加班時數(那天賺的已經改發錢了) */
  settled?: number;
};

/** 主管在畫面上選的:算幾天(時數不上不下才能選)、多待的要不要算加班 */
export type Choice = { days?: DayValue; stay?: boolean };

export const NOTE_REPORT_MISSING = "回報還沒做完，請核對";

const minutesOf = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/**
 * 現場人員在上班時間以外、但沒有算進加班的小時數(早到+晚走,滿半小時才有)。
 * 主管按「算加班」才算;有核准的加班單就照單子;辦公室一律只認加班單。
 */
export function stayHours(f: Pick<DayFacts, "group" | "clock" | "form">): number {
  const { clock, form } = f;
  if (f.group === "office" || !clock?.in || !clock.out || clock.otHours === null || clock.otHours > 0 || (form && !form.pending)) return 0;
  const { start, end } = CLOCK_DAY[f.group];
  const [from, to] = [minutesOf(clock.in), minutesOf(clock.out)];
  if (to <= from) return 0;
  const over = Math.max(0, Math.min(start, to) - from) + Math.max(0, to - Math.max(end, from));
  return over >= 30 ? Math.floor(over / 30) / 2 : 0;
}

/** 時數不上不下的時候可以選的天數;不用選 = 空的 */
export function dayChoices(f: Pick<DayFacts, "clock" | "evidence">): DayValue[] {
  const { clock } = f;
  if (!clock || clock.days === null || !clock.unsure) return [];
  return (clock.hours ?? 0) > 4.5 ? [1, 0.5] : [0.5, 0];
}

export type ConfirmedDay = { days: DayValue; ot_hours: number; sites: AttendanceSite[]; note: string | null; reported: boolean };

/** 按確認會記成什麼;還沒打下班卡 = null(不能確認) */
export function confirmDay(f: DayFacts, choice: Choice = {}): ConfirmedDay | null {
  const { clock, evidence, leave } = f;
  if (!clock || clock.days === null || clock.otHours === null) return null;
  const days = choice.days !== undefined && dayChoices(f).includes(choice.days) ? choice.days : suggestDays(evidence, clock);
  const ot = clock.otHours + (choice.stay ? stayHours(f) : 0);
  const came = days > 0 || ot > 0;
  const notes: string[] = [];
  if (leave) notes.push(leave.name + (leave.all && came ? "（有打卡，請核對）" : !leave.all && days === 1 ? "（打卡是全天，請核對）" : ""));
  if (f.group === "site" && days > 0 && !f.reported) notes.push(NOTE_REPORT_MISSING);
  if (f.settled !== undefined && f.settled !== ot) notes.push(settledNote(f.settled, ot));
  return {
    days,
    ot_hours: ot,
    sites: came ? evidence.slice(0, MAX_SITES).map((e) => ({ ...(e.case_id ? { case_id: e.case_id } : {}), label: e.label })) : [],
    note: notes.join("；") || null,
    reported: days > 0 && f.reported,
  };
}

export const SETTLED_NOTE = "補休結清後加班時數";
export const settledNote = (from: number, to: number) => `${SETTLED_NOTE}從 ${from} 改成 ${to} 小時，差額請核對`;

/** 回報補好了 / 又被改成不合格 → 確認過的那一天跟著改。沒有要改 = null */
export function reportedPatch(
  row: { days: number; note: string | null; reported: boolean },
  ok: boolean,
): { reported: boolean; note: string | null } | null {
  if (!(row.days > 0) || row.reported === ok) return null;
  const rest = (row.note ?? "").split("；").filter((s) => s && s !== NOTE_REPORT_MISSING);
  return { reported: ok, note: (ok ? rest : [...rest, NOTE_REPORT_MISSING]).join("；") || null };
}

/**
 * 出工先確認、加班單後來才核准 → 那一天的加班照單子重算。只會加,不會減:
 * 變少、或連天數都變了,留給主管自己重新確認。沒有要改 = null
 */
export function overtimePatch(row: { days: DayValue; ot_hours: number; note: string | null }, f: DayFacts): { ot_hours: number; note: string | null } | null {
  const now = confirmDay(f, { days: row.days });
  if (!now || now.days !== row.days || now.ot_hours <= row.ot_hours) return null;
  const rest = (row.note ?? "").split("；").filter((s) => s && !s.startsWith(SETTLED_NOTE));
  if (f.settled !== undefined && f.settled !== now.ot_hours) rest.push(settledNote(f.settled, now.ot_hours));
  return { ot_hours: now.ot_hours, note: rest.join("；") || null };
}

/** 確認過之後,打卡或加班單變了(補打卡、加班單核准):記的跟現在算出來的每一種選法都對不上 */
export function isStale(row: { days: number; ot_hours: number }, f: DayFacts): boolean {
  const now = confirmDay(f);
  if (!now) return false;
  const days: number[] = dayChoices(f).length > 0 ? dayChoices(f) : [now.days];
  return !days.includes(row.days) || ![now.ot_hours, now.ot_hours + stayHours(f)].includes(row.ot_hours);
}

/* ---------------- 每一列的提醒 ---------------- */

export const EARLY_IN = 7 * 60;

/** 確認之前要看一眼的事。working = 今天還在上班(還沒打下班不算問題) */
export function rowTips(f: DayFacts, day: { working: boolean; unscheduled: boolean; late: number }): string[] {
  const { clock, form } = f;
  const out: string[] = [];
  if (!clock) return out;
  if (!clock.in) out.push("沒有上班卡");
  else if (clock.days === null && !day.working) out.push("還沒打下班卡");
  if (day.unscheduled) out.push("那天沒有排班");
  if (clock.unsure) out.push(`上班時間做了 ${clock.hours} 小時，請確認算幾天`);
  else if (clock.days === 1 && suggestDays(f.evidence, clock) === 0.5) out.push("上工名單寫半天");
  if (day.late > 0) out.push(`晚到 ${day.late} 分鐘`);
  if (clock.in && minutesOf(clock.in) < EARLY_IN && (!form || form.pending)) out.push("7 點前就打卡");
  if ((clock.otHours ?? 0) > 0 && !form) out.push("沒有加班單，請問原因並請本人補單");
  if (form?.pending) out.push("加班單還在簽核");
  return out;
}

/* ---------------- 該來沒來 ---------------- */

/** 今天要過了上班時間多久還沒打卡才算 */
const ABSENT_AFTER_MIN = 60;

export type AbsentInput = {
  /** 現在(台北):日期與分鐘 */
  today: string;
  nowMinutes: number;
  group: RosterGroup;
  /** 那天該不該上班;null = 不知道(沒有班表的日薪人員) */
  planned: (date: string) => boolean | null;
  /** 那天有沒有交代:打卡、假單、補打卡申請、加班單,或出勤已經記過 */
  accounted: (date: string) => boolean;
  /** 最早看到哪一天 */
  since: string;
};

/** 那天該來、沒打卡也沒請假 → 已經連續幾個上班日;不是 = 0 */
export function absentRun(i: AbsentInput, date: string): number {
  const missing = (d: string) => {
    if (d > i.today || i.planned(d) !== true || i.accounted(d)) return false;
    return d < i.today || i.nowMinutes >= CLOCK_DAY[i.group].start + ABSENT_AFTER_MIN;
  };
  if (!missing(date)) return 0;
  let n = 1;
  for (let d = addDays(date, -1); d >= i.since; d = addDays(d, -1)) {
    if (i.planned(d) !== true) continue; // 放假、沒排班不算中斷
    if (!missing(d)) break;
    n += 1;
  }
  return n;
}

/* ---------------- 補打卡 ---------------- */

export type PunchLite = { event_type: string; at: string; case_id: string | null; place_id: string | null; label: string };
export type PunchMissing = "in" | "out" | "both";
export const PUNCH_MISSING_LABEL: Record<PunchMissing, string> = { in: "上班", out: "下班", both: "兩張都沒打" };
/** 幾天內的才能自己申請;更早的請會計改出勤 */
export const PUNCH_REQUEST_DAYS = 31;

export type PunchFit =
  | { ok: true; site: Pick<PunchLite, "case_id" | "place_id" | "label"> | null }
  | { ok: false; error: string };

/**
 * 要補的卡放不放得進那天的打卡。events = 那個人前後一天的打卡。
 * 只補下班的,地點就是那張上班卡的;其他的地點由本人選(site = null)。
 */
export function punchFits(events: readonly PunchLite[], want: { in?: string; out?: string }, now: number): PunchFit {
  const no = (error: string): PunchFit => ({ ok: false, error });
  const list = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const first = Date.parse((want.in ?? want.out)!);
  const last = Date.parse((want.out ?? want.in)!);
  if (Math.max(first, last) > now) return no("時間還沒到");
  if (want.in && want.out) {
    if (last <= first) return no("下班時間要比上班時間晚");
    if (last - first > OVERNIGHT_HOURS * 2 * 3_600_000) return no("上下班隔太久了，請再看一次時間");
  }
  const before = list.filter((e) => Date.parse(e.at) <= first).at(-1);
  const after = list.find((e) => Date.parse(e.at) >= last);
  if (list.some((e) => Date.parse(e.at) > first && Date.parse(e.at) < last)) return no("這段時間裡已經有打卡，請分開補");
  const open =
    before?.event_type === "clock_in" && first - Date.parse(before.at) <= OVERNIGHT_HOURS * 3_600_000 ? before : undefined;

  if (!want.in) {
    if (!open) return no("這個時間之前沒有上班卡，請選「兩張都沒打」");
    if (after?.event_type === "clock_out" && taipeiDay(after.at) === taipeiDay(want.out!)) {
      return no(`${taipeiClock(after.at)} 已經有下班卡了`);
    }
    return { ok: true, site: open };
  }
  if (!want.out) {
    const next = after && taipeiDay(after.at) === taipeiDay(want.in) ? after : undefined;
    if (!next) return no("這個時間之後沒有下班卡，請選「兩張都沒打」");
    return { ok: true, site: next.event_type === "clock_out" && !open ? next : null };
  }
  if (open && taipeiDay(open.at) === taipeiDay(want.in)) return no(`${taipeiClock(open.at)} 已經有上班卡，請選「下班」`);
  if (after?.event_type === "clock_out" && taipeiDay(after.at) === taipeiDay(want.out)) {
    return no(`${taipeiClock(after.at)} 已經有下班卡，請選「上班」`);
  }
  return { ok: true, site: null };
}

/* ---------------- 各案場工數 ---------------- */

const LUNCH = [12 * 60, 13 * 60] as const;
export const siteKey = (s: { case_id?: string | null; label: string }) => s.case_id ?? s.label;

/** 一天的打卡 → 在每個地方待了幾分鐘(扣中午)。一段 = 上班卡到下一張卡 */
export function siteMinutes(events: readonly { event_type: string; at: string; case_id: string | null; label: string }[]): Map<string, number> {
  const list = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const out = new Map<string, number>();
  list.forEach((e, i) => {
    const next = list[i + 1];
    if (e.event_type !== "clock_in" || !next) return;
    const from = minutesOf(taipeiClock(e.at));
    const to = minutesOf(taipeiClock(next.at));
    const noon = Math.max(0, Math.min(to, LUNCH[1]) - Math.max(from, LUNCH[0]));
    out.set(siteKey(e), (out.get(siteKey(e)) ?? 0) + Math.max(0, to - from - noon));
  });
  return out;
}

export type SiteWork = { key: string; label: string; days: number; ot: number; people: Map<string, { days: number; ot: number }> };

/** 出勤登記的天數、加班照打卡時間分到那天去的每個地方;沒有打卡可以對的平均分 */
export function splitToSites(
  rows: readonly { user_id: string; work_date: string; days: number; ot_hours: number; sites: readonly AttendanceSite[] }[],
  minutes: ReadonlyMap<string, ReadonlyMap<string, number>>,
): SiteWork[] {
  const out = new Map<string, SiteWork>();
  for (const r of rows) {
    if (!(r.days > 0 || r.ot_hours > 0)) continue;
    const sites = r.sites.length > 0 ? r.sites : [{ label: "沒寫地點" }];
    const spent = minutes.get(`${r.user_id}|${r.work_date}`);
    const time = sites.map((s) => spent?.get(siteKey(s)) ?? 0);
    const total = time.reduce((a, b) => a + b, 0);
    sites.forEach((s, i) => {
      const share = total > 0 ? time[i] / total : 1 / sites.length;
      if (share === 0) return;
      const site = out.get(siteKey(s)) ?? { key: siteKey(s), label: s.label, days: 0, ot: 0, people: new Map() };
      const who = site.people.get(r.user_id) ?? { days: 0, ot: 0 };
      who.days += r.days * share;
      who.ot += r.ot_hours * share;
      site.days += r.days * share;
      site.ot += r.ot_hours * share;
      site.people.set(r.user_id, who);
      out.set(site.key, site);
    });
  }
  return [...out.values()].sort((a, b) => b.days - a.days || b.ot - a.ot);
}

/* ---------------- 會計改出勤 ---------------- */

/** 改出勤的原因,點一下就填好 */
export const FIX_REASONS = ["忘記打卡，跟主任確認過", "打卡時間不對", "之前記錯了", "補登請假"] as const;

type Entry = { days: number | null; ot_hours: number; sites: readonly { label: string }[]; note: string | null; reported?: boolean; ot_comp?: boolean | null };
type Recorded = Omit<Entry, "days" | "reported" | "ot_comp"> & { days: number; reported: boolean; ot_comp: boolean | null };

/** 改已經登記的:有沒有動到會影響薪水的。規則同資料庫的 attendance_differs(備註只看曠職、沒排班) */
export function changesRecord(was: Recorded, now: Entry): boolean {
  if (now.days === null) return true;
  const said = (note: string | null, word: string) => (note ?? "").includes(word);
  const places = (s: readonly { label: string }[]) => JSON.stringify(s.map((x) => x.label));
  return (
    was.days !== now.days ||
    was.ot_hours !== now.ot_hours ||
    places(was.sites) !== places(now.sites) ||
    (now.reported !== undefined && was.reported !== now.reported) ||
    (now.ot_comp !== undefined && was.ot_comp !== now.ot_comp) ||
    ["曠職", "沒排班"].some((w) => said(was.note, w) !== said(now.note, w))
  );
}

/** 第一次登記,跟打卡對不起來的地方;對得上 = null */
export function oddEntry(now: Pick<Entry, "days" | "ot_hours">, f: DayFacts): string | null {
  const came = (now.days ?? 0) > 0 || now.ot_hours > 0;
  if (!came) return f.clock?.in && !f.leave ? "有打上班卡，記成沒來" : null;
  const calc = confirmDay(f);
  if (calc) {
    return isStale({ days: now.days ?? 0, ot_hours: now.ot_hours }, f) ? `照打卡是 ${calc.days} 天、加班 ${calc.ot_hours} 小時` : null;
  }
  // 沒有完整的打卡,但上工名單、日誌或回報有他
  if (f.evidence.some((e) => e.kinds.some((k) => k !== "clock"))) return null;
  return f.clock ? "打卡只有一張" : "沒有打卡，日誌和回報也沒有";
}
