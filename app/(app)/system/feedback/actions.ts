"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { tryGetActor } from "@/lib/auth/require-role";
import { isSystemAdmin } from "@/lib/monitor/access";
import { createServiceClient } from "@/lib/supabase/server";
import { FEEDBACK_STATUSES } from "@/lib/monitor/feedback";

export type SetFeedbackStatusResult = { ok: true } | { ok: false; error: string };

const inputSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(FEEDBACK_STATUSES),
});

/**
 * 問題回報改狀態(新 / 已看 / 已處理)— 只有系統管理者(SYSTEM_ADMIN_USERNAMES)能改。
 * feedback_reports 只有 service role 能寫,所以驗完身分後用 service client。
 */
export async function setFeedbackStatusAction(input: unknown): Promise<SetFeedbackStatusResult> {
  const actor = await tryGetActor();
  if (!actor || !isSystemAdmin(actor)) return { ok: false, error: "沒有權限" };

  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "資料格式不對，請重新整理頁面再試" };

  const { data, error } = await createServiceClient()
    .from("feedback_reports")
    .update({ status: parsed.data.status, status_at: new Date().toISOString(), status_by: actor.id })
    .eq("id", parsed.data.id)
    .select("id");
  if (error) return { ok: false, error: "儲存失敗：" + error.message };
  if (!data || data.length === 0) return { ok: false, error: "找不到這則回報，可能已經被刪掉了" };

  revalidatePath("/system/feedback");
  return { ok: true };
}
