import { isBidVersion, resolveBidAppFile } from "@/lib/bid/config";
import { bidGate, loadBidAppFile } from "@/lib/bid/server";

/**
 * 投標估價系統的程式檔(index.html、xlsx.js)。
 *
 * 這些檔不在 repo 裡(repo 是公開的,他的程式裡有公司全名、統編、經銷商名稱),
 * 放在 private bucket「bid-app/<版本>/」,驗過登入與 mod.bid 之後才由這裡送出去。
 * 上傳的是交接包 repo 的 yumin 分支組出來的檔(scripts/bid-upload-app.mjs),儲存層已換成
 * public/bid-adapter.js。
 *
 * 入口是沒有副檔名的 …/index(proxy 不處理 .html 結尾的網址)。next.config.ts 只對這一段放寬成可以被本站嵌入。
 */
export const dynamic = "force-dynamic";

function notFound(): Response {
  return new Response("Not Found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request, ctx: { params: Promise<{ version: string; path: string[] }> }) {
  const gate = await bidGate();
  if (!gate.ok) return notFound();
  const { version, path } = await ctx.params;
  if (!isBidVersion(version)) return notFound();

  const target = resolveBidAppFile(path);
  if (!target) return notFound();
  const found = await loadBidAppFile(version, target.file);
  if (!found) return notFound();

  const isEntry = target.file === "index.html";
  const headers: Record<string, string> = {
    "Content-Type": target.contentType,
    // 入口每次重拿;其他檔每次用之前回來問一聲(驗過權限才回「沒變」),同財務
    "Cache-Control": isEntry ? "no-store" : "private, no-cache",
    "X-Content-Type-Options": "nosniff",
  };
  if (!isEntry) {
    headers.ETag = found.etag;
    if (request.headers.get("if-none-match") === found.etag) {
      return new Response(null, { status: 304, headers });
    }
  }
  return new Response(found.body, { status: 200, headers });
}
