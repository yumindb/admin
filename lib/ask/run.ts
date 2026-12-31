import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SystemBlock } from "./prompt";
import { ASK_TOOLS, runAskTool, toolStartLabel, type AskToolContext, type CaseProposal } from "./tools";
import type { ActionCard } from "./action-cards";

/**
 * AI 問答的工具迴圈（Messages API ＋ 自己的工具）。
 *
 * 為什麼不是 Managed Agents：工具必須在我們的伺服器上、用**提問者本人的登入身分**查資料庫（RLS 照常生效），
 * 也要把每一步記在自己的稽核表裡 — 迴圈放在自己這邊最直接（docs/AI-ASSISTANT-DESIGN.md §7）。
 *
 * 呼叫設定（2026-12 claude-api skill 的現行規格）：
 *   - claude-opus-5-5，effort medium（這個模型 thinking 關不掉，深淺只能調 effort）
 *   - 強制 tool_choice 會 400 → 用預設 auto，靠 prompt 引導
 *   - server-side fallback：safety 分類器拒答時，API 在同一個呼叫裡換模型重跑；仍要檢查 stop_reason refusal
 *   - 串流 ＋ eager_input_streaming → 工具輸入自己驗證（tools.ts 用 zod）
 *   - 同一則 assistant 訊息裡的多個 tool_use，結果放同一則 user 訊息回傳；失敗也回 is_error
 */

export const ASK_MODEL = "claude-opus-5-5";
export const ASK_EFFORT = "medium" as const;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const MAX_TOKENS = 16_000;
/** 每題最多幾輪工具呼叫 */
export const MAX_TOOL_ROUNDS = 10;

/** 每百萬 token 的價格（US$）— Opus 5.5，2026-11 價目。fallback 換模型時以此估算 */
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite1h: 8, cacheWrite5m: 5 };

export type AskUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
};

export type AskStep = {
  tool: string;
  label: string;
  input: unknown;
  summary: string;
  isError: boolean;
  rows?: number;
  ms: number;
};

export type AskEvent =
  | { type: "step_start"; id: string; label: string }
  | { type: "step_end"; id: string; summary: string; isError: boolean }
  | { type: "text"; delta: string }
  | { type: "proposal"; proposal: CaseProposal }
  | { type: "card"; card: ActionCard };

export type AskRunResult = {
  answer: string;
  steps: AskStep[];
  usage: AskUsage;
  model: string;
  status: "done" | "refused" | "error";
  error?: string;
};

export type HistoryTurn = { question: string; answer: string };

let cachedClient: Anthropic | null = null;
function client(): Anthropic {
  if (!cachedClient) cachedClient = new Anthropic();
  return cachedClient;
}

/** 伺服器上有沒有設定 Claude API 金鑰（頁面用來顯示「還沒設定」） */
export function askConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export function costOf(u: Omit<AskUsage, "costUsd">, write1h: number, write5m: number): number {
  const cost =
    u.inputTokens * PRICE.input +
    u.outputTokens * PRICE.output +
    u.cacheReadTokens * PRICE.cacheRead +
    write1h * PRICE.cacheWrite1h +
    write5m * PRICE.cacheWrite5m;
  return Math.round((cost / 1_000_000) * 10_000) / 10_000;
}

