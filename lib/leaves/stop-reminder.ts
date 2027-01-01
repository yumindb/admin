import { todayLocalDate } from "@/lib/daily-log";
import { addDays } from "@/lib/payroll/schedule";
import { createServiceClient } from "@/lib/supabase/server";
import { isMissingLeaves } from "./data";

/** 復職前幾天各提醒一次 */
const REMIND_DAYS = [7, 1] as const;

/**
 * 今天要不要提醒:離復職還有幾天,跟上次提醒是哪天(沒有 = null)。
 * 進到 7 天內提醒一次、剩 1 天再一次;哪天排程沒跑,隔天補。
 */
export function returnDue(backOn: string, today: string, lastSentOn: string | null): boolean {
  if (today >= backOn) return false;
  return REMIND_DAYS.some((n) => {
    const from = addDays(backOn, -n);
    return today >= from && (lastSentOn === null || lastSentOn < from);
  });
}

/** 留職停薪快結束的,提醒本人與會計。每晚的排程跑;失敗只記錄 */
export async function remindStopReturns(today = todayLocalDate()): Promise<number> {
  try {
    const db = createServiceClient();
    const { data, error } = await db
      .from("leave_requests")
      .select("id, applicant_id, date_to")
      .eq("leave_type", "unpaid")
      .eq("status", "approved")
      .gte("date_to", today)
      .lte("date_to", addDays(today, REMIND_DAYS[0] - 1))
      .limit(200);
    if (error) {
      if (!isMissingLeaves(error) && error.code !== "22P02") console.error("[leaves] 讀快復職的人失敗:", error.message);
      return 0;
    }
    if (!data?.length) return 0;
    const sent = await db
      .from("app_messages")
      .select("related_id, created_at")
      .eq("event_type", "stop_return")
      .in("related_id", data.map((l) => l.id as string))
      .limit(1000);
    if (sent.error) throw new Error(sent.error.message);
    const last = new Map<string, string>();
    for (const m of sent.data ?? []) {
      const on = new Date(m.created_at as string).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
      const id = m.related_id as string;
      if (on > (last.get(id) ?? "")) last.set(id, on);
    }
    const due = data
      .map((l) => ({ id: l.id as string, employeeId: l.applicant_id as string, backOn: addDays(l.date_to as string, 1) }))
      .filter((l) => returnDue(l.backOn, today, last.get(l.id) ?? null));
    const { messageStopReturn } = await import("@/lib/notifications/events");
    for (const l of due) await messageStopReturn(l);
    return due.length;
  } catch (e) {
    console.error("[leaves] 復職提醒失敗:", (e as Error).message);
    return 0;
  }
}
