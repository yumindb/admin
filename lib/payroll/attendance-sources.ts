import { crewHalfOf, crewOf } from "@/lib/logs/crew";
import { taipeiDay } from "@/lib/attendance/punch";
import type { EvidenceSource, ReportInput } from "./attendance-days";

/**
 * 日誌、現場回報、打卡這三張表讀出來的列 → 「這個人那天在哪個工地」的線索。
 * 出勤登記與出工核對共用,兩邊看到的工地才會一樣。
 */
export type LogSourceRow = {
  id: string;
  case_id: string | null;
  supervisor_id: string | null;
  log_date: string;
  status: string;
  manpower: unknown;
};
export type ReportSourceRow = { author_id: string | null; case_id: string | null; note: string | null; created_at: string; passed?: boolean | null };
export type PunchSourceRow = {
  user_id: string | null;
  case_id: string | null;
  place_name: string | null;
  event_type: string;
  created_at: string;
};

export function evidenceSources(input: {
  logs: readonly LogSourceRow[];
  reports: readonly ReportSourceRow[];
  punches: readonly PunchSourceRow[];
}): EvidenceSource[] {
  return [
    ...input.logs.map((l) => ({ user_id: l.supervisor_id, case_id: l.case_id, date: l.log_date, kind: "log" as const })),
    ...input.reports.map((r) => ({ user_id: r.author_id, case_id: r.case_id, date: taipeiDay(r.created_at), kind: "report" as const })),
    // 日誌「今日上工」名單上的每個人(寫日誌的人上面已經算了)
    ...input.logs.flatMap((l) =>
      crewOf(l.manpower).map((uid) => ({
        user_id: uid,
        case_id: l.case_id,
        date: l.log_date,
        kind: "crew" as const,
        half: crewHalfOf(l.manpower).includes(uid),
      })),
    ),
    ...input.punches
      .filter((c) => c.event_type === "clock_in")
      .map((c) => ({ user_id: c.user_id, case_id: c.case_id, place: c.place_name, date: taipeiDay(c.created_at), kind: "clock" as const })),
  ];
}

/** 同樣三張表 → 「回報合不合格」要的樣子 */
export function reportInput(input: {
  logs: readonly LogSourceRow[];
  reports: readonly ReportSourceRow[];
  punches: readonly PunchSourceRow[];
}): ReportInput {
  return {
    punches: input.punches,
    reports: input.reports,
    logs: input.logs.map((l) => ({
      id: l.id,
      case_id: l.case_id,
      supervisor_id: l.supervisor_id,
      log_date: l.log_date,
      status: l.status,
      crew: crewOf(l.manpower),
    })),
  };
}