export async function runAsk(opts: {
  supabase: SupabaseClient;
  system: SystemBlock[];
  history: HistoryTurn[];
  preamble: string;
  question: string;
  /** 這一題附的標單摘要（tenderSummaryText 產生）；沒有附就不給 */
  attachmentText?: string;
  toolContext?: AskToolContext;
  onEvent: (e: AskEvent) => void;
  signal?: AbortSignal;
}): Promise<AskRunResult> {
  const toolContext = opts.toolContext ?? { hasAttachment: false, canCreateCase: false };
  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  for (const h of opts.history) {
    // 歷史只帶問與答的文字（不帶上一題的工具過程）：省 token，也不用處理跨題的 thinking 區塊
    messages.push({ role: "user", content: h.question });
    messages.push({ role: "assistant", content: h.answer || "（沒有回答）" });
  }
  messages.push({
    role: "user",
    content: opts.attachmentText
      ? `${opts.preamble}\n\n${opts.attachmentText}\n\n［使用者的話］${opts.question}`
      : `${opts.preamble}\n\n${opts.question}`,
  });

  const steps: AskStep[] = [];
  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  let write1h = 0;
  let write5m = 0;
  let model: string = ASK_MODEL;
  let stepSeq = 0;

  const finish = (status: AskRunResult["status"], answer: string, error?: string): AskRunResult => ({
    answer,
    steps,
    model,
    status,
    error,
    usage: { ...totals, costUsd: costOf(totals, write1h, write5m) },
  });

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    let message: Anthropic.Beta.BetaMessage | null = null;
    for (let attempt = 0; attempt < 3 && !message; attempt++) {
      const stream = client().beta.messages.stream(
        {
          model: ASK_MODEL,
          max_tokens: MAX_TOKENS,
          system: opts.system,
          tools: ASK_TOOLS,
          messages,
          output_config: { effort: ASK_EFFORT },
          betas: [FALLBACK_BETA],
          fallbacks: "default",
        },
        { signal: opts.signal },
      );
      stream.on("text", (delta) => opts.onEvent({ type: "text", delta }));
      try {
        message = await stream.finalMessage();
      } catch (err) {
        // API 的錯誤（金鑰、額度、限流…）直接往外丟；工具輸入完全解析不了或連線中斷才重來
        if (err instanceof Anthropic.APIError || opts.signal?.aborted || attempt >= 2) throw err;
        console.error("[ask] 串流中斷或工具輸入無法解析，重送這一輪", err);
      }
    }
    if (!message) throw new Error("AI 沒有回應");

    model = message.model ?? model;
    const u = message.usage;
    totals.inputTokens += u.input_tokens ?? 0;
    totals.outputTokens += u.output_tokens ?? 0;
    totals.cacheReadTokens += u.cache_read_input_tokens ?? 0;
    totals.cacheWriteTokens += u.cache_creation_input_tokens ?? 0;
    write1h += u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    write5m += u.cache_creation?.ephemeral_5m_input_tokens ?? 0;

    const text = message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();

    // 拒答可能把 tool_use 切在一半 — 那一輪的工具一律不跑
    if (message.stop_reason === "refusal") {
      return finish("refused", text || "這個問題 AI 沒辦法回答。可以換個問法，或直接到相關頁面查。");
    }

    const toolUses = message.content.filter(
      (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use",
    );
    if (toolUses.length === 0) {
      return finish("done", text || "（AI 沒有給出回答）");
    }
    if (message.stop_reason === "max_tokens") {
      return finish("error", text, "回答太長被截斷");
    }
    if (round === MAX_TOOL_ROUNDS) {
      return finish(
        "done",
        text || "這題查了太多步還沒查完。請把問題縮小一點（例如指定案件或月份）再問一次。",
      );
    }

    messages.push({ role: "assistant", content: message.content });

    const results = await Promise.all(
      toolUses.map(async (tu) => {
        const id = `s${++stepSeq}`;
        const label = toolStartLabel(tu.name, tu.input);
        opts.onEvent({ type: "step_start", id, label });
        const started = Date.now();
        const outcome = await runAskTool(opts.supabase, tu.name, tu.input, toolContext);
        opts.onEvent({ type: "step_end", id, summary: outcome.summary, isError: outcome.isError });
        if (outcome.proposal) opts.onEvent({ type: "proposal", proposal: outcome.proposal });
        if (outcome.card) opts.onEvent({ type: "card", card: outcome.card });
        steps.push({
          tool: tu.name,
          label,
          input: tu.input,
          summary: outcome.summary,
          isError: outcome.isError,
          rows: outcome.rows,
          ms: Date.now() - started,
        });
        const block: Anthropic.Beta.BetaToolResultBlockParam = {
          type: "tool_result",
          tool_use_id: tu.id,
          content: outcome.content,
          ...(outcome.isError ? { is_error: true } : {}),
        };
        return block;
      }),
    );

    const userContent: Anthropic.Beta.BetaContentBlockParam[] = [...results];
    if (round === MAX_TOOL_ROUNDS - 1) {
      userContent.push({
        type: "text",
        text: "（查詢次數到上限了：請用目前查到的資料直接回答，並說明還沒查完的部分。）",
      });
    }
    messages.push({ role: "user", content: userContent });
  }
  return finish("error", "", "超過查詢上限");
}
