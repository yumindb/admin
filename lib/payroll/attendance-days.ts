import { OVERNIGHT_HOURS, taipeiDay, type PunchEvent } from "@/lib/attendance/punch";
import { reportedBy, siteDays, type LogRow, type ReportRow } from "@/lib/attendance/site-report";

/**
 * 每日出勤登記(attendance_days,migration-2.44)的型別與純函式。
 *
 * 裕民算薪水的依據是會計每天點名:每人每天 1 / 0.5 / 0 天、去了哪些工地、加班幾小時、備註。
 * 工地人員以「天」計,只有加班算小時。月結(出勤天數 × 日薪 + 加班費)只看這張表。
 *
 * 「沒有列」跟「days = 0」是兩回事:前者 = 還沒點名,後者 = 明確記沒來。
 */

export type DayValue = 0 | 0.5 | 1;

export type AttendanceSite = {
  /** 對得到案件就帶 id(之後算各案人工成本用);倉庫、辦證這種不是案件的地方沒有 */
  case_id?: string;
  label: string;
};

export type AttendanceSource = "manual" | "log" | "leave" | "punch";
export const toAttendanceSource = (v: unknown): AttendanceSource => (v === "log" || v === "leave" || v === "punch" ? v : "manual");

export type AttendanceDay = {
  user_id: string;
  /** YYYY-MM-DD */
  work_date: string;
  days: DayValue;
  ot_hours: number;
  sites: AttendanceSite[];
  note: string | null;
  /** leave = 假單核准時系統寫的(沒來);punch = 主管在出工核對按確認的 */
  source: AttendanceSource;
  /** 回報合格(migration-2.57;欄位還沒建立的環境沒有) */
  reported?: boolean;
  /** 月薪人員那天的加班:null 照規則(換補休)、true 換補休、false 給加班費 */
  ot_comp?: boolean | null;
};

/** 畫面上一個人一天的編輯狀態;days = null 代表還沒點名 */
export type DayDraft = {
  days: DayValue | null;
  otHours: number;
  sites: AttendanceSite[];
  note: string;
  reported: boolean;
  otComp: boolean | null;
};

export const EMPTY_DRAFT: DayDraft = { days: null, otHours: 0, sites: [], note: "", reported: false, otComp: null };

export const DAY_VALUE_LABEL: Record<string, string> = {
  "1": "全天",
  "0.5": "半天",
  "0": "沒來",
};

/** 備註的快速選項(沿用老闆娘 Excel 上的寫法) */
export const NOTE_PRESETS = ["特休", "病假", "事假", "颱風", "補休", "公假"] as const;

/**
 * 「沒來」才有的兩個原因。**算薪水會比對這兩個字,不能改**:
 *   沒排班 → 國定假日不給假日工資;曠職 → 那一季沒有績效獎金
 */
export const NOTE_UNSCHEDULED = "沒排班";
export const NOTE_AWOL = "曠職";
export const ABSENT_NOTE_PRESETS = [NOTE_UNSCHEDULED, ...NOTE_PRESETS, NOTE_AWOL] as const;

export type RosterGroup = "site" | "office";

export const ROSTER_GROUP_LABEL: Record<RosterGroup, string> = {
  site: "工地人員",
  office: "辦公室人員",
};

/** 工地主任、現場人員 = 工地;其餘 = 辦公室 */
export function rosterGroupOf(role: string): RosterGroup {
  return role === "site_supervisor" || role === "field_assistant" ? "site" : "office";
}

/**
 * 薪資相關的頁面照薪制分組(2026-12-21 Evelyn):算法跟著薪制走,工地也可能有人領月薪。
 * 看不到薪制的人(沒有薪資權限的助理)在出勤登記仍照職務分。
 */
export type PayGroup = "daily" | "monthly" | "unset";

export const PAY_GROUPS: readonly PayGroup[] = ["daily", "monthly", "unset"];

export const PAY_GROUP_LABEL: Record<PayGroup, string> = {
  daily: "日薪人員",
  monthly: "月薪人員",
  unset: "還沒設薪制",
};

export function payGroupOf(type: "daily" | "monthly" | null | undefined): PayGroup {
  return type ?? "unset";
}

export type RosterRules = { included: string[]; excluded: string[] };

