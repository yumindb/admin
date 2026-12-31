import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { NextStepHint } from "@/components/next-step-hint";
import { tryGetActor } from "@/lib/auth/require-role";
import { BID_APP_VERSION, BID_PERM } from "@/lib/bid/config";
import { checkBidReady } from "@/lib/bid/server";
import { links } from "@/lib/links";
import { hasPerm } from "@/lib/perms/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "投標估價", robots: { index: false, follow: false } };

/**
 * 投標估價(第 1 步:Phil 的投標估價系統接進來,見 docs/BID.md)。
 *
 * 這一頁只是外框:驗權限,然後把他的畫面放在同一個網站的 iframe 裡。
 * 程式檔、資料、檔案都由 /api/bid/* 送,每一支各自再驗一次登入與權限。
 * 沒有 mod.bid 的人打網址是 404,不透露有這一頁。
 */
export default async function BidPage() {
  const actor = await tryGetActor();
  if (!actor) redirect("/login?next=/bid");
  if (!(await hasPerm(actor, BID_PERM))) notFound();

  const ready = await checkBidReady(BID_APP_VERSION);

  return (
    <div className="mx-auto max-w-[1500px]">
      <header className="mb-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h1 className="text-2xl font-bold">投標估價</h1>
        <p className="text-sm text-muted-foreground">
          第一版，測試中。圖說、規範放在案件資料夾，不上傳。
        </p>
      </header>

      {!ready.tables ? (
        <NextStepHint tone="warning" title="投標估價的資料表還沒建立">
          這個環境還沒有套用投標估價的資料庫設定（migration-2.52），請通知系統管理者。
        </NextStepHint>
      ) : !ready.app ? (
        <NextStepHint tone="warning" title="投標估價的畫面還沒放上來">
          這個環境還沒有上傳投標估價的程式檔（版本 {BID_APP_VERSION}），請通知系統管理者。
        </NextStepHint>
      ) : (
        <iframe
          src={links.bidApp(BID_APP_VERSION)}
          title="投標估價"
          className="block h-[calc(100dvh-15rem)] min-h-[32rem] w-full rounded-md border border-border bg-surface md:h-[calc(100dvh-13.5rem)]"
        />
      )}
    </div>
  );
}
