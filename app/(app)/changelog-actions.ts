"use server";

import { tryGetActor } from "@/lib/auth/require-role";
import { changelogFor, type ChangelogView } from "@/lib/changelog/view";
import { feedbackEnabled } from "@/lib/monitor/feedback";

export type LoadChangelogResult = { ok: true; view: ChangelogView } | { ok: false; error: string };

/** 版次紀錄的內容 — 打開視窗時才拿(不跟著每一頁下載),只回這個角色看得到的 */
export async function loadChangelogAction(): Promise<LoadChangelogResult> {
  const actor = await tryGetActor();
  if (!actor) return { ok: false, error: "登入已過期，請重新登入" };
  // feedbackEnabled() = 連的是測試站資料庫;試用中的段落只在那裡出現
  return { ok: true, view: changelogFor(actor.role, { trial: feedbackEnabled() }) };
}
