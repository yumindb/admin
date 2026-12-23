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

export type AttendanceDay = {
  user_id: string;
  /** YYYY-MM-DD */
  work_date: string;
  days: DayValue;
  ot_hours: number;
  sites: AttendanceSite[];
  note: string | null;
  source: "manual" | "log";
};

/** 畫面上一個人一天的編輯狀態;days = null 代表還沒點名 */
export type DayDraft = {
  days: DayValue | null;
  otHours: number;
  sites: AttendanceSite[];
  note: string;
};

export const EMPTY_DRAFT: DayDraft = { days: null, otHours: 0, sites: [], note: "" };

export const DAY_VALUE_LABEL: Record<string, string> = {
  "1": "全天",
  "0.5": "半天",
  "0": "沒來",
};

/** 備註的快速選項(沿用老闆娘 Excel 上的寫法) */
export const NOTE_PRESETS = ["特休", "病假", "事假", "颱風", "補休", "公假"] as const;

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
  return { days: row.days, otHours: row.ot_hours, sites: row.sites, note: row.note ?? "" };
}

export function sameDraft(a: DayDraft, b: DayDraft): boolean {
  return (
    a.days === b.days &&
    a.otHours === b.otHours &&
    a.note.trim() === b.note.trim() &&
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

/** 某人某天的打卡:第一張上班卡、最後一張下班卡(台北時間 HH:MM),以及建議的加班小時 */
export type ClockDay = {
  in?: string;
  out?: string;
  /** 上下班卡都有才算;只有一張 = null(畫面標黃,讓會計自己判斷) */
  otHours: number | null;
};

export type ClockRules = {
  daily_hours: number;
  /** 一天待超過幾小時才扣休息 */
  auto_break_after_hours: number;
  auto_break_minutes: number;
};

const tpeParts = (iso: string) => {
  const d = new Date(iso);
  return {
    date: d.toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" }),
    hm: d.toLocaleTimeString("en-GB", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false }),
    ms: d.getTime(),
  };
};

/**
 * 建議的加班小時 = (最後下班 − 第一次上班 − 休息) − 每日正常工時,以 0.5 小時無條件捨去。
 * 只是預填:會計看過、按儲存才算。跨午夜的晚班不在裕民的情境裡,下班卡算在它自己那天。
 */
export function suggestOtHours(inMs: number, outMs: number, rules: ClockRules): number {
  if (!(outMs > inMs)) return 0;
  let minutes = (outMs - inMs) / 60_000;
  if (minutes / 60 > rules.auto_break_after_hours) minutes -= rules.auto_break_minutes;
  const ot = minutes / 60 - rules.daily_hours;
  return ot <= 0 ? 0 : normalizeOtHours(Math.floor(ot * 2) / 2);
}

/** 「人|日期」→ 那天的打卡摘要 */
export function summarizeClocks(events: readonly ClockEventLite[], rules: ClockRules): Record<string, ClockDay> {
  const acc: Record<string, { in?: { hm: string; ms: number }; out?: { hm: string; ms: number } }> = {};
  for (const e of events) {
    if (!e.user_id || (e.event_type !== "clock_in" && e.event_type !== "clock_out")) continue;
    const p = tpeParts(e.created_at);
    const slot = (acc[`${e.user_id}|${p.date}`] ??= {});
    if (e.event_type === "clock_in") {
      if (!slot.in || p.ms < slot.in.ms) slot.in = { hm: p.hm, ms: p.ms };
    } else if (!slot.out || p.ms > slot.out.ms) {
      slot.out = { hm: p.hm, ms: p.ms };
    }
  }
  const out: Record<string, ClockDay> = {};
  for (const [k, v] of Object.entries(acc)) {
    out[k] = {
      in: v.in?.hm,
      out: v.out?.hm,
      otHours: v.in && v.out && v.out.ms > v.in.ms ? suggestOtHours(v.in.ms, v.out.ms, rules) : null,
    };
  }
  return out;
}

/**
 * 還沒點名的人,照線索先帶好的樣子;沒有線索 = null(留給會計自己點)。
 * 上工名單標半天就半天;上下班卡都有才算加班,只有一張卡不猜。
 * 打了上班卡但沒選地點(在路上)的人也算有來,案場留空。
 */
export function prefillDraft(evidence: readonly Evidence[] | undefined, clock: ClockDay | undefined): DayDraft | null {
  const ev = evidence ?? [];
  if (ev.length === 0 && !clock?.in) return null;
  return {
    days: ev.length > 0 ? evidenceDays(ev) : 1,
    otHours: clock?.otHours ?? 0,
    sites: ev.slice(0, MAX_SITES).map((e) => ({ ...(e.case_id ? { case_id: e.case_id } : {}), label: e.label })),
    note: "",
  };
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
