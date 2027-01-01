import { createServiceClient } from "@/lib/supabase/server";
import { isMissingDayCheck, loadCheckPeople, loadFactsFor } from "./data";
import { reportedPatch } from "./rules";

/**
 * 回報補好、改好、或被主管改判之後,主管確認過的那一天跟著更新「回報合格」。
 * 只動主管確認的(source = punch):會計自己登記的不碰。月份鎖定了就留著不動。永不 throw(放在 after 裡跑)。
 */
export async function refreshReported(userId: string, day: string): Promise<void> {
  try {
    const db = createServiceClient();
    const { data: row, error } = await db
      .from("attendance_days")
      .select("id, days, note, reported")
      .eq("user_id", userId)
      .eq("work_date", day)
      .eq("source", "punch")
      .gt("days", 0)
      .maybeSingle();
    if (error) throw error;
    if (!row) return;
    const [[person], facts] = await Promise.all([loadCheckPeople([userId]), loadFactsFor([userId], day)]);
    if (!person) return;
    const patch = reportedPatch(
      { days: Number(row.days), note: row.note as string | null, reported: row.reported === true },
      facts.factsOf(person, day).reported,
    );
    if (!patch) return;
    const res = await db.from("attendance_days").update(patch).eq("id", row.id as string).eq("source", "punch");
    if (res.error && res.error.code !== "YM001") throw res.error;
  } catch (e) {
    const err = e as { message?: string; code?: string };
    if (!isMissingDayCheck({ message: err.message ?? "", code: err.code })) console.error("[day-check] 更新回報合格失敗:", err.message);
  }
}