/**
 * 這位員工要不要出現在點名表。
 * 明確列入 / 排除優先;沒指定的:核定人、審閱人不列,其餘都列。
 */
export function isOnRoster(
  person: { id: string; role: string },
  rules: RosterRules,
): boolean {
  if (rules.included.includes(person.id)) return true;
  if (rules.excluded.includes(person.id)) return false;
  return person.role !== "owner" && person.role !== "reviewer";
}

/**
 * 這位員工要不要出現在「某個月」的薪資 / 出勤名單。
 * 離職的:那個月有出勤或當月加減項才列 — 月中離職的人,最後一個月的薪水還是要算。
 * (沒有資料的離職員工不列,不然名單會越來越長。)
 */
export function isOnMonthRoster(
  person: { id: string; role: string; isActive: boolean },
  rules: RosterRules,
  hasMonthData: boolean,
): boolean {
  return isOnRoster(person, rules) && (person.isActive || hasMonthData);
}

export function toDraft(row: AttendanceDay | undefined | null): DayDraft {
  if (!row) return { ...EMPTY_DRAFT, sites: [] };
  return {
    days: row.days,
    otHours: row.ot_hours,
    sites: row.sites,
    note: row.note ?? "",
    reported: row.reported === true,
    otComp: row.ot_comp ?? null,
  };
}

/**
 * 對不起來的欄位收乾淨:沒來就沒有案場、回報合格;沒加班就沒有補休或加班費。
 * 「沒來」可以有加班 = 那天沒有正常出工,只來加班(案場留著,成本才歸得到)。
 */
export function normalizeDraft(d: DayDraft): DayDraft {
  if (d.days === null) return { ...d, otHours: 0, sites: [], reported: false, otComp: null };
  const otComp = d.otHours > 0 ? d.otComp : null;
  if (d.days === 0) return { ...d, sites: d.otHours > 0 ? d.sites : [], reported: false, otComp };
  return { ...d, otComp };
}

export function sameDraft(a: DayDraft, b: DayDraft): boolean {
  return (
    a.days === b.days &&
    a.otHours === b.otHours &&
    a.note.trim() === b.note.trim() &&
    a.reported === b.reported &&
    a.otComp === b.otComp &&
    a.sites.length === b.sites.length &&
    a.sites.every((s, i) => s.label === b.sites[i].label && (s.case_id ?? "") === (b.sites[i].case_id ?? ""))
  );
}

/** DB 讀出來的 sites(jsonb)→ 乾淨的陣列;壞資料丟掉不炸 */
export function parseSites(raw: unknown): AttendanceSite[] {
  if (!Array.isArray(raw)) return [];
  const out: AttendanceSite[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const label = typeof (item as { label?: unknown }).label === "string" ? (item as { label: string }).label.trim() : "";
    if (!label) continue;
    const caseId = (item as { case_id?: unknown }).case_id;
    out.push(typeof caseId === "string" && caseId ? { case_id: caseId, label } : { label });
  }
  return out;
}

export function isDayValue(v: unknown): v is DayValue {
  return v === 0 || v === 0.5 || v === 1;
}

/** 加班小時:0.5 為單位、0–24 */
export function normalizeOtHours(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(24, Math.round(v * 2) / 2);
}

export type MonthTotals = {
  /** 出勤天數(半天算 0.5)— 老闆娘表上的「工資天數」 */
  days: number;
  otHours: number;
  /** 已點名的天數(含記沒來的) */
  recorded: number;
  /** 記了沒來的天數 */
  absent: number;
};

export function monthTotals(rows: readonly Pick<AttendanceDay, "days" | "ot_hours">[]): MonthTotals {
  let days = 0;
  let otHours = 0;
  let absent = 0;
  for (const r of rows) {
    days += r.days;
    otHours += r.ot_hours;
    if (r.days === 0) absent += 1;
  }
  return { days, otHours, recorded: rows.length, absent };
}

/** user_id → work_date → row */
export function indexAttendance(rows: readonly AttendanceDay[]): Map<string, Map<string, AttendanceDay>> {
  const m = new Map<string, Map<string, AttendanceDay>>();
  for (const r of rows) {
    let byDate = m.get(r.user_id);
    if (!byDate) m.set(r.user_id, (byDate = new Map()));
    byDate.set(r.work_date, r);
  }
  return m;
}

