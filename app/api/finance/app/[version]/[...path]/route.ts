import {
  FINANCE_ADAPTER_PATH,
  FINANCE_APP_STORAGE_FILE,
  isFinanceVersion,
  resolveFinanceAppFile,
} from "@/lib/finance/config";
import { createHash } from "node:crypto";
import { financeGate, loadFinanceAppFile } from "@/lib/finance/server";
import { loadFinanceCaseNames } from "@/lib/finance/site-data";
import { applySiteCases } from "@/lib/finance/site-link";
import { applyFinanceTheme, FINANCE_EMBED_PARAM } from "@/lib/finance/theme";

/**
 * Phil 的財務系統程式檔(index.html / style.css / app.js / lib/*)。
 *
 * 這些檔不在 repo 裡(repo 是公開的),放在測試站的 private bucket「finance-app/<版本>/」,
 * 驗過登入與 mod.finance 之後才由這裡送出去。bucket 裡的檔案是他給的原檔,一個字不改;送出去的時候有兩個例外:
 *   1. storage.js:他的 index.html 會載入它,我們回的是自己寫的轉接層(public/finance-adapter.js)
 *   2. index.html:在 <head> 最後多放一段樣式,把顏色換成裕民的;嵌在 /finance 頁面裡時(網址帶 ?embed=1)
 *      再收掉他自己的分頁列 — 分頁搬到網站上面那一排了(lib/finance/theme.ts)
 *   3. app.js:開頭寫死的案場清單(兩行)換成案件總覽的案件(lib/finance/site-link.ts 的 applySiteCases)。
 *      找不到那兩行或讀不到案件時原樣送出
 *
 * 入口是沒有副檔名的 …/index(proxy 不處理 .html 結尾的網址,帶副檔名就驗不到登入)。
 * 網址在 /api/ 底下:不進使用足跡。next.config.ts 只對這一段放寬成可以被本站的頁面嵌入。
 */
export const dynamic = "force-dynamic";

function notFound(): Response {
  return new Response("Not Found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(
  request: Request,
  ctx: { params: Promise<{ version: string; path: string[] }> },
) {
  const gate = await financeGate();
  if (!gate.ok) {
    // 沒登入的人通常已經被 proxy 導去登入頁;走到這裡的一律當作沒有這個網址
    return notFound();
  }
  const { version, path } = await ctx.params;
  if (!isFinanceVersion(version)) return notFound();

  if (path.length === 1 && path[0] === FINANCE_APP_STORAGE_FILE) {
    // 轉接層是我們自己的程式,跟著網站一起部署;每次都重新確認有沒有新版
    return new Response(null, {
      status: 307,
      headers: { Location: new URL(FINANCE_ADAPTER_PATH, request.url).pathname, "Cache-Control": "no-store" },
    });
  }

  const target = resolveFinanceAppFile(path);
  if (!target) return notFound();
  const found = await loadFinanceAppFile(version, target.file);
  if (!found) return notFound();

  const isEntry = target.file === "index.html";
  const headers: Record<string, string> = {
    "Content-Type": target.contentType,
    // 入口每次重新拿。其他檔瀏覽器可以留著,但每次用之前都要回來這裡問一聲(no-cache)—
    // 會先驗過登入與權限才回「沒變」。不這樣做的話,同一台電腦上換一個沒有權限的人登入,
    // 瀏覽器會直接把上一個人留下的檔案給他(2026-12-13 實測到)。
    "Cache-Control": isEntry ? "no-store" : "private, no-cache",
    "X-Content-Type-Options": "nosniff",
  };
  if (target.file === "app.js") {
    // 案件清單會變(開新案、改名、結案),所以指紋要用換過之後的內容算
    const js = applySiteCases(new TextDecoder("utf-8").decode(found.body), await loadFinanceCaseNames());
    const etag = `"${createHash("sha256").update(js).digest("base64url").slice(0, 27)}"`;
    headers.ETag = etag;
    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(js, { status: 200, headers });
  }
  if (!isEntry) {
    headers.ETag = found.etag;
    if (request.headers.get("if-none-match") === found.etag) {
      return new Response(null, { status: 304, headers });
    }
  }
  if (isEntry) {
    const embed = new URL(request.url).searchParams.get(FINANCE_EMBED_PARAM) === "1";
    const html = applyFinanceTheme(new TextDecoder("utf-8").decode(found.body), { embed });
    return new Response(html, { status: 200, headers });
  }
  return new Response(found.body, { status: 200, headers });
}
