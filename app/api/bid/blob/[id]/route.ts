import { isBidBlobId } from "@/lib/bid/config";
import { bidGate, signBidBlobUrl } from "@/lib/bid/server";

/**
 * 投標估價系統的一個檔案(標單 Excel、合約)。驗過權限才換成 5 分鐘有效的下載網址轉過去,
 * 檔案不經過我們的伺服器(Vercel 單次回應上限約 4.5MB)。
 */
export const dynamic = "force-dynamic";

function notFound(): Response {
  return new Response("Not Found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await bidGate();
  if (!gate.ok) return notFound();
  const { id } = await ctx.params;
  if (!isBidBlobId(id)) return notFound();
  const url = await signBidBlobUrl(id);
  if (!url) return notFound();
  // 不讓瀏覽器記住這個轉址(同財務:換一個沒有權限的人登入,不能還打得開上一個人看過的檔)
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
}
