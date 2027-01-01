import { createServiceClient } from "@/lib/supabase/server";
import { MAX_SITES } from "@/lib/payroll/attendance-days";
import { isMissingDayCheck, loadCheckPeople, loadFactsFor } from "./data";
import { overtimePatch, reportedPatch } from "./rules";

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

/**
 * 加班單核准之後,主管已經確認過的那幾天照單子重算加班,並留一筆更正紀錄。
 * 還沒確認的不用動(確認時就會算);會計自己登記的不碰,月結前會提醒。永不 throw(放在 after 裡跑)。
 */
export async function refreshOvertime(userId: string, days: readonly string[], actorId: string): Promise<void> {
  const db = createServiceClient();
  for (const day of new Set(days)) {
    try {
      const [[person], facts] = await Promise.all([loadCheckPeople([userId]), loadFactsFor([userId], day)]);
      const row = facts.savedDays.get(`${userId}|${day}`);
      if (!person || row?.source !== "punch") continue;
      const f = facts.factsOf(person, day);
      const patch = overtimePatch(row, f);
      if (!patch) continue;
      const sites = row.sites.length > 0 ? row.sites : f.evidence.map((e) => ({ ...(e.case_id ? { case_id: e.case_id } : {}), label: e.label }));
      const { error } = await db.rpc("save_attendance", {
        p_rows: [{ user_id: userId, date: day, days: row.days, ot_hours: patch.ot_hours, sites: sites.slice(0, MAX_SITES), note: patch.note }],
        p_actor: actorId,
        p_source: "punch",
        p_reason: "加班單核准，照單子重算加班",
        p_strict: true,
      });
      // 那個月已經鎖定:留一筆「還沒改」,出勤登記與月結都看得到
      if (error?.code === "YM001") {
        const todo = await db.from("attendance_fixes").insert({ user_id: userId, work_date: day, kind: "todo", reason: "加班單核准時那個月已經鎖定", created_by: actorId });
        if (todo.error && todo.error.code !== "23505") throw todo.error;
      } else if (error) throw error;
    } catch (e) {
      const err = e as { message?: string; code?: string };
      if (!isMissingDayCheck({ message: err.message ?? "", code: err.code })) console.error("[day-check] 加班單核准後重算失敗:", err.message);
    }
  }
}
