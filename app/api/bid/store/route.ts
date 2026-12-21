import { after } from "next/server";
import { BID_FORCE_KV, isBidKey } from "@/lib/bid/config";
import {
  BidNotReadyError,
  bidDenied,
  bidGate,
  bidGzipJson,
  bidJson,
  extractAfterWrite,
  isSameOrigin,
  loadUserName,
  readBidIndex,
  readBidItem,
  readGzipJson,
  refreshBidQuery,
  writeBidItem,
} from "@/lib/bid/server";

/**
 * 投標估價系統的資料(轉接層 public/bid-adapter.js 在用)。
 *
 * GET  /api/bid/store              → 有哪些投標案與共用設定、各是第幾版(不含內容)+ 我是誰
 * GET  /api/bid/store?s=cases&k=…  → 一筆的內容(壓縮後送;一個投標案可能好幾 MB)
 * POST /api/bid/store              → 寫一筆或刪掉它,帶版本檢查。body 是 gzip 壓縮過的 JSON(X-Bid-Encoding: gzip)
 *        { op: "set", s: "cases", k: "BID-11512-001", d: {…}, base: 12 }  /  { op: "delete", s, k, base }
 *        { …, force: true } 只收價格表、以前的報價(整份重讀的資料,後存的贏)
 *        200 { ok: true, v }                 寫進去了
 *        409 { code: "conflict", v, x?, by? } 別人先改過了:什麼都沒寫
 *
 * 寫進去之後,在回應送完之後(after)更新查詢用資料庫(見 lib/bid/server.ts 的 extractAfterWrite)。
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const gate = await bidGate();
  if (!gate.ok) return bidDenied(gate.status);

  const params = new URL(request.url).searchParams;
  const s = params.get("s");
  const k = params.get("k");
  try {
    if (s === null && k === null) {
      const items = await readBidIndex();
      // 開頁的時候順便把還沒拆的補拆(回應送完才做)
      after(async () => {
        try {
          await refreshBidQuery();
        } catch (e) {
          console.error("[bid] 補拆失敗", e);
        }
      });
      return bidJson({ items, me: { id: gate.actor.id, name: gate.actor.fullName ?? "" } });
    }
    if (!isBidKey(s, k)) return bidJson({ code: "invalid_request" }, 400);
    const item = await readBidItem(s, k as string);
    if (!item) return bidJson({ missing: true });
    return bidGzipJson({ v: item.v, d: item.d });
  } catch (e) {
    if (e instanceof BidNotReadyError) return bidJson({ code: "not_ready" }, 503);
    console.error("[bid] 讀取失敗", e);
    return bidJson({ code: "unavailable" }, 500);
  }
}

export async function POST(request: Request) {
  const gate = await bidGate();
  if (!gate.ok) return bidDenied(gate.status);
  if (!isSameOrigin(request)) return bidJson({ code: "invalid_request" }, 400);

  const body = await readGzipJson(request);
  if (body === "too_large") return bidJson({ code: "too_large" }, 413);
  if (!body || typeof body !== "object" || Array.isArray(body)) return bidJson({ code: "invalid_request" }, 400);
  const { op, s, k, d, base, force } = body as Record<string, unknown>;

  if (!isBidKey(s, k) || (op !== "set" && op !== "delete")) return bidJson({ code: "invalid_request" }, 400);
  const key = k as string;
  if (typeof base !== "number" || !Number.isSafeInteger(base) || base < 0) {
    return bidJson({ code: "invalid_request" }, 400);
  }
  const remove = op === "delete";
  if (!remove && (d === null || d === undefined || typeof d !== "object")) {
    return bidJson({ code: "invalid_request" }, 400);
  }
  // 版本檢查只有「整份重讀」的那兩份可以跳過;投標案的 id 要跟內容裡的一致
  const forced = force === true && s === "kv" && BID_FORCE_KV.has(key);
  if (force === true && !forced) return bidJson({ code: "invalid_request" }, 400);
  if (!remove && s === "cases") {
    const id = (d as { id?: unknown }).id;
    if (id !== undefined && id !== key) return bidJson({ code: "invalid_request" }, 400);
  }

  try {
    const r = await writeBidItem({ store: s, key, data: d, base, remove, force: forced, actorId: gate.actor.id });
    if (!r.ok) {
      const by = r.updatedBy && r.updatedBy !== gate.actor.id ? await loadUserName(r.updatedBy) : null;
      return bidJson({ code: "conflict", v: r.version, ...(r.deleted ? { x: true } : {}), ...(by ? { by } : {}) }, 409);
    }
    after(async () => {
      try {
        await extractAfterWrite({ store: s, key, version: r.version, data: d, deleted: remove });
      } catch (e) {
        // 拆失敗不影響存檔:正本已經存進去了,下次開頁或查詢時會再拆
        console.error("[bid] 拆表失敗", e);
      }
    });
    return bidJson({ ok: true, v: r.version });
  } catch (e) {
    if (e instanceof BidNotReadyError) return bidJson({ code: "not_ready" }, 503);
    console.error("[bid] 寫入失敗", e);
    return bidJson({ code: "unavailable" }, 500);
  }
}