/** 17.5 → "17.5";17 → "17" */
export function formatDays(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/* ------------------------------------------------------------------ */
/* 跟施工日誌 / 現場回報 / 打卡的整合:先帶好,會計按儲存才算數               */
/* ------------------------------------------------------------------ */

/**
 * 系統裡已經有的「這個人這天在哪個工地」的線索:
 *   log    送出施工日誌的人(主任或代理人)→ 那天在那個案件
 *   report 送出現場回報的人 → 那天在那個案件
 *   clock  GPS 上班打卡 → 那天在那個案件
 *   crew   施工日誌「今日上工」名單上的人(2026-12)→ 那天在那個案件
 * 點名頁照這些線索先帶好(prefillDraft),標「帶入，還沒存」;會計看過按儲存才寫進資料庫 —
 * 出勤是算薪水的依據,不替她決定。打在固定地點(辦公室、倉庫)的沒有 case_id。
 */
export type EvidenceKind = "log" | "report" | "clock" | "crew";

export const EVIDENCE_LABEL: Record<EvidenceKind, string> = {
  log: "日誌",
  report: "現場回報",
  clock: "打卡",
  crew: "上工名單",
};

export type Evidence = {
  case_id?: string;
  label: string;
  kinds: EvidenceKind[];
  /** 這個工地的上工名單標了半天(主任說的算;打卡、回報只代表有到) */
  half?: boolean;
};

export type EvidenceSource = {
  user_id: string | null;
  case_id: string | null;
  /** 不是案件的固定地點 */
  place?: string | null;
  date: string;
  kind: EvidenceKind;
  /** 只有 crew 會帶:名單上標了半天 */
  half?: boolean;
};

/**
 * 照線索帶入時算幾天:每個工地全天 1、上工名單標半天的 0.5,加起來最多 1
 * (上午 A 工地半天、下午 B 工地半天 = 1 天)。
 */
export function evidenceDays(evidence: readonly Evidence[]): 0.5 | 1 {
  const sum = evidence.reduce((n, e) => n + (e.half ? 0.5 : 1), 0);
  return sum >= 1 ? 1 : 0.5;
}

/** 「人|日期」→ 那天有線索的工地(同一個案件的多種線索合併) */
export function buildEvidence(
  sources: readonly EvidenceSource[],
  caseLabel: (caseId: string) => string | undefined,
): Record<string, Evidence[]> {
  const out: Record<string, Evidence[]> = {};
  for (const s of sources) {
    if (!s.user_id) continue;
    const label = s.case_id ? caseLabel(s.case_id) : s.place;
    if (!label) continue;
    const k = `${s.user_id}|${s.date}`;
    const list = (out[k] ??= []);
    const hit = list.find((e) => (s.case_id ? e.case_id === s.case_id : !e.case_id && e.label === label));
    // 同一個工地有兩份名單、一份全天一份半天 → 算全天
    const half = s.kind === "crew" ? s.half === true : undefined;
    if (hit) {
      if (half !== undefined) {
        const next = hit.kinds.includes("crew") ? hit.half === true && half : half;
        if (next) hit.half = true;
        else delete hit.half;
      }
      if (!hit.kinds.includes(s.kind)) hit.kinds.push(s.kind);
    } else {
      list.push({ ...(s.case_id ? { case_id: s.case_id } : {}), label, kinds: [s.kind], ...(half ? { half } : {}) });
    }
  }
  return out;
}

/** 某天某案件的施工日誌(給「日誌出工人數 vs 點名人數」對照用) */
export type LogCheck = {
  log_id: string;
  case_id: string;
  label: string;
  supervisor: string | null;
  /** 日誌上填的本日出工人數;沒填 = null */
  headcount: number | null;
  noWork: boolean;
};

/** 這一天點名在某個案件的人數(半天也算 1 個人 — 日誌的出工是人頭數) */
export function rollHeadcountAt(caseId: string, drafts: readonly DayDraft[]): number {
  return drafts.filter((d) => (d.days ?? 0) > 0 && d.sites.some((s) => s.case_id === caseId)).length;
}

/* ------------------------------------------------------------------ */
/* 打卡時間 → 點名頁的預填(2026-12):上班卡 = 有來,下班卡 = 算加班         */
/* ------------------------------------------------------------------ */

export type ClockEventLite = { user_id: string | null; event_type: string; created_at: string };

/** 某人某天的打卡:第一張上班卡、最後一張下班卡(台北時間 HH:MM),以及換算出來的天數與加班小時 */
export type ClockDay = {
  in?: string;
  out?: string;
  /** 上下班卡都有才算;只有一張 = null(畫面標黃,讓會計自己判斷) */
  otHours: number | null;
  /** 換算出來是全天、半天還是沒有正常出工;只有一張卡 = null */
  days: DayValue | null;
  /** 上班時間內做了幾小時(扣掉中午);只有一張卡 = null */
  hours: number | null;
  /** 時數不上不下(不到半天,或超過半天但不到全天)→ 先往上算,請人確認 */
  unsure: boolean;
  /** 辦公室:下班一小時後才打卡、又沒有加班單的那幾小時。不會自己算加班,標出來讓會計問 */
  noForm?: number;
};

/** 那天核准的加班單:時段(從 0 點起算的分鐘) */
export type OtForm = {
  windows: readonly (readonly [number, number])[];
  /** 月薪人員在休息日、國定假日來加班:單子上的時段整段都是加班,不另外算出勤 */
  off?: boolean;
};

/**
 * 打卡怎麼換算(業主 2026-12 定的):
 *   現場 08:00–17:00、辦公室 08:30–17:30,中午 12:00–13:00 不算。
 *   上班時間內做滿 7.5 小時 = 全天;3.5–4.5 小時 = 半天;其他時數先往上算,請人確認。
 *   早到、下班後一小時內才打卡都不算加班;超過一小時才下班的,從下班時間起算,每滿半小時算一次。
 *   辦公室的加班要另外申請,不從打卡帶。
 *   有核准的加班單(2027-01):單子上的時段裡實際有打卡的都算,早上提早來、下班一小時內的也算。
 */
const LUNCH = [12 * 60, 13 * 60] as const;
export const CLOCK_DAY: Record<RosterGroup, { start: number; end: number; autoOt: boolean }> = {
  site: { start: 8 * 60, end: 17 * 60, autoOt: true },
  office: { start: 8 * 60 + 30, end: 17 * 60 + 30, autoOt: false },
};
const OT_BUFFER_MIN = 60;

const overlap = (a: number, b: number, from: number, to: number) => Math.max(0, Math.min(b, to) - Math.max(a, from));

/** 一天的工作段(分鐘,從 0 點起算)→ 幾天、加班幾小時 */
export function convertClockDay(
  spans: readonly (readonly [number, number])[],
  group: RosterGroup,
  form?: OtForm,
): Pick<ClockDay, "days" | "otHours" | "hours" | "unsure" | "noForm"> {
  const { start, end, autoOt } = CLOCK_DAY[group];
  const last = spans.reduce((n, [, to]) => Math.max(n, to), 0);
  const stayed = last > end + OT_BUFFER_MIN;
  const countOt = autoOt && stayed;
  const windows = form?.windows ?? [];
  const inWindows = (a: number, b: number, from: number, to: number) =>
    windows.reduce((t, [x, y]) => t + overlap(a, b, Math.max(x, from), Math.min(y, to)), 0);
  let normal = 0;
  let late = 0;
  let stay = 0;
  let done = 0; // 重疊的時間只算一次
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const a = Math.max(from, done);
    done = Math.max(done, to);
    if (to <= a) continue;
    if (form?.off) {
      late += inWindows(a, to, 0, LUNCH[0]) + inWindows(a, to, LUNCH[1], Number.POSITIVE_INFINITY);
      continue;
    }
    normal += overlap(a, to, start, end) - overlap(a, to, LUNCH[0], LUNCH[1]);
    const after = overlap(a, to, end, Number.POSITIVE_INFINITY);
    late += inWindows(a, to, 0, start) + (countOt ? after : inWindows(a, to, end, Number.POSITIVE_INFINITY));
    stay += after;
  }
  const hours = Math.round((normal / 60) * 100) / 100;
  const otHours = Math.floor(late / 30) / 2;
  const noForm = !autoOt && stayed && windows.length === 0 ? Math.floor(stay / 30) / 2 : 0;
  return {
    ...(noForm > 0 ? { noForm } : {}),
    hours,
    days: hours > 4.5 ? 1 : hours > 0 ? 0.5 : 0,
    otHours,
    unsure: hours < 3.5 ? hours > 0 || otHours === 0 : hours > 4.5 && hours < 7.5,
  };
}

