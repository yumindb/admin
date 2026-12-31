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
