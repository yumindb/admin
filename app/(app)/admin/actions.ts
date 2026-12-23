"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { links } from "@/lib/links";
import { permDef } from "@/lib/modules";
import { noteActivity } from "@/lib/monitor/server";
import { permEnabled } from "@/lib/admin/perm-view";
import { setPermOverride, type SetPermResult } from "@/lib/perms/admin";
import { requirePerm } from "@/lib/perms/server";
import { createServiceClient } from "@/lib/supabase/server";
import { PUNCH_SETTING_KEY } from "@/lib/attendance/settings";
import { PLACES_SETTING_KEY, PlaceSchema, PlacesSchema, parsePlaces, type PunchPlace } from "@/lib/attendance/places";
import { readSetting } from "@/lib/settings";
import { ADMIN_PERM } from "./admin-ui";

const Input = z.object({
  userId: z.string().uuid(),
  permKey: z.string().max(80),
  effect: z.enum(["grant", "deny"]).nullable(),
});

/**
 * 對某個人開通 / 關閉一個權限,或改回照角色。
 * 誰能改誰的什麼(不能改自己、只有核定人能改、只能開給特定角色)在 lib/perms/rules.ts,setPermOverride 每次重驗。
 */
export async function setPersonPermAction(input: z.input<typeof Input>): Promise<SetPermResult> {
  try {
    await requirePerm(ADMIN_PERM);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false, error: "資料格式不對，請重新整理再試" };
  const { userId, permKey, effect } = parsed.data;
  const def = permDef(permKey);
  if (!def || !permEnabled(permKey)) return { ok: false, error: "沒有這個權限" };

  const text = effect === "grant" ? "開通" : effect === "deny" ? "關閉" : "改回照角色";
  void noteActivity({ target: links.adminPerson(userId), detail: `${def.label}：${text}` });
  const res = await setPermOverride({ targetUserId: userId, permKey, effect, note: "管理員後台" });
  if (!res.ok) return res;
  revalidatePath("/accounts");
  revalidatePath(links.adminPerson(userId));
  return { ok: true };
}

/** 開 / 關打卡功能(全公司)。app_settings 沒有寫入 policy,用 service role 寫。 */
export async function setPunchEnabledAction(
  enabled: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let actorId: string;
  try {
    actorId = (await requirePerm(ADMIN_PERM)).id;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }
  if (typeof enabled !== "boolean") return { ok: false, error: "資料格式不對，請重新整理再試" };

  void noteActivity({ target: "/admin/settings", detail: enabled ? "打開打卡功能" : "關閉打卡功能" });
  const { error } = await createServiceClient().from("app_settings").upsert(
    {
      key: PUNCH_SETTING_KEY,
      value: { enabled },
      description: "打卡功能開關（結構見 lib/attendance/settings.ts）",
      updated_by: actorId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" },
  );
  if (error) return { ok: false, error: "儲存失敗：" + error.message };
  // 導覽列、儀表板、報表都會跟著變
  revalidatePath("/", "layout");
  return { ok: true };
}

/** 改固定打卡地點的清單:讀現在的 → 改 → 整份驗過再寫回去 */
async function updatePlaces(
  actorId: string,
  change: (list: PunchPlace[]) => PunchPlace[],
): Promise<{ ok: true } | { ok: false; error: string }> {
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
  revalidatePath("/admin/settings/places");
  revalidatePath("/attendance");
  return { ok: true };
}

/** 新增或修改一個固定打卡地點(id 沒帶 = 新增) */
export async function savePunchPlaceAction(
  input: Omit<PunchPlace, "id"> & { id?: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  let actorId: string;
  try {
    actorId = (await requirePerm(ADMIN_PERM)).id;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }
  const parsed = PlaceSchema.safeParse({ ...input, id: input?.id ?? crypto.randomUUID() });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "資料格式不對" };
  const place = parsed.data;
  const res = await updatePlaces(actorId, (list) =>
    list.some((p) => p.id === place.id) ? list.map((p) => (p.id === place.id ? place : p)) : [...list, place],
  );
  if (res.ok) void noteActivity({ target: "/admin/settings/places", detail: input.id ? "修改地點" : "新增地點" });
  return res;
}

/** 拿掉一個固定打卡地點。以前打在那裡的紀錄不變(名字存在紀錄裡) */
export async function removePunchPlaceAction(
  id: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let actorId: string;
  try {
    actorId = (await requirePerm(ADMIN_PERM)).id;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }
  if (typeof id !== "string") return { ok: false, error: "資料格式不對，請重新整理再試" };
  const res = await updatePlaces(actorId, (list) => list.filter((p) => p.id !== id));
  if (res.ok) void noteActivity({ target: "/admin/settings/places", detail: "拿掉地點" });
  return res;
}
