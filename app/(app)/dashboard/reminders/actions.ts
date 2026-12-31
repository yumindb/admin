"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/require-role";
import { createServiceClient } from "@/lib/supabase/server";
import {
  ALERT_SETTINGS_KEY,
  AlertThresholdsSchema,
  type AlertThresholds,
} from "@/lib/alerts/settings";

export type SaveRemindersResult =
  | { ok: true }
  | { ok: false; error: string; fieldErrors?: Partial<Record<keyof AlertThresholds, string>> };

/** 儲存提醒天數(整組覆寫,只有核定人)。app_settings 沒有寫入 policy,用 service role 寫。 */
export async function saveAlertThresholdsAction(
  input: Partial<Record<keyof AlertThresholds, number>>,
): Promise<SaveRemindersResult> {
  let actorId: string;
  try {
    actorId = (await requireRole(["owner"])).id;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }

  const parsed = AlertThresholdsSchema.safeParse(input ?? {});
  if (!parsed.success) {
    const fieldErrors: Partial<Record<keyof AlertThresholds, string>> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof AlertThresholds;
      fieldErrors[key] ??= issue.message;
    }
    return { ok: false, error: "有欄位填得不對，請看紅字", fieldErrors };
  }

  const { error } = await createServiceClient().from("app_settings").upsert(
    {
      key: ALERT_SETTINGS_KEY,
      value: parsed.data,
      description: "提醒天數（結構見 lib/alerts/settings.ts）",
      updated_by: actorId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" },
  );
  if (error) return { ok: false, error: "儲存失敗：" + error.message };

  for (const p of ["/dashboard", "/dashboard/reminders", "/cases", "/approvals"]) revalidatePath(p);
  return { ok: true };
}
