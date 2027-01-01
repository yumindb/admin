"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { requirePerm } from "@/lib/perms/server";
import { evaluateGeofence } from "@/lib/geo";
import { loadStops } from "@/lib/leaves/data";
import { links } from "@/lib/links";
import { noteActivity } from "@/lib/monitor/server";
import { accountMismatch } from "@/lib/offline-account";
import { notArrivedYet } from "@/lib/onboarding/data";
import { OUT_OF_RANGE_MESSAGE, outOfRange } from "@/lib/attendance/range";
import { PUNCH_OFF_MESSAGE, loadPunchPlaces, loadPunchSetting } from "@/lib/attendance/settings";
import { loadMyPunches } from "@/lib/attendance/my-punches";
import { DONE_MESSAGE, punchState, resolvePressedAt } from "@/lib/attendance/punch";

const Blank = z.literal("").transform(() => null);

const ClockSchema = z.object({
  event_type: z.enum(["clock_in", "clock_out"]),
  case_id: z.string().uuid().nullable().or(Blank),
  /** 固定地點(辦公室、倉庫);跟案件二選一 */
  place_id: z.string().max(60).nullable().or(Blank),
  /** 地點的名字 — 只在名單上找不到那個地點時當備註用 */
  place_name: z.string().trim().max(60).nullable(),
  // 空字串要先擋:z.coerce.number("") 是 0,會變成打在非洲外海
  lat: Blank.or(z.coerce.number().min(-90).max(90)),
  lng: Blank.or(z.coerce.number().min(-180).max(180)),
  accuracy_m: Blank.or(z.coerce.number()),
  note: z.string().trim().max(500),
  /** 手機產生的編號;舊頁面、舊瀏覽器沒有就不帶 */
  client_event_id: z.string().uuid().nullable().catch(null),
});

export type ClockResult =
  | {
      ok: true;
      eventId: string;
      within_geofence: boolean | null;
      distance_m: number | null;
      /** 記下來的打卡時間(ISO) */
      at: string;
    }
  | {
      ok: false;
      error: string;
      accountMismatch?: boolean;
      /** 伺服器一時寫不進去(不是內容不對)→ 留在手機裡,晚點再送 */
      retry?: boolean;
    };

/**
 * 寫一筆打卡事件。允許 site_supervisor / field_assistant / office_staff / owner 都打,
 * 但前端只給前兩者(office/owner 想自己打也不擋,留彈性)。
 *
 * - 離工地太遠、沒有定位都照收,只標註;設定裡打開「不在工地範圍內不能打卡」就不收。
 * - 沒選案件也沒選固定地點時 note 必填。
 * - 時間記「按下去的時間」(resolvePressedAt),伺服器收到的時間由資料庫另外蓋(received_at)。
 * - 同一個 client_event_id 重送 → 回原本那一筆,不會多一張卡。
 * - 那天已經打過下班卡 → 不收(2026-12-27 Phil:下班卡一天只能打一次)。
 */
