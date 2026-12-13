import { FINANCE_DOC_MAX_BYTES, parseFinanceDocPath } from "@/lib/finance/config";
import {
  FinanceNotReadyError,
  financeDenied,
  financeGate,
  financeJson,
  isSameOrigin,
  readFinanceSnapshot,
  writeFinanceDoc,
} from "@/lib/finance/server";

/**
 * 財務系統的資料(轉接層 public/finance-adapter.js 在用)。
 *
 * GET  /api/finance/docs            → 全部文件 + 目前的版本號 + 我是誰
 * GET  /api/finance/docs?since=123  → 123 號之後有變動的文件(含「被刪了」)
 * POST /api/finance/docs            → 寫一份文件或刪掉它,帶版本檢查
 *        { op: "set", path: "claims/n1", data: {…}, base: 12 }  /  { op: "delete", path, base }
 *        200 { ok: true, v }             寫進去了
 *        409 { code: "conflict", v, x?, d? }  別人先改過了:什麼都沒寫,附上現在的樣子
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const gate = await financeGate();
  if (!gate.ok) return financeDenied(gate.status);

  const raw = new URL(request.url).searchParams.get("since");
  const since = raw === null ? 0 : Number(raw);
  if (!Number.isSafeInteger(since) || since < 0) return financeJson({ code: "invalid_request" }, 400);

  try {
    const snap = await readFinanceSnapshot(since);
    return financeJson({
      cursor: snap.cursor,
      docs: snap.docs,
      // 第一次讀的時候順便告訴轉接層「我是誰」(他的程式把它記在每一筆的建檔人 / 經手人)
      ...(since === 0 ? { me: { id: gate.actor.id, name: gate.actor.fullName ?? "" } } : {}),
    });
  } catch (e) {
    if (e instanceof FinanceNotReadyError) return financeJson({ code: "not_ready" }, 503);
    console.error("[finance] 讀取失敗", e);
    return financeJson({ code: "unavailable" }, 500);
  }
}

export async function POST(request: Request) {
  const gate = await financeGate();
  if (!gate.ok) return financeDenied(gate.status);
  if (!isSameOrigin(request)) return financeJson({ code: "invalid_request" }, 400);

  const text = await request.text();
  // 位元組數(中文字一個字 3 bytes)
  if (Buffer.byteLength(text, "utf8") > FINANCE_DOC_MAX_BYTES + 2048) {
    return financeJson({ code: "too_large" }, 413);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return financeJson({ code: "invalid_request" }, 400);
  }
  if (!body || typeof body !== "object") return financeJson({ code: "invalid_request" }, 400);
  const { op, path, data, base } = body as Record<string, unknown>;

  const target = parseFinanceDocPath(path);
  if (!target || (op !== "set" && op !== "delete")) return financeJson({ code: "invalid_request" }, 400);
  if (typeof base !== "number" || !Number.isSafeInteger(base) || base < 0) {
    return financeJson({ code: "invalid_request" }, 400);
  }
  const remove = op === "delete";
  if (!remove && (!data || typeof data !== "object" || Array.isArray(data))) {
    return financeJson({ code: "invalid_request" }, 400);
  }

  try {
    const r = await writeFinanceDoc({
      collection: target.collection,
      docId: target.docId,
      data: remove ? null : (data as Record<string, unknown>),
      base,
      remove,
      actorId: gate.actor.id,
    });
    if (r.ok) return financeJson({ ok: true, v: r.version });
    return financeJson(
      { code: "conflict", v: r.version, ...(r.deleted ? { x: true } : { d: r.data }) },
      409,
    );
  } catch (e) {
    if (e instanceof FinanceNotReadyError) return financeJson({ code: "not_ready" }, 503);
    console.error("[finance] 寫入失敗", e);
    return financeJson({ code: "unavailable" }, 500);
  }
}
