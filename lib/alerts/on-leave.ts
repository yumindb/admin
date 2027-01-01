import { createServiceClient } from "@/lib/supabase/server";

/**
 * 這段時間有核准假單的人。用 service role:看得到今日打卡的主任讀不到別人的假單,
 * 也不能知道別人請什麼假 → 只回「有請假」,假別不傳出去。
 */
export async function loadOnLeave(startIso: string, endIso: string): Promise<Set<string>> {
  const { data, error } = await createServiceClient()
    .from("leave_requests")
    .select("applicant_id")
    .eq("status", "approved")
    .lt("start_at", endIso)
    .gt("end_at", startIso);
  if (error) console.error("[on-leave] 讀假單失敗:", error.message);
  return new Set((data ?? []).map((r) => r.applicant_id as string));
}

/** 今天沒打卡、也沒請假的人 */
export function missingToday<T extends { id: string }>(
  people: readonly T[],
  clockedIn: ReadonlySet<string>,
  onLeave: { has(id: string): boolean },
): T[] {
  return people.filter((p) => !clockedIn.has(p.id) && !onLeave.has(p.id));
}
