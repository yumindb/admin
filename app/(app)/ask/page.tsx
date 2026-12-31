import { notFound } from "next/navigation";
import { getActor } from "@/lib/auth/require-role";
import { canUseAsk } from "@/lib/ask/access";
import { getPerms } from "@/lib/perms/server";
import { askConfigured } from "@/lib/ask/run";
import { AskTableMissingError, loadBudget, spentThisCycle } from "@/lib/ask/store";
import { NextStepHint } from "@/components/next-step-hint";
import { AskChat } from "./ask-chat";

/**
 * AI 問答（2026-12 第一版，docs/AI-ASSISTANT-DESIGN.md §11 A1）。
 * 只開給核定人（2026-12-18 起系統管理者不再額外開放，lib/ask/access.ts）；其他人打網址是 404。
 * AI 不改資料，工具用提問者本人的權限查資料庫（lib/ask/）。
 * 要做事時 AI 只放確認卡（附標單開新案 tender-attachment.ts；其他 action-cards.ts），使用者按了才走原本的 server action。
 */

export const dynamic = "force-dynamic";

/** 建議問題（docs/AI-ASSISTANT-DESIGN.md §13 的猜測清單裡「現在就能答」的那幾句） */
const SUGGESTIONS = [
  "今天有哪些日誌等我核定？",
  "昨天哪幾個工地沒送日誌？",
  "有沒有被退回還沒改好的日誌？卡在誰那裡？",
  "現在進行中的案子各做到幾成？",
  "這個月各工地叫了幾個點工？",
  "還有哪些未簽約的臨時項目？",
  "哪些案子一個月內要到期？",
  "今天誰請假？",
  "把等我核定的日誌整理一下，沒問題的我一次簽",
  "有哪些假單等我簽？",
];

export default async function AskPage() {
  const actor = await getActor();
  if (!(await canUseAsk(actor))) notFound();
  const perms = await getPerms(actor);

  const configured = askConfigured();
  let tableReady = true;
  let budget = { monthlyUsd: 30, cycleDay: 1 };
  let spent = 0;
  try {
    budget = await loadBudget();
    spent = await spentThisCycle(budget);
  } catch (err) {
    if (err instanceof AskTableMissingError) tableReady = false;
    else console.error("[ask] 讀預算失敗", err);
  }

  return (
    <div className="mx-auto flex max-w-7xl flex-col">
      <div className="mb-4">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">AI 問答</h1>
        <p className="mt-1.5 text-base text-muted-foreground">
          直接用講的問系統裡的資料，也可以叫它做事：退回日誌、簽假單、改案件、記合約外項目、追加合約、下載報表。
          AI 只會把要做的事整理成一張確認卡，你看過按下去才會執行；施工日誌的簽名還是你自己簽。薪資與個資不提供給 AI。
        </p>
      </div>

      {!configured && (
        <NextStepHint tone="warning" title="還不能用">
          還沒設定 Claude 的金鑰，請通知系統管理者。
        </NextStepHint>
      )}
      {configured && !tableReady && (
        <NextStepHint tone="warning" title="還不能用">
          這個環境還沒有套用 AI 問答的資料庫設定，請通知系統管理者。
        </NextStepHint>
      )}

      <AskChat
        enabled={configured && tableReady}
        suggestions={SUGGESTIONS}
        budgetUsd={budget.monthlyUsd}
        spentUsd={spent}
        canCreateCase={perms.has("cases.manage")}
      />
    </div>
  );
}
