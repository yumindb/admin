import { isFinanceAssetId } from "@/lib/finance/config";
import { financeGate, signFinanceAssetUrl } from "@/lib/finance/server";

/**
 * 財務系統的一個附件。他的程式用同步的 BU(id) 拿網址塞進 <img src> / <a href>,
 * 所以給它的是這個固定網址;真的被打開時才驗權限、換成 5 分鐘有效的下載網址轉過去。
 * 附件最大 20MB,不經過我們的伺服器轉送(Vercel 單次回應上限約 4.5MB)。
 */
export const dynamic = "force-dynamic";

function notFound(): Response {
  return new Response("Not Found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await financeGate();
  if (!gate.ok) return notFound();
  const { id } = await ctx.params;
  if (!isFinanceAssetId(id)) return notFound();
  const url = await signFinanceAssetUrl(id);
  if (!url) return notFound();
  return new Response(null, {
    status: 302,
    // 不讓瀏覽器記住這個轉址:記住的話,同一台電腦上換一個沒有權限的人登入,
    // 兩分鐘內還打得開上一個人看過的附件(2026-12-13 實測到)。每次都回來這裡驗權限。
    headers: { Location: url, "Cache-Control": "no-store" },
  });
}
