import type { SupabaseClient } from "@supabase/supabase-js";

/** 今天(startIso ~ endIso 之間)有核准假單的人 → 假別 */
export async function loadOnLeave(
  supabase: SupabaseClient,
  startIso: string,
  endIso: string,
): Promise<Map<string, string>> {
  const { data, error } = await supabase
    .from("leave_requests")
    .select("applicant_id, leave_type")
    .eq("status", "approved")
    .lt("start_at", endIso)
    .gt("end_at", startIso);
  if (error) console.error("[on-leave] 讀假單失敗:", error.message);
  return new Map((data ?? []).map((r) => [r.applicant_id as string, r.leave_type as string]));
}

/** 今天沒打卡、也沒請假的人 */
export function missingToday<T extends { id: string }>(
  people: readonly T[],
  clockedIn: ReadonlySet<string>,
  onLeave: { has(id: string): boolean },
): T[] {
  return people.filter((p) => !clockedIn.has(p.id) && !onLeave.has(p.id));
}
