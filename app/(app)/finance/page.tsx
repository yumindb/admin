import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { NextStepHint } from "@/components/next-step-hint";
import { tryGetActor } from "@/lib/auth/require-role";
import { FINANCE_APP_VERSION, FINANCE_PERM } from "@/lib/finance/config";
import { checkFinanceReady } from "@/lib/finance/server";
import { links } from "@/lib/links";
import { hasPerm } from "@/lib/perms/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "財務系統", robots: { index: false, follow: false } };

/**
 * 財務系統（第 1 步：Phil 的財務系統原樣接進來，見 docs/FINANCE.md）。
 *
 * 這一頁只是外框：驗權限，然後把他的畫面放在同一個網站的 iframe 裡。
 * 他的程式檔、資料、附件都由 /api/finance/* 送，每一支各自再驗一次登入與權限。
 * 沒有 mod.finance 的人打網址是 404，不透露有這一頁。
 */
export default async function FinancePage() {
  const actor = await tryGetActor();
  if (!actor) redirect("/login?next=/finance");
  if (!(await hasPerm(actor, FINANCE_PERM))) notFound();

  const ready = await checkFinanceReady(FINANCE_APP_VERSION);

  return (
    <div className="mx-auto max-w-[1500px]">
      <header className="mb-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h1 className="text-2xl font-bold">財務系統</h1>
        <p className="text-sm text-muted-foreground">
          第一版：先把原本的財務系統原樣接進來，資料存在裕民系統裡，用同一組帳號登入。
        </p>
      </header>

      {!ready.tables ? (
        <NextStepHint tone="warning" title="財務系統的資料表還沒建立">
          這個環境還沒有套用財務系統的資料庫設定（migration-2.49），請通知系統管理者。
        </NextStepHint>
      ) : !ready.app ? (
        <NextStepHint tone="warning" title="財務系統的畫面還沒放上來">
          這個環境還沒有上傳財務系統的程式檔（版本 {FINANCE_APP_VERSION}），請通知系統管理者。
        </NextStepHint>
      ) : (
        <iframe
          src={links.financeApp(FINANCE_APP_VERSION)}
          title="財務系統"
          className="block h-[calc(100dvh-15rem)] min-h-[32rem] w-full rounded-md border border-border bg-surface md:h-[calc(100dvh-13.5rem)]"
        />
      )}
    </div>
  );
}
