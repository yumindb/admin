import { z } from "zod";
import Anthropic from "@anthropic-ai/sdk";
import { tryGetActor } from "@/lib/auth/require-role";
import { canUseAsk } from "@/lib/ask/access";
import { createClient } from "@/lib/supabase/server";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { buildSystemBlocks, contextPreamble } from "@/lib/ask/prompt";
import { askConfigured, runAsk, type AskEvent } from "@/lib/ask/run";
import { TenderSummarySchema, attachmentMarker, tenderSummaryText } from "@/lib/ask/tender-attachment";
import {
  AskTableMissingError,
  MAX_TURNS_PER_THREAD,
  finishTurn,
  hasRunningTurn,
  insertTurn,
  loadBudget,
  loadThread,
  spentThisCycle,
} from "@/lib/ask/store";

/**
 * AI 問答（/ask 頁面呼叫）。
 *
 * POST { question, threadId, attachment? } → 回應是一行一個 JSON 的串流（NDJSON）：
 *   attachment = 瀏覽器解析好的標單摘要（lib/ask/tender-attachment.ts），附了才能用 propose_new_case
 *   {type:"turn", turnId}                      開始
 *   {type:"step_start"|"step_end", …}          正在查什麼、查到什麼（給人看的進度）
 *   {type:"text", delta}                       回答一段一段出來
 *   {type:"proposal", proposal}                建案確認卡（AI 不建案，使用者按了才建）
 *   {type:"card", card}                        其他確認卡（退回日誌、假單、改案件…；lib/ask/action-cards.ts）
 *   {type:"done", turnId, answer, status, costUsd}
 *   {type:"error", message}
 *
 * 守門順序：登入 → 核定人且有 mod.ask（lib/ask/access.ts）→ 伺服器設好金鑰 → 這個人沒有別題在跑 → 這串沒超過題數 → 這個月沒超過預算。
 * 工具用提問者本人的 Supabase client（RLS 照常），紀錄用 service role 寫 ask_turns。
 */

export const maxDuration = 300;
export const dynamic = "force-dynamic";

const BodySchema = z.object({
  question: z.string().trim().min(1, "問題是空的").max(1000, "問題太長了（最多 1000 字）"),
  threadId: z.string().uuid(),
  attachment: TenderSummarySchema.optional(),
});

/** 能開新案的角色（跟 createCaseAction 的 requireRole 一致） */
const CASE_CREATOR_ROLES = new Set(["office_staff", "owner"]);

function jsonError(status: number, message: string) {
  return Response.json({ error: message }, { status });
}

export async function POST(request: Request) {
  const actor = await tryGetActor();
  if (!actor) return jsonError(401, "請先登入");
  if (!(await canUseAsk(actor))) return jsonError(403, "沒有使用 AI 問答的權限");
  if (!askConfigured()) return jsonError(503, "AI 問答還沒設定好（伺服器少了 Claude API 金鑰）");

  let body: z.infer<typeof BodySchema>;
  try {
    const parsed = BodySchema.safeParse(await request.json());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue?.path[0] === "attachment") return jsonError(400, "標單內容太大或格式不對，請改用「開新案」頁匯入");
      return jsonError(400, issue?.message ?? "格式不對");
    }
    body = parsed.data;
  } catch {
    return jsonError(400, "格式不對");
  }

  let turnId: string;
  let history: Awaited<ReturnType<typeof loadThread>>["history"];
  try {
    if (await hasRunningTurn(actor.id)) return jsonError(429, "上一題還在查，等它回答完再問");
    const thread = await loadThread(body.threadId, actor.id);
    if (thread.count >= MAX_TURNS_PER_THREAD) {
      return jsonError(429, `一串對話最多問 ${MAX_TURNS_PER_THREAD} 題，請按「新對話」再問`);
    }
    history = thread.history;
    const budget = await loadBudget();
    const spent = await spentThisCycle(budget);
    if (spent >= budget.monthlyUsd) {
      return jsonError(
        429,
        `這個月的 AI 預算（US$${budget.monthlyUsd}）用完了，每月 ${budget.cycleDay} 號重新計算。急用請找 Evelyn 調整。`,
      );
    }
    turnId = await insertTurn({
      threadId: body.threadId,
      userId: actor.id,
      question: body.attachment ? `${attachmentMarker(body.attachment.fileName)}${body.question}` : body.question,
    });
  } catch (err) {
    if (err instanceof AskTableMissingError) return jsonError(503, err.message);
    console.error("[ask] 開始前檢查失敗", err);
    return jsonError(500, "AI 問答暫時無法使用");
  }

  const supabase = await createClient();
  const system = buildSystemBlocks();
  const preamble = contextPreamble({
    fullName: actor.fullName,
    roleLabel: ROLE_LABEL[actor.role] ?? actor.role,
  });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (obj: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
        } catch {
          closed = true;
        }
      };
      send({ type: "turn", turnId });
      try {
        const result = await runAsk({
          supabase,
          system,
          history,
          preamble,
          question: body.question,
          attachmentText: body.attachment ? tenderSummaryText(body.attachment) : undefined,
          toolContext: {
            hasAttachment: Boolean(body.attachment),
            canCreateCase: CASE_CREATOR_ROLES.has(actor.role),
            actor: { id: actor.id, role: actor.role },
          },
          onEvent: (e: AskEvent) => send(e),
          signal: request.signal,
        });
        await finishTurn(turnId, result);
        send({
          type: "done",
          turnId,
          answer: result.answer,
          status: result.status,
          costUsd: result.usage.costUsd,
        });
      } catch (err) {
        const aborted = request.signal.aborted;
        let message = "AI 回答時發生錯誤，請再試一次";
        if (err instanceof Anthropic.AuthenticationError) message = "Claude API 金鑰無效，請 Evelyn 檢查設定";
        else if (err instanceof Anthropic.PermissionDeniedError) message = "Claude API 帳號沒有權限（可能是額度或付款問題）";
        else if (err instanceof Anthropic.RateLimitError) message = "AI 太忙或達到用量上限，等一下再試";
        else if (err instanceof Anthropic.APIError) message = `AI 服務錯誤（${err.status ?? "?"}），等一下再試`;
        if (!aborted) console.error("[ask] 執行失敗", err);
        await finishTurn(turnId, {
          status: aborted ? "interrupted" : "error",
          error: err instanceof Error ? err.message.slice(0, 500) : String(err),
        });
        send({ type: "error", message });
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {
          // 已經關了
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