const tpeParts = (iso: string) => {
  const d = new Date(iso);
  return {
    date: d.toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" }),
    hm: d.toLocaleTimeString("en-GB", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false }),
    ms: d.getTime(),
  };
};

/**
 * 「人|日期」→ 那天的打卡摘要。只是預填:會計看過、按儲存才算。
 * 換工地只打一張上班卡,所以一段 = 上班卡到下一張卡;最後沒有下班卡的那天不換算。
 * 跨午夜的晚班不在裕民的情境裡,下班卡算在它自己那天。
 */
export function summarizeClocks(
  events: readonly ClockEventLite[],
  groupOf: (userId: string) => RosterGroup,
  /** 「人|日期」→ 那天核准的加班單 */
  forms: Readonly<Record<string, OtForm>> = {},
): Record<string, ClockDay> {
  const out: Record<string, ClockDay> = {};
  for (const [k, d] of pairClocks(events)) {
    out[k] = {
      in: d.in,
      out: d.out,
      ...(d.complete
        ? convertClockDay(d.spans, groupOf(k.slice(0, k.indexOf("|"))), forms[k])
        : { otHours: null, days: null, hours: null, unsure: false }),
    };
  }
  return out;
}

export type PairedDay = {
  in?: string;
  out?: string;
  /** 一段 = 上班卡到下一張卡(從 0 點起算的分鐘) */
  spans: [number, number][];
  /** 上下班都有打 */
  complete: boolean;
};

