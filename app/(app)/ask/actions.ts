"use server";

import { z } from "zod";
import { tryGetActor } from "@/lib/auth/require-role";
import { hasPerm } from "@/lib/perms/server";
import { setFeedback } from "@/lib/ask/store";

/**
 * AI 問答的 👍👎（寫 ask_turns.feedback）。
 * ask_turns 沒有寫入 policy → 用 service role，store 裡再限定「只能改自己的那一題」。
 */
const Input = z.object({
  turnId: z.string().uuid(),
  feedback: z.union([z.literal(1), z.literal(-1), z.null()]),
});

export async function setAskFeedbackAction(turnId: string, feedback: 1 | -1 | null) {
  const actor = await tryGetActor();
  if (!actor) return { ok: false as const, error: "請先登入" };
  if (!(await hasPerm(actor, "mod.ask"))) return { ok: false as const, error: "沒有使用 AI 問答的權限" };
  const parsed = Input.safeParse({ turnId, feedback });
  if (!parsed.success) return { ok: false as const, error: "格式不對" };
  const ok = await setFeedback(parsed.data.turnId, actor.id, parsed.data.feedback);
  return ok ? { ok: true as const } : { ok: false as const, error: "沒有存到，請再按一次" };
}
