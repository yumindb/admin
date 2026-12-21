import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { NextStepHint } from "@/components/next-step-hint";
import { tryGetActor } from "@/lib/auth/require-role";
import { FINANCE_APP_VERSION, FINANCE_PERM } from "@/lib/finance/config";
import { checkFinanceReady, loadFinanceAppFile } from "@/lib/finance/server";
import { parseFinanceNav } from "@/lib/finance/theme";
import { links } from "@/lib/links";
import { hasPerm } from "@/lib/perms/server";
import { FinanceFrame } from "./finance-frame";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "財務系統", robots: { index: false, follow: false } };

/**
 * 財務系統（第 1 步：Phil 的財務系統原樣接進來，見 docs/FINANCE.md）。
 *
 * 這一頁只是外框：驗權限，然後把他的畫面放在同一個網站的 iframe 裡。
 * 他的程式檔、資料、附件都由 /api/finance/* 送，每一支各自再驗一次登入與權限。
 * 沒有 mod.finance 的人打網址是 404，不透露有這一頁。
 *
 * 2026-12-21 介面整合：顏色換成裕民的、他的分頁搬到導覽列第二排（手機在這一頁最上面）、
 * 畫面左右貼齊視窗。他的檔案沒有動 — 樣式是送出去時加的（lib/finance/theme.ts），
 * 分頁怎麼對起來在 finance-frame.tsx。
 */
export default async function FinancePage() {
  const actor = await tryGetActor();
  if (!actor) redirect("/login?next=/finance");
  if (!(await hasPerm(actor, FINANCE_PERM))) notFound();

  // 兩個都會讀他的 index.html,同一份有 10 分鐘的記憶體快取,不會抓兩次
  const [ready, index] = await Promise.all([
    checkFinanceReady(FINANCE_APP_VERSION),
    loadFinanceAppFile(FINANCE_APP_VERSION, "index.html"),
  ]);
  // 分頁先從他的 index.html 讀出來,一進頁面上面那一排就有;畫面載入後以他實際畫的為準
  const initialTabs = index ? parseFinanceNav(new TextDecoder("utf-8").decode(index.body)) : [];

  return (
    <>
      {/* 往上收一點(md 以上):這一頁上面多一排分頁,筆電螢幕矮,把高度留給下面的畫面 */}
      <div className="mx-auto max-w-[1500px] md:-mt-4">
        <header className="mb-3 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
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
        ) : null}
      </div>

      {ready.tables && ready.app && (
        <FinanceFrame
          src={links.financeApp(FINANCE_APP_VERSION, { embed: true })}
          title="財務系統"
          href="/finance"
          initialTabs={initialTabs}
        />
      )}
    </>
  );
}
