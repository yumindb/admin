import { isBidBlobId } from "@/lib/bid/config";
import {
  BidNotReadyError,
  bidDenied,
  bidGate,
  bidJson,
  commitBidUpload,
  deleteBidBlob,
  isSameOrigin,
  listBidBlobIds,
  signBidUpload,
} from "@/lib/bid/server";

/**
 * 投標估價系統上傳的檔案(標單 Excel、合約)。圖說、規範不在這裡:存在案件資料夾(NAS)。
 *
 * GET  /api/bid/blob                         → 全部檔案的 id(「匯出全部資料」用)
 * POST /api/bid/blob { op: "sign", name, type, size, id? } → { id, uploadUrl }:瀏覽器直接傳給 Storage
 * POST /api/bid/blob { op: "commit", id }    → 伺服器確認檔案真的在,之後才打得開
 * POST /api/bid/blob { op: "delete", id }    → 只標記移除,檔案先留著
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const gate = await bidGate();
  if (!gate.ok) return bidDenied(gate.status);
  try {
    return bidJson({ ids: await listBidBlobIds() });
  } catch (e) {
    console.error("[bid] 讀取檔案清單失敗", e);
    return bidJson({ code: "unavailable" }, 500);
  }
}

export async function POST(request: Request) {
  const gate = await bidGate();
  if (!gate.ok) return bidDenied(gate.status);
  if (!isSameOrigin(request)) return bidJson({ code: "invalid_request" }, 400);

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    return bidJson({ code: "invalid_request" }, 400);
  }

  try {
    if (body.op === "sign") {
      const r = await signBidUpload({
        wantedId: body.id,
        fileName: body.name,
        contentType: body.type,
        sizeBytes: body.size,
        actorId: gate.actor.id,
      });
      if (!r.ok) return bidJson({ code: r.code }, r.code === "too_large" ? 413 : 400);
      return bidJson({ id: r.id, uploadUrl: r.uploadUrl });
    }
    if (typeof body.id !== "string" || !isBidBlobId(body.id)) return bidJson({ code: "invalid_request" }, 400);
    if (body.op === "commit") {
      const r = await commitBidUpload(body.id);
      if (!r.ok) return bidJson({ code: r.code }, r.code === "not_found" ? 404 : r.code === "too_large" ? 413 : 400);
      return bidJson({ ok: true, id: r.id, size: r.sizeBytes });
    }
    if (body.op === "delete") {
      await deleteBidBlob(body.id);
      return bidJson({ ok: true });
    }
    return bidJson({ code: "invalid_request" }, 400);
  } catch (e) {
    if (e instanceof BidNotReadyError) return bidJson({ code: "not_ready" }, 503);
    console.error("[bid] 檔案操作失敗", e);
    return bidJson({ code: "unavailable" }, 500);
  }
}
