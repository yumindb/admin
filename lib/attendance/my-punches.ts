import type { SupabaseClient } from "@supabase/supabase-js";
import { startOfRecentDaysTaipei } from "@/lib/datetime";
import type { PunchEvent } from "./punch";

/** 打卡頁與首頁要看的天數:今天 + 前兩天(昨天的夜班、前天忘了打下班) */
const RECENT_DAYS = 3;

const COLUMNS =
  "id, client_event_id, case_id, place_id, place_name, event_type, lat, distance_m, within_geofence, source, note, created_at, received_at, cases(code, name)";

type Row = Record<string, unknown> & { cases: unknown };

export function toPunchEvent(r: Row): PunchEvent {
  const c = (Array.isArray(r.cases) ? r.cases[0] : r.cases) as
    | { code: string | null; name: string }
    | null
    | undefined;
  return {
    id: r.id as string,
    client_id: (r.client_event_id as string | null) ?? null,
    case_id: (r.case_id as string | null) ?? null,
    place_id: (r.place_id as string | null) ?? null,
    event_type: r.event_type as "clock_in" | "clock_out",
    at: r.created_at as string,
    label: c ? (c.code ? `${c.code}｜${c.name}` : c.name) : ((r.place_name as string | null) ?? "不在工地"),
    note: (r.note as string | null) ?? null,
    distance_m: (r.distance_m as number | null) ?? null,
    within_geofence: (r.within_geofence as boolean | null) ?? null,
    located: r.lat !== null,
    source: (r.source as string | null) ?? null,
    received_at: (r.received_at as string | null) ?? null,
  };
}

/** 本人在 [from, to) 的打卡(時間都是 ISO),早的在前 */
export async function loadMyPunches(
  supabase: SupabaseClient,
  userId: string,
  from: string,
  to?: string,
): Promise<PunchEvent[]> {
  let q = supabase
    .from("attendance_events")
    .select(COLUMNS)
    .eq("user_id", userId) // 打卡紀錄全員可讀(RLS),這裡一定要自己篩本人
    .gte("created_at", from)
    .order("created_at", { ascending: true })
    .limit(1000);
  if (to) q = q.lt("created_at", to);
  const { data, error } = await q;
  if (error) throw new Error("讀取打卡紀錄失敗：" + error.message);
  return ((data ?? []) as unknown as Row[]).map(toPunchEvent);
}

export function loadRecentPunches(supabase: SupabaseClient, userId: string): Promise<PunchEvent[]> {
  return loadMyPunches(supabase, userId, startOfRecentDaysTaipei(RECENT_DAYS).toISOString());
}

/** 這個 request 的現在(交給瀏覽器當第一次畫的時間,兩邊畫出來才會一樣) */
export function requestNow(): number {
  return Date.now();
}
