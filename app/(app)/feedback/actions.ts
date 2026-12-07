"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { tryGetActor } from "@/lib/auth/require-role";
import { createServiceClient } from "@/lib/supabase/server";
import { deviceLabel, normalizeRoute } from "@/lib/monitor/shared";
import {
  FEEDBACK_KINDS,
  FEEDBACK_MESSAGE_MAX,
  FEEDBACK_RATE_MAX,
  FEEDBACK_RATE_WINDOW_MS,
  cleanViewport,
  feedbackEnabled,
} from "@/lib/monitor/feedback";

export type SubmitFeedbackResult = { ok: true } | { ok: false; error: string };

const inputSchema = z.object({
  kind: z.enum(FEEDBACK_KINDS),
  message: z.string().trim().min(1).max(FEEDBACK_MESSAGE_MAX),
  path: z.string().max(300),
  viewport: z.string().max(20),
});

/**
 * 測試站「回報問題」送出(components/feedback-button.tsx)→ feedback_reports(migration-2.47)。
 *
 * 任何登入中的人都能送;只在連到測試站資料庫時開(feedbackEnabled)。
 * 自動附上:當時的頁面、角色、裝置(User-Agent)、畫面大小、時間 — 讓系統管理者能對回那個人的使用足跡。
 * 資料表只有 service role 能寫,所以驗完身分後用 service client。
 */
export async function submitFeedbackAction(input: unknown): Promise<SubmitFeedbackResult> {
  if (!feedbackEnabled()) return { ok: false, error: "這裡沒有開放回報問題" };
  const actor = await tryGetActor();
  if (!actor) return { ok: false, error: "登入已過期，請重新登入後再送一次" };

  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: `請寫一下碰到什麼狀況（最多 ${FEEDBACK_MESSAGE_MAX} 字）` };
  }

  const admin = createServiceClient();
  const since = new Date(Date.now() - FEEDBACK_RATE_WINDOW_MS).toISOString();
  const { count, error: countError } = await admin
    .from("feedback_reports")
    .select("id", { count: "exact", head: true })
    .eq("user_id", actor.id)
    .gte("created_at", since);
  if (countError) {
    console.error(`[feedback] 查詢失敗: ${countError.message}`);
    return { ok: false, error: "現在送不出去，請晚一點再試一次" };
  }
  if ((count ?? 0) >= FEEDBACK_RATE_MAX) {
    return { ok: false, error: "這一小時送得有點多了，請晚一點再送" };
  }

  const userAgent = (await headers()).get("user-agent");
  const path = parsed.data.path.split("?")[0].split("#")[0] || "/";
  const { error } = await admin.from("feedback_reports").insert({
    user_id: actor.id,
    role: actor.role,
    kind: parsed.data.kind,
    message: parsed.data.message,
    route: normalizeRoute(path),
    path,
    user_agent: userAgent?.slice(0, 300) ?? null,
    device: deviceLabel(userAgent),
    viewport: cleanViewport(parsed.data.viewport),
  });
  if (error) {
    console.error(`[feedback] 寫入失敗: ${error.message}`);
    return { ok: false, error: "現在送不出去，請晚一點再試一次" };
  }
  return { ok: true };
}