/** 「人|日期」→ 那天的打卡配成一段一段 */
export function pairClocks(events: readonly ClockEventLite[]): Map<string, PairedDay> {
  const byDay = new Map<string, { hm: string; ms: number; type: string }[]>();
  for (const e of events) {
    if (!e.user_id || (e.event_type !== "clock_in" && e.event_type !== "clock_out")) continue;
    const p = tpeParts(e.created_at);
    const k = `${e.user_id}|${p.date}`;
    (byDay.get(k) ?? byDay.set(k, []).get(k)!).push({ hm: p.hm, ms: p.ms, type: e.event_type });
  }
  const minutesOf = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
  const out = new Map<string, PairedDay>();
  for (const [k, list] of byDay) {
    list.sort((a, b) => a.ms - b.ms);
    const firstIn = list.find((e) => e.type === "clock_in");
    const lastOut = list.filter((e) => e.type === "clock_out").at(-1);
    const spans: [number, number][] = [];
    let from: number | null = null;
    for (const e of list) {
      if (from !== null) spans.push([from, minutesOf(e.hm)]);
      from = e.type === "clock_in" ? minutesOf(e.hm) : null;
    }
    // 最後一張是上班卡 = 還沒下班,或忘了打
    const complete = firstIn !== undefined && lastOut !== undefined && lastOut.ms > firstIn.ms && from === null;
    out.set(k, { in: firstIn?.hm, out: lastOut?.hm, spans, complete });
  }
  return out;
}

/** 照線索算幾天。「沒來」只有一種情況會帶:上班時間沒有出工、只有加班 */
export function suggestDays(evidence: readonly Evidence[], clock: ClockDay | undefined): DayValue {
  const listed = evidence.length > 0 ? evidenceDays(evidence) : 1;
  if (listed === 0.5 || !clock || clock.days === null) return listed;
  return clock.days === 0 && !clock.otHours ? listed : clock.days;
}

/**
 * 還沒點名的人,照線索先帶好的樣子;沒有線索 = null(留給會計自己點)。
 * 主任的上工名單標半天就半天;不然上下班卡都有的照打卡時數換算,只有一張卡不猜(先算全天)。
 * 打了上班卡但沒選地點(在路上)的人也算有來,案場留空。
 */
export function prefillDraft(
  evidence: readonly Evidence[] | undefined,
  clock: ClockDay | undefined,
  /** 那天去過的工地都回報了(reportStatuses) */
  reported = false,
): DayDraft | null {
  const ev = evidence ?? [];
  if (ev.length === 0 && !clock?.in) return null;
  return normalizeDraft({
    days: suggestDays(ev, clock),
    otHours: clock?.otHours ?? 0,
    sites: ev.slice(0, MAX_SITES).map((e) => ({ ...(e.case_id ? { case_id: e.case_id } : {}), label: e.label })),
    note: "",
    reported,
    otComp: null,
  });
}

