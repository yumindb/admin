import { isFinanceAssetId } from "@/lib/finance/config";
import {
  FinanceNotReadyError,
  commitFinanceUpload,
  deleteFinanceAsset,
  financeDenied,
  financeGate,
  financeJson,
  isSameOrigin,
  signFinanceUpload,
} from "@/lib/finance/server";

/**
 * 財務系統的附件(請款單、發票照片、合約 PDF)。
 *
 * POST { action: "sign", type, size }  → { id, uploadUrl }   登記 + 一次性上傳網址(瀏覽器直接傳給 Storage)
 * POST { action: "commit", id }        → { id, sizeBytes, contentType }  傳完回來確認
 * POST { action: "delete", id }        → { deleted: true }   移除(只做標記)
 *
 * 讀取走 /api/finance/file/<id>。
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const gate = await financeGate();
  if (!gate.ok) return financeDenied(gate.status);
  if (!isSameOrigin(request)) return financeJson({ code: "invalid_request" }, 400);

  let body: Record<string, unknown>;
  try {
    const text = await request.text();
    if (text.length > 2000) return financeJson({ code: "invalid_request" }, 400);
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return financeJson({ code: "invalid_request" }, 400);
  }
  if (!body || typeof body !== "object") return financeJson({ code: "invalid_request" }, 400);

  try {
    if (body.action === "sign") {
      if (typeof body.type !== "string" || typeof body.size !== "number") {
        return financeJson({ code: "invalid_request" }, 400);
      }
      const r = await signFinanceUpload({
        contentType: body.type,
        sizeBytes: body.size,
        actorId: gate.actor.id,
      });
      if (!r.ok) return financeJson({ code: r.code }, 400);
      return financeJson({ id: r.id, uploadUrl: r.uploadUrl });
    }

    if (typeof body.id !== "string" || !isFinanceAssetId(body.id)) {
      return financeJson({ code: "invalid_request" }, 400);
    }
    if (body.action === "commit") {
      const r = await commitFinanceUpload(body.id);
      // 檔案沒有真的傳上去也回 400(404 留給「沒有權限」)
      if (!r.ok) return financeJson({ code: r.code === "not_found" ? "upload_missing" : r.code }, 400);
      return financeJson({ id: r.id, sizeBytes: r.sizeBytes, contentType: r.contentType });
    }
    if (body.action === "delete") {
      await deleteFinanceAsset(body.id);
      return financeJson({ deleted: true });
    }
    return financeJson({ code: "invalid_request" }, 400);
  } catch (e) {
    if (e instanceof FinanceNotReadyError) return financeJson({ code: "not_ready" }, 503);
    console.error("[finance] 附件處理失敗", e);
    return financeJson({ code: "unavailable" }, 500);
  }
}
