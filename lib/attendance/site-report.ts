import { OVERNIGHT_HOURS, taipeiDay, type PunchEvent } from "./punch";

/**
 * 「這個人、這一天、這個工地,有沒有回報」的規則(純函式)— 打卡頁用它決定要不要先問回報;
 * 之後算回報獎金也用這一份,不要另外寫一套。
 *
 *   - 一天跑幾個工地就要回報幾次,一個一個算
 *   - 本人送過那個工地的現場回報 = 回報了
 *   - 本人那天送出過那個工地的施工日誌 = 也算回報了(存成草稿還沒送出的不算;被退回的算,他寫過了)
 *   - 固定地點(辦公室、倉庫)和「不在任何工地」不用回報
 *
 * 「哪一天」看上班卡那天:夜班跨過午夜,離開時的回報算在上班那天。
 */

/** at = 按下去的時間(field_reports.created_at) */
export type ReportRow = { case_id: string; at: string };
/** log_date = YYYY-MM-DD */
export type LogRow = { id: string; case_id: string; log_date: string; status: string };

export type ReportSources = { reports: readonly ReportRow[]; logs: readonly LogRow[] };

/** log = 施工日誌、report = 現場回報、null = 還沒 */
export type ReportedBy = "log" | "report" | null;

/** 夜班離開時的回報跟下班卡是同一刻按的,兩邊換算成伺服器時間會差一點點 */
const SLACK_MS = 60 * 60_000;

const WRITTEN = ["submitted", "approved", "rejected"];

/** 那天那個工地還沒送出的日誌(有的話接著寫,不要另開一份) */
export function draftLogOf(logs: readonly LogRow[], caseId: string, day: string): LogRow | null {
  return logs.find((l) => l.case_id === caseId && l.log_date === day && l.status === "draft") ?? null;
}

export function reportedBy(
  { reports, logs }: ReportSources,
  caseId: string,
  day: string,
  /** 跨過午夜的那一段;不跨日不用給 */
  overnight?: { from: string; to: string },
): ReportedBy {
  if (logs.some((l) => l.case_id === caseId && l.log_date === day && WRITTEN.includes(l.status))) return "log";
  const hit = reports.some((r) => {
    if (r.case_id !== caseId) return false;
    if (taipeiDay(r.at) === day) return true;
    if (!overnight) return false;
    const t = Date.parse(r.at);
    return t >= Date.parse(overnight.from) && t <= Date.parse(overnight.to) + SLACK_MS;
  });
  return hit ? "report" : null;
}

export type SiteDay = {
  /** YYYY-MM-DD(台北) */
  day: string;
  case_id: string;
  label: string;
  /** 已經離開(下班,或到下一個工地了);false = 人還在那裡 */
  left: boolean;
  reported: ReportedBy;
};

/**
 * 打卡紀錄 → 每一天去過的每個工地各一筆,附上有沒有回報。
 * 同一天去兩次同一個工地算一筆;早的在前。
 */
export function siteDays(events: readonly PunchEvent[], sources: ReportSources): SiteDay[] {
  const sorted = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const out = new Map<string, SiteDay & { from: string; to: string | null }>();
  sorted.forEach((e, i) => {
    if (!e.case_id) return;
    const prev = sorted[i - 1];
    const next = sorted[i + 1];
    const day = taipeiDay(e.at);
    if (e.event_type === "clock_out") {
      const opened =
        prev?.event_type === "clock_in" &&
        prev.case_id === e.case_id &&
        Date.parse(e.at) - Date.parse(prev.at) <= OVERNIGHT_HOURS * 3_600_000;
      if (opened) return; // 跟前面那張上班卡是同一段,已經算過
    }
    const to =
      e.event_type === "clock_out"
        ? e.at
        : next && Date.parse(next.at) - Date.parse(e.at) <= OVERNIGHT_HOURS * 3_600_000
          ? next.at
          : null;
    const key = `${day}|${e.case_id}`;
    const row = out.get(key);
    out.set(key, {
      day,
      case_id: e.case_id,
      label: row?.label ?? e.label,
      left: to !== null || next !== undefined,
      reported: null,
      from: row?.from ?? e.at,
      to,
    });
  });
  // 夜班離開時的回報已經算在前一天,不能再算成第二天的
  const nights = [...out.values()].filter((v) => v.to && taipeiDay(v.to) !== v.day);
  const inNight = (r: ReportRow, v: { case_id: string; from: string; to: string | null }) => {
    const t = Date.parse(r.at);
    return r.case_id === v.case_id && t >= Date.parse(v.from) && t <= Date.parse(v.to!) + SLACK_MS;
  };
  return [...out.values()].map(({ from, to, ...row }) => {
    const overnight = to && taipeiDay(to) !== row.day ? { from, to } : undefined;
    const reports = sources.reports.filter((r) => !nights.some((v) => v.day !== row.day && inNight(r, v)));
    return { ...row, reported: reportedBy({ reports, logs: sources.logs }, row.case_id, row.day, overnight) };
  });
}