/* ------------------------------------------------------------------ */
/* 曠職提醒                                                             */
/* ------------------------------------------------------------------ */

/** 連續曠職滿幾個工作日、一個月滿幾天要提醒(勞基法 12 條的門檻)。只提醒,帳號要不要停用由人決定 */
export const AWOL_ALERT = { streak: 3, month: 6 } as const;

/** 出勤登記寫這些 = 那天本來就不用上班 */
const OFF_NOTE = /沒排班|排休|休息日|例假|國定假日|放假|颱風/;

export type AwolAlert = { user_id: string; dates: string[]; reason: "streak" | "month" };

/**
 * 看出勤登記的「曠職」。rows 可以含上個月底的幾天(連續的判斷要跨月);month = 要提醒的月份 YYYY-MM。
 * 連續 = 中間沒有上班也沒有請假。沒登記、休假日、沒排班的日子不算中斷。
 */
export function awolAlerts(
  rows: readonly { user_id: string; work_date: string; days: number; note: string | null }[],
  month: string,
): AwolAlert[] {
  const byUser = new Map<string, typeof rows[number][]>();
  for (const r of rows) (byUser.get(r.user_id) ?? byUser.set(r.user_id, []).get(r.user_id)!).push(r);
  const out: AwolAlert[] = [];
  for (const [user_id, list] of byUser) {
    list.sort((a, b) => a.work_date.localeCompare(b.work_date));
    let run: string[] = [];
    let longest: string[] = [];
    const inMonth: string[] = [];
    for (const r of list) {
      const awol = r.days === 0 && (r.note ?? "").includes(NOTE_AWOL);
      if (!awol && r.days === 0 && OFF_NOTE.test(r.note ?? "")) continue;
      run = awol ? [...run, r.work_date] : [];
      if (awol && r.work_date.startsWith(month)) {
        inMonth.push(r.work_date);
        if (run.length > longest.length) longest = run;
      }
    }
    if (longest.length >= AWOL_ALERT.streak) out.push({ user_id, dates: longest, reason: "streak" });
    else if (inMonth.length >= AWOL_ALERT.month) out.push({ user_id, dates: inMonth, reason: "month" });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 回報合格(2027-01 起,日薪人員):先照打卡、上工名單、回報、日誌帶好               */
/* ------------------------------------------------------------------ */

/** ok = 去過的工地都回報了;missing = 去過、還沒回報的工地 */
export type ReportStatus = { ok: boolean; missing: string[] };

export type ReportInput = {
  /** place_name = 打在固定地點(辦公室、倉庫);跟 case_id 都沒有 = 沒選地點 */
  punches: readonly {
    user_id: string | null;
    case_id: string | null;
    place_name?: string | null;
    event_type: string;
    created_at: string;
  }[];
  /** 本人送出的現場回報;沒有說明(note)、只有照片的,或主管判不合格(passed = false)的不算回報,但代表他去過 */
  reports: readonly { author_id: string | null; case_id: string | null; note: string | null; created_at: string; passed?: boolean | null }[];
  /** 施工日誌;supervisor_id = 寫的人(主任或代理人),crew = 上工名單 */
  logs: readonly { id: string; case_id: string | null; supervisor_id: string | null; log_date: string; status: string; crew: readonly string[] }[];
};

/**
 * 「人|日期」→ 那天的回報合不合格(規則在 lib/attendance/site-report.ts,跟打卡頁同一份)。
 *
 * 去過的工地 = 打卡打在那裡、在那個工地的上工名單上、或本人在那裡送過回報 / 寫了日誌。
 * **每一個**都有本人的回報(要有說明)或日誌才算合格。固定地點(辦公室、倉庫)不用回報,不列入;
 * 整天都在固定地點 = 沒有工地要回報,算合格(2026-12-31 Evelyn)。
 * 有一張上班卡沒選地點、又沒去過任何工地 = 不知道人在哪,不先勾,留給會計看。
 */
export function reportStatuses(input: ReportInput, caseLabel: (caseId: string) => string | undefined): Record<string, ReportStatus> {
  type Person = {
    punches: PunchEvent[];
    reports: ReportRow[];
    photoOnly: ReportRow[];
    logs: LogRow[];
    crew: { day: string; case_id: string }[];
  };
  const people = new Map<string, Person>();
  const of = (id: string) => {
    let p = people.get(id);
    if (!p) people.set(id, (p = { punches: [], reports: [], photoOnly: [], logs: [], crew: [] }));
    return p;
  };
  input.punches.forEach((e, i) => {
    if (!e.user_id || (e.event_type !== "clock_in" && e.event_type !== "clock_out")) return;
    of(e.user_id).punches.push({
      id: String(i),
      client_id: null,
      case_id: e.case_id,
      place_id: null,
      event_type: e.event_type,
      at: e.created_at,
      label: "",
    });
  });
  for (const r of input.reports) {
    if (!r.author_id || !r.case_id) continue;
    of(r.author_id)[r.note?.trim() && r.passed !== false ? "reports" : "photoOnly"].push({ case_id: r.case_id, at: r.created_at });
  }
  for (const l of input.logs) {
    if (!l.case_id) continue;
    if (l.supervisor_id) of(l.supervisor_id).logs.push({ id: l.id, case_id: l.case_id, log_date: l.log_date, status: l.status });
    for (const id of l.crew) of(id).crew.push({ day: l.log_date, case_id: l.case_id });
  }

  const out: Record<string, ReportStatus> = {};
  // 「人|日期」→ 那天的上班卡是不是每一張都打在固定地點
  const fixedOnly = new Map<string, boolean>();
  for (const e of input.punches) {
    if (!e.user_id || e.event_type !== "clock_in") continue;
    const k = `${e.user_id}|${taipeiDay(e.created_at)}`;
    fixedOnly.set(k, (fixedOnly.get(k) ?? true) && !e.case_id && !!e.place_name);
  }
  for (const [id, p] of people) {
    const sources = { reports: p.reports, logs: p.logs };
    // 「日期|案件」→ 有沒有回報
    const visits = new Map<string, boolean>();
    for (const s of siteDays(p.punches, sources)) visits.set(`${s.day}|${s.case_id}`, s.reported !== null);
    const visit = (day: string, caseId: string) => {
      const k = `${day}|${caseId}`;
      if (!visits.has(k)) visits.set(k, reportedBy(sources, caseId, day) !== null);
    };
    p.crew.forEach((c) => visit(c.day, c.case_id));
    p.logs.forEach((l) => visit(l.log_date, l.case_id));
    for (const r of [...p.reports, ...p.photoOnly]) {
      const day = taipeiDay(r.at);
      // 夜班過了午夜才送的回報算前一天的,不要變成第二天也有去
      if (!isOvernightReport(p.punches, r)) visit(day, r.case_id);
    }
    for (const [k, ok] of visits) {
      const [day, caseId] = k.split("|");
      const status = (out[`${id}|${day}`] ??= { ok: true, missing: [] });
      if (ok) continue;
      status.ok = false;
      status.missing.push(caseLabel(caseId) ?? "已刪除的案件");
    }
  }
  // 上面已經有結果的 = 那天有工地(上工名單、回報、日誌),照工地的規則
  for (const [k, fixed] of fixedOnly) if (fixed) out[k] ??= { ok: true, missing: [] };
  return out;
}

/** 前一天打了上班卡、過了午夜還沒下班時送的(或下班那一刻送的)回報;那一班去過的工地都算 */
function isOvernightReport(punches: readonly PunchEvent[], r: ReportRow): boolean {
  const at = Date.parse(r.at);
  const last = punches
    .filter((e) => e.event_type === "clock_in" && Date.parse(e.at) <= at)
    .reduce<PunchEvent | null>((a, e) => (!a || Date.parse(e.at) > Date.parse(a.at) ? e : a), null);
  if (!last || at - Date.parse(last.at) > OVERNIGHT_HOURS * 3_600_000) return false;
  const day = taipeiDay(last.at);
  return (
    day !== taipeiDay(r.at) &&
    punches.some((e) => e.event_type === "clock_in" && e.case_id === r.case_id && taipeiDay(e.at) === day)
  );
}

/** 一個人一天最多記幾個地方(跟存檔時的檢查一致) */
export const MAX_SITES = 8;

export type CrewList = {
  date: string;
  case_id: string;
  label: string;
  /** 寫這份日誌的人(主任或代理人):自己不在名單上是正常的 */
  author: string | null;
  crew: readonly string[];
};

/**
 * 打卡跟主任的上工名單對不起來的人:「人|日期」→ 說明。
 *
 * 只比「那天有人打卡、那個工地也有上工名單」的情況 — 還沒開始打卡的日子、主任沒填名單的工地沒得比,
 * 全部標出來等於沒標。沒有登入帳號的人不能打卡,不標。
 */
export function findMismatches(input: {
  crews: readonly CrewList[];
  punches: readonly { user_id: string | null; case_id: string | null; date: string }[];
  /** 有登入帳號(能打卡)的人 */
  accounts: ReadonlySet<string>;
  /** 「人|日期」:核准的假涵蓋一整天 */
  fullDayLeaves?: ReadonlySet<string>;
}): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const add = (user: string, date: string, text: string) => {
    const list = (out[`${user}|${date}`] ??= []);
    if (!list.includes(text)) list.push(text);
  };

  const punchDates = new Set<string>();
  const punched = new Map<string, Set<string>>(); // 人|日期 → 打過卡的案件
  for (const p of input.punches) {
    if (!p.user_id) continue;
    punchDates.add(p.date);
    const k = `${p.user_id}|${p.date}`;
    const set = punched.get(k) ?? new Set<string>();
    if (p.case_id) set.add(p.case_id);
    punched.set(k, set);
  }

  for (const k of input.fullDayLeaves ?? []) {
    const [id, date] = k.split("|");
    if (punched.has(k)) add(id, date, "請整天假，但是有打卡");
  }

  // 同一天同一個工地可能有兩份日誌 → 名單合起來看
  const lists = new Map<string, { label: string; crew: Set<string>; authors: Set<string> }>();
  for (const c of input.crews) {
    if (!punchDates.has(c.date)) continue;
    const k = `${c.date}|${c.case_id}`;
    const hit = lists.get(k) ?? { label: c.label, crew: new Set<string>(), authors: new Set<string>() };
    c.crew.forEach((id) => hit.crew.add(id));
    if (c.author) hit.authors.add(c.author);
    lists.set(k, hit);
  }

  for (const [k, list] of lists) {
    if (list.crew.size === 0) continue;
    const [date, caseId] = k.split("|");
    for (const id of list.crew) {
      if (!input.accounts.has(id) || punched.get(`${id}|${date}`)?.has(caseId)) continue;
      add(id, date, `在「${list.label}」的上工名單，沒有在那裡打卡`);
    }
    for (const [who, cases] of punched) {
      const [id, d] = who.split("|");
      if (d !== date || !cases.has(caseId) || list.crew.has(id) || list.authors.has(id)) continue;
      add(id, date, `在「${list.label}」打卡，不在上工名單`);
    }
  }
  return out;
}

/** 點名列「案場」選單的一個選項;tag = 為什麼排在前面(日誌、打卡、上次) */
export type SiteOption = AttendanceSite & { tag?: string };

/**
 * 某個人那天的案場選單。
 * likely = 最可能的,排最上面:日誌 / 回報 / 打卡有線索的 → 他上次去的 → 今天有寫日誌的案場。
 * others = 其餘的:進行中的案件,再來是這個月填過、不是案件的地方。兩邊不重複。
 */
export function buildSiteOptions(input: {
  evidence: readonly Evidence[];
  last: readonly AttendanceSite[];
  todayLogs: readonly AttendanceSite[];
  cases: readonly AttendanceSite[];
  /** 這個月點名填過的工地 */
  used: readonly AttendanceSite[];
}): { likely: SiteOption[]; others: SiteOption[] } {
  const seen = new Set<string>();
  const take = (list: readonly SiteOption[]) =>
    list.filter((s) => {
      if (seen.has(s.label)) return false;
      seen.add(s.label);
      return true;
    });
  const likely = take([
    ...input.evidence.map((e) => ({
      case_id: e.case_id,
      label: e.label,
      tag: [...new Set(e.kinds)].map((k) => EVIDENCE_LABEL[k]).join("・"),
    })),
    ...input.last.map((s) => ({ ...s, tag: "上次" })),
    ...input.todayLogs.map((s) => ({ ...s, tag: "今天有日誌" })),
  ]);
  return { likely, others: take([...input.cases, ...input.used]) };
}