export async function clockAction(formData: FormData): Promise<ClockResult> {
  const actor = await requirePerm("mod.attendance");

  const mismatch = accountMismatch(formData.get("account_id"), actor.id);
  if (mismatch) return mismatch;

  const text = (key: string) => {
    const v = formData.get(key);
    return typeof v === "string" ? v : "";
  };
  const time = resolvePressedAt(text("pressed_at"), text("sent_at"), Date.now());
  if (!time.ok) return { ok: false, error: time.error };

  const parsed = ClockSchema.safeParse({
    event_type: text("event_type"),
    case_id: text("case_id"),
    place_id: text("place_id"),
    place_name: text("place_name") || null,
    lat: text("lat"),
    lng: text("lng"),
    accuracy_m: text("accuracy_m"),
    note: text("note"),
    client_event_id: text("client_event_id") || null,
  });
  if (!parsed.success) {
    return {
      ok: false,
      error: "資料格式錯誤：" + parsed.error.issues.map((i) => i.message).join(", "),
    };
  }
  const data = parsed.data;
  const hasFix = data.lat !== null && data.lng !== null;

  const supabase = await createClient();
  const pressedOn = time.at.toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
  const [setting, places, caseRes, before, stopped, notYet] = await Promise.all([
    loadPunchSetting(),
    data.place_id && !data.case_id ? loadPunchPlaces() : Promise.resolve([]),
    data.case_id
      ? supabase.from("cases").select("lat, lng, geofence_radius_m").eq("id", data.case_id).maybeSingle()
      : Promise.resolve(null),
    // 看按下去那一刻以前的卡(補送的可能是昨天按的)。讀不到不能擋打卡
    loadMyPunches(
      supabase,
      actor.id,
      new Date(time.at.getTime() - 48 * 3_600_000).toISOString(),
      time.at.toISOString(),
    ).catch(() => []),
    // 一樣,讀不到不能擋打卡
    loadStops(pressedOn, pressedOn, actor.id)
      .then((stops) => stops.has(actor.id))
      .catch(() => false),
    notArrivedYet(actor.id).catch(() => false),
  ]);
  if (!setting.enabled) return { ok: false, error: PUNCH_OFF_MESSAGE };
  if (stopped) return { ok: false, error: "留職停薪期間不能打卡。提前回來上班的話，先請會計登記復職日" };
  if (notYet) return { ok: false, error: "公司還沒確認你到職，請先跟會計說你來了，確認後就能打卡" };
  const resend = data.client_event_id !== null && before.some((e) => e.client_id === data.client_event_id);
  if (!resend && punchState(before, time.at.getTime()).done) return { ok: false, error: DONE_MESSAGE };
  if (caseRes?.error) return { ok: false, error: "讀取案件失敗：" + caseRes.error.message, retry: true };
  if (caseRes && !caseRes.data) return { ok: false, error: "找不到此案件" };

  // 離線期間地點被停用了照樣算打在那裡;名單上找不到的:卡照收,名字當備註
  const place = places.find((p) => p.id === data.place_id) ?? null;
  const note = data.note || (!data.case_id && !place ? data.place_name : null) || null;
  if (!data.case_id && !place && !note) {
    return { ok: false, error: "沒有選工地時，要寫一下在哪裡（例：回公司的路上）" };
  }

  let distance_m: number | null = null;
  let within_geofence: boolean | null = null;
  const target = caseRes?.data
    ? {
        lat: caseRes.data.lat as number | null,
        lng: caseRes.data.lng as number | null,
        geofence_radius_m: (caseRes.data.geofence_radius_m as number) ?? 200,
      }
    : place
      ? { lat: place.lat, lng: place.lng, geofence_radius_m: place.radius_m }
      : null;
  const fix = hasFix ? { lat: data.lat!, lng: data.lng!, accuracy_m: data.accuracy_m } : null;
  if (!resend && setting.range_only && outOfRange(target, fix)) return { ok: false, error: OUT_OF_RANGE_MESSAGE };
  if (target && hasFix) {
    const evald = evaluateGeofence(target, { lat: data.lat!, lng: data.lng! });
    distance_m = evald.distanceM;
    within_geofence = evald.withinGeofence;
  }

  const userAgent = (await headers()).get("user-agent");
  const { data: row, error } = await supabase
    .from("attendance_events")
    .insert({
      user_id: actor.id,
      case_id: data.case_id,
      place_id: place?.id ?? null,
      place_name: place?.name ?? null,
      event_type: data.event_type,
      lat: hasFix ? data.lat : null,
      lng: hasFix ? data.lng : null,
      accuracy_m: hasFix ? data.accuracy_m : null,
      distance_m,
      within_geofence,
      source: "web",
      user_agent: userAgent ?? null,
      note,
      client_event_id: data.client_event_id,
      created_at: time.at.toISOString(),
    })
    .select("id")
    .single();

  if (error || !row) {
    // 之前送過、只是手機沒收到回覆 → 就是那一筆
    if (error?.code === "23505" && data.client_event_id) {
      const { data: sent } = await supabase
        .from("attendance_events")
        .select("id, created_at, within_geofence, distance_m")
        .eq("client_event_id", data.client_event_id)
        .eq("user_id", actor.id)
        .maybeSingle();
      if (sent) {
        return {
          ok: true,
          eventId: sent.id as string,
          within_geofence: sent.within_geofence as boolean | null,
          distance_m: sent.distance_m as number | null,
          at: sent.created_at as string,
        };
      }
    }
    // YM020 / YM021 = 資料庫擋下的時間(未來、太久以前),再送也不會過
    const refused = error?.code?.startsWith("YM") ?? false;
    return {
      ok: false,
      error: "打卡寫入失敗：" + (error?.message ?? "未知錯誤"),
      ...(refused ? {} : { retry: true }),
    };
  }

  void noteActivity({
    target: data.case_id ? links.case(data.case_id) : null,
    detail: data.event_type === "clock_in" ? "上班" : "下班",
  });
  for (const path of ["/attendance", "/home", "/me"]) revalidatePath(path);
  return {
    ok: true,
    eventId: row.id as string,
    within_geofence,
    distance_m,
    at: time.at.toISOString(),
  };
}
