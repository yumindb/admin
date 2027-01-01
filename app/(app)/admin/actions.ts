"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { links } from "@/lib/links";
import { permDef } from "@/lib/modules";
import { noteActivity } from "@/lib/monitor/server";
import { permEnabled } from "@/lib/admin/perm-view";
import { setAccess } from "@/lib/perms/admin";
import { requirePerm } from "@/lib/perms/server";
import { createServiceClient } from "@/lib/supabase/server";
import { PUNCH_SETTING_KEY, parsePunchSetting, type PunchSetting } from "@/lib/attendance/settings";
import { ADMIN_PERM } from "./admin-ui";

const Input = z.object({
  userId: z.string().uuid(),
  permKey: z.string().max(80),
  open: z.boolean(),
});

/**
 * 對某個人打開 / 關掉一個功能。
 * 誰能改誰的什麼(不能改自己、只有核定人能改)在 lib/perms/rules.ts,setAccess 每次重驗。
 */
export async function setPersonPermAction(
  input: z.input<typeof Input>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await requirePerm(ADMIN_PERM);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false, error: "資料格式不對，請重新整理再試" };
  const { userId, permKey, open } = parsed.data;
  const def = permDef(permKey);
  if (!def || !permEnabled(permKey)) return { ok: false, error: "沒有這個權限" };

  void noteActivity({ target: links.adminPerson(userId), detail: `${def.label}：${open ? "打開" : "關掉"}` });
  const res = await setAccess({ targetUserId: userId, permKey, open, note: "管理員後台" });
  if (!res.ok) return res;
  revalidatePath("/accounts");
  revalidatePath(links.adminPerson(userId));
  return { ok: true };
}

/** 開 / 關打卡功能(全公司) */
export async function setPunchEnabledAction(enabled: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  return savePunchSetting({ enabled }, enabled ? "打開打卡功能" : "關閉打卡功能");
}

/** 不在工地範圍內能不能打卡 */
export async function setPunchRangeOnlyAction(rangeOnly: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  return savePunchSetting({ range_only: rangeOnly }, rangeOnly ? "不在工地範圍內不能打卡" : "不在工地範圍內也能打卡");
}

/** 只改有給的那一格,另一格照舊。app_settings 沒有寫入 policy,用 service role 寫。 */
async function savePunchSetting(
  patch: Partial<PunchSetting>,
  detail: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let actorId: string;
  try {
    actorId = (await requirePerm(ADMIN_PERM)).id;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }
  if (Object.values(patch).some((v) => typeof v !== "boolean")) {
    return { ok: false, error: "資料格式不對，請重新整理再試" };
  }

  void noteActivity({ target: "/admin/settings", detail });
  const db = createServiceClient();
  const now = await db.from("app_settings").select("value").eq("key", PUNCH_SETTING_KEY).maybeSingle();
  if (now.error) return { ok: false, error: "讀取失敗：" + now.error.message };
  const { error } = await db.from("app_settings").upsert(
    {
      key: PUNCH_SETTING_KEY,
      value: { ...parsePunchSetting(now.data?.value), ...patch },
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
