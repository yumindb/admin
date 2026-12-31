"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { PLACES_SETTING_KEY, PlaceSchema, PlacesSchema, parsePlaces, type PunchPlace } from "@/lib/attendance/places";
import { noteActivity } from "@/lib/monitor/server";
import { readSetting } from "@/lib/settings";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 打卡地點(辦公室、倉庫)— 辦公室助理與核定人都能改。
 * 只停用、不刪除:以前打在那裡的紀錄才對得回來。app_settings 沒有寫入 policy,驗過角色再用 service role 寫。
 */
type Result = { ok: true } | { ok: false; error: string };

const PATH = "/staff/places";

/** 讀現在的清單 → 改 → 整份驗過再寫回去 */
async function updatePlaces(change: (list: PunchPlace[]) => PunchPlace[], detail: string): Promise<Result> {
  let actorId: string;
  try {
    actorId = (await requireRole(["office_staff", "owner"])).id;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }
  void noteActivity({ target: PATH, detail });
  const service = createServiceClient();
  const next = PlacesSchema.safeParse(change(parsePlaces(await readSetting(service, PLACES_SETTING_KEY))));
  if (!next.success) return { ok: false, error: next.error.issues[0]?.message ?? "資料格式不對" };
  const { error } = await service.from("app_settings").upsert(
    {
      key: PLACES_SETTING_KEY,
      value: next.data,
      description: "固定打卡地點（結構見 lib/attendance/places.ts）",
      updated_by: actorId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" },
  );
  if (error) return { ok: false, error: "儲存失敗：" + error.message };
  revalidatePath(PATH);
  revalidatePath("/attendance");
  return { ok: true };
}

/** 新增或修改一個地點(id 沒帶 = 新增)。啟用 / 停用不在這裡改 */
export async function savePunchPlaceAction(
  input: Omit<PunchPlace, "id" | "active"> & { id?: string },
): Promise<Result> {
  const parsed = PlaceSchema.safeParse({ ...input, id: input?.id ?? crypto.randomUUID(), active: true });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "資料格式不對" };
  const place = parsed.data;
  return updatePlaces(
    (list) =>
      list.some((p) => p.id === place.id)
        ? list.map((p) => (p.id === place.id ? { ...place, active: p.active } : p))
        : [...list, place],
    input.id ? "修改地點" : "新增地點",
  );
}

/** 停用:打卡時選不到;重新啟用就回來 */
export async function setPunchPlaceActiveAction(id: string, active: boolean): Promise<Result> {
  if (!z.object({ id: z.string(), active: z.boolean() }).safeParse({ id, active }).success) {
    return { ok: false, error: "資料格式不對，請重新整理再試" };
  }
  return updatePlaces(
    (list) => list.map((p) => (p.id === id ? { ...p, active } : p)),
    active ? "重新啟用地點" : "停用地點",
  );
}
