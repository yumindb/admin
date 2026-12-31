import { createHash, randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { tryGetActor, type Actor } from "@/lib/auth/require-role";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { hasPerm } from "@/lib/perms/server";
import { createServiceClient } from "@/lib/supabase/server";
import {
  BID_APP_BUCKET,
  BID_DOC_MAX_BYTES,
  BID_FILE_BUCKET,
  BID_FILE_MAX_BYTES,
  BID_PERM,
  isBidBlobId,
  type BidStore,
} from "./config";
import {
  CASE_SUMMARY_COLUMNS,
  caseSummaryKey,
  extractBidCase,
  extractPriceTable,
  type RawCase,
  type RawPriceTable,
} from "./extract";

/**
 * 投標估價系統的伺服器端(只給 /api/bid/* 與 /bid 頁面用)。
 *
 * 規矩(同財務 lib/finance/server.ts):
 *   - 每一支路由第一件事都是 bidGate():沒登入 401、沒有 mod.bid 一律 404。
 *   - 資料表與 bucket 一般登入者碰不到(RLS 開著、沒有 policy),這裡一律用 service role,
 *     所以**先過 bidGate() 才能呼叫這個檔裡的其他函式**。
 *   - 正本只經過 bid_write()(帶版本檢查);查詢庫只經過 bid_replace_case() / bid_replace_prices()。
 */

export type BidGate = { ok: true; actor: Actor } | { ok: false; status: 401 | 404 };

export async function bidGate(): Promise<BidGate> {
  const actor = await tryGetActor();
  if (!actor) return { ok: false, status: 401 };
  if (!(await hasPerm(actor, BID_PERM))) return { ok: false, status: 404 };
  return { ok: true, actor };
}

export function bidJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * 大的 JSON(一個投標案好幾 MB、價格表)壓縮後再送:Vercel 單次回應上限約 4.5MB,
 * 壓縮後大概剩十分之一。瀏覽器看到 Content-Encoding: gzip 會自己解開。
 */
export function bidGzipJson(body: unknown, status = 200): Response {
  const buf = gzipSync(Buffer.from(JSON.stringify(body), "utf8"));
  return new Response(new Uint8Array(buf), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Encoding": "gzip",
      "Cache-Control": "no-store",
    },
  });
}

export function bidDenied(status: 401 | 404): Response {
  return bidJson({ code: status === 401 ? "unauthenticated" : "not_found" }, status);
}

/** 會改資料的請求只收從本站頁面發出來的(同財務) */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * 轉接層送來的寫入:body 是 gzip 壓縮過的 JSON(Vercel 單次請求上限約 4.5MB,
 * 一個大的投標案沒壓縮會超過)。解開後超過上限一律拒絕。
 */
export async function readGzipJson(request: Request): Promise<unknown | "too_large" | null> {
  const buf = Buffer.from(await request.arrayBuffer());
  let text: string;
  try {
    const raw = request.headers.get("x-bid-encoding") === "gzip" ? gunzipSync(buf, { maxOutputLength: BID_DOC_MAX_BYTES + 4096 }) : buf;
    if (raw.length > BID_DOC_MAX_BYTES + 4096) return "too_large";
    text = raw.toString("utf8");
  } catch (e) {
    if (e instanceof RangeError || (e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") return "too_large";
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** migration-2.52 還沒套的環境 */
function isNotReady(error: { code?: string } | null): boolean {
  if (!error) return false;
  return ["PGRST202", "PGRST205", "42883", "42P01"].includes(error.code ?? "");
}

export class BidNotReadyError extends Error {
  constructor() {
    super("投標估價的資料表還沒建立（migration-2.52 沒跑）");
  }
}

/* ------------------------------------------------------------------ */
/* 正本                                                                */
/* ------------------------------------------------------------------ */

export type BidIndexRow = { s: BidStore; k: string; v: number };

/** 開頁時先拿清單(哪些投標案、各是第幾版),內容再一筆一筆拿(一次全拿會超過回應上限) */
export async function readBidIndex(): Promise<BidIndexRow[]> {
  const db = createServiceClient();
  const { data, error } = await fetchAllRows<{ store: BidStore; key: string; version: number }>((from, to) =>
    db
      .from("bid_raw")
      .select("store, key, version")
      .eq("deleted", false)
      .order("store")
      .order("key")
      .range(from, to),
  );
  if (error) {
    if (isNotReady(error as { code?: string })) throw new BidNotReadyError();
    throw new Error(`讀取投標估價資料失敗：${error.message}`);
  }
  return data.map((r) => ({ s: r.store, k: r.key, v: Number(r.version) }));
}

export async function readBidItem(
  store: BidStore,
  key: string,
): Promise<{ v: number; d: unknown } | null> {
  const db = createServiceClient();
  const { data, error } = await db
    .from("bid_raw")
    .select("version, data")
    .eq("store", store)
    .eq("key", key)
    .eq("deleted", false)
    .maybeSingle();
  if (error) {
    if (isNotReady(error)) throw new BidNotReadyError();
    throw new Error(`讀取投標估價資料失敗：${error.message}`);
  }
  return data ? { v: Number(data.version), d: data.data } : null;
}

export type BidWriteResult = {
  ok: boolean;
  version: number;
  deleted: boolean;
  updatedAt?: string;
  updatedBy?: string | null;
};

export async function writeBidItem(input: {
  store: BidStore;
  key: string;
  data: unknown;
  base: number;
  remove: boolean;
  force: boolean;
  actorId: string;
}): Promise<BidWriteResult> {
  const db = createServiceClient();
  const { data, error } = await db.rpc("bid_write", {
    p_store: input.store,
    p_key: input.key,
    p_data: input.remove ? null : input.data,
    p_base: input.base,
    p_delete: input.remove,
    p_actor: input.actorId,
    p_force: input.force,
  });
  if (error) {
    if (isNotReady(error)) throw new BidNotReadyError();
    throw new Error(`寫入投標估價資料失敗：${error.message}`);
  }
  const r = data as { ok?: boolean; version?: number; deleted?: boolean; updated_at?: string; updated_by?: string | null };
  return {
    ok: r.ok === true,
    version: Number(r.version ?? 0),
    deleted: r.deleted === true,
    updatedAt: r.updated_at,
    updatedBy: r.updated_by ?? null,
  };
}

export async function loadUserName(id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const db = createServiceClient();
  const { data } = await db.from("profiles").select("full_name").eq("id", id).maybeSingle();
  return (data?.full_name as string | undefined) ?? null;
}

/* ------------------------------------------------------------------ */
/* 查詢用資料庫:拆表                                                    */
/* ------------------------------------------------------------------ */

/** 平常的存檔最多隔多久拆一次(重要的變動不等,見 extract.ts 的 caseSummaryKey) */
export const BID_EXTRACT_THROTTLE_MS = 60_000;

/** 得標的案號對到裕民的案件(cases.code);對不到或對到不只一個 → null */
async function findCaseId(caseNo: string | null): Promise<string | null> {
  if (!caseNo) return null;
  const db = createServiceClient();
  const { data } = await db.from("cases").select("id").eq("code", caseNo).limit(2);
  return data && data.length === 1 ? (data[0].id as string) : null;
}

/**
 * 存檔之後(用 after(),不拖慢存檔):要不要馬上更新查詢庫。
 * 剛存進去的內容就在手上,直接拆;重要變動、從沒拆過、上次拆超過一分鐘 → 換掉。
 * 其他的留著「有變動」標記(bid_raw.extracted_version ≠ version),等下一次存檔、開頁或查詢時再拆。
 */
export async function extractAfterWrite(input: {
  store: BidStore;
  key: string;
  version: number;
  data: unknown;
  deleted: boolean;
  now?: number;
}): Promise<"extracted" | "deferred" | "skipped"> {
  const db = createServiceClient();
  if (input.store === "kv") {
    if (input.key !== "price") return "skipped";
    // 價格表一整份讀進來才存一次,直接拆
    const rows = input.deleted ? null : extractPriceTable(input.data as RawPriceTable);
    const { error } = await db.rpc("bid_replace_prices", { p_raw_version: input.version, p_rows: rows });
    if (error) throw new Error(`拆價格表失敗：${error.message}`);
    return "extracted";
  }
  if (input.deleted) {
    const { error } = await db.rpc("bid_replace_case", { p_bid_id: input.key, p_raw_version: input.version, p_rows: null });
    if (error) throw new Error(`拆表失敗：${error.message}`);
    return "extracted";
  }
  const rows = extractBidCase(input.key, input.data as RawCase);
  const [{ data: prevRow }, state] = await Promise.all([
    db.from("bid_cases").select(CASE_SUMMARY_COLUMNS).eq("bid_id", input.key).maybeSingle(),
    readExtractState("cases", input.key),
  ]);
  const last = state?.extractedAt ? Date.parse(state.extractedAt) : NaN;
  const due =
    !prevRow ||
    !Number.isFinite(last) ||
    (input.now ?? Date.now()) - last >= BID_EXTRACT_THROTTLE_MS ||
    caseSummaryKey(prevRow as Record<string, unknown>) !== caseSummaryKey(rows.case);
  if (!due) return "deferred";
  const caseId = await findCaseId(rows.case.case_no);
  const { error } = await db.rpc("bid_replace_case", {
    p_bid_id: input.key,
    p_raw_version: input.version,
    p_rows: { ...rows, case: { ...rows.case, case_id: caseId } },
  });
  if (error) throw new Error(`拆表失敗：${error.message}`);
  return "extracted";
}

/** 讀一筆正本的拆表狀態(不讀內容) */
export async function readExtractState(
  store: BidStore,
  key: string,
): Promise<{ version: number; extractedVersion: number | null; extractedAt: string | null } | null> {
  const db = createServiceClient();
  const { data } = await db
    .from("bid_raw")
    .select("version, extracted_version, extracted_at")
    .eq("store", store)
    .eq("key", key)
    .maybeSingle();
  if (!data) return null;
  return {
    version: Number(data.version),
    extractedVersion: data.extracted_version == null ? null : Number(data.extracted_version),
    extractedAt: (data.extracted_at as string | null) ?? null,
  };
}

/** 拆一個投標案(讀正本最新的內容 → 拆 → 整批換掉)。已刪除的 → 查詢庫拿掉 */
export async function extractCaseNow(bidId: string): Promise<void> {
  const db = createServiceClient();
  const { data: raw, error } = await db
    .from("bid_raw")
    .select("version, deleted, data")
    .eq("store", "cases")
    .eq("key", bidId)
    .maybeSingle();
  if (error) throw new Error(`讀取投標案失敗：${error.message}`);
  if (!raw) return;
  const version = Number(raw.version);
  if (raw.deleted) {
    const { error: e } = await db.rpc("bid_replace_case", { p_bid_id: bidId, p_raw_version: version, p_rows: null });
    if (e) throw new Error(`拆表失敗：${e.message}`);
    return;
  }
  const rows = extractBidCase(bidId, raw.data as RawCase);
  const caseId = await findCaseId(rows.case.case_no);
  const { error: e } = await db.rpc("bid_replace_case", {
    p_bid_id: bidId,
    p_raw_version: version,
    p_rows: { ...rows, case: { ...rows.case, case_id: caseId } },
  });
  if (e) throw new Error(`拆表失敗：${e.message}`);
}

/** 拆材料價格表 */
export async function extractPricesNow(): Promise<void> {
  const db = createServiceClient();
  const { data: raw, error } = await db
    .from("bid_raw")
    .select("version, deleted, data")
    .eq("store", "kv")
    .eq("key", "price")
    .maybeSingle();
  if (error) throw new Error(`讀取價格表失敗：${error.message}`);
  if (!raw) return;
  const rows = raw.deleted ? null : extractPriceTable(raw.data as RawPriceTable);
  const { error: e } = await db.rpc("bid_replace_prices", { p_raw_version: Number(raw.version), p_rows: rows });
  if (e) throw new Error(`拆價格表失敗：${e.message}`);
}

/**
 * 把所有「有變動還沒拆」的都拆完。查詢庫的使用者(之後的查詢畫面、AI 工具)查之前先呼叫這個,
 * 查到的就一定是最新的。開 /bid 頁面時也會在背景跑一次。回傳拆了幾筆。
 */
export async function refreshBidQuery(): Promise<number> {
  const db = createServiceClient();
  const { data, error } = await fetchAllRows<{
    store: string;
    key: string;
    version: number;
    extracted_version: number | null;
  }>((from, to) =>
    db
      .from("bid_raw")
      .select("store, key, version, extracted_version")
      .order("store")
      .order("key")
      .range(from, to),
  );
  if (error) {
    if (isNotReady(error as { code?: string })) return 0;
    throw new Error(`讀取拆表狀態失敗：${error.message}`);
  }
  let n = 0;
  for (const r of data) {
    if (r.extracted_version != null && Number(r.extracted_version) === Number(r.version)) continue;
    if (r.store === "cases") {
      await extractCaseNow(r.key);
      n++;
    } else if (r.store === "kv" && r.key === "price") {
      await extractPricesNow();
      n++;
    }
  }
  return n;
}

/* ------------------------------------------------------------------ */
/* 程式檔(bid-app bucket)                                             */
/* ------------------------------------------------------------------ */

type CachedFile = { body: Uint8Array<ArrayBuffer>; etag: string; at: number };
const APP_FILE_TTL_MS = 10 * 60_000;
const appFileCache = new Map<string, CachedFile>();

export async function loadBidAppFile(
  version: string,
  file: string,
): Promise<{ body: Uint8Array<ArrayBuffer>; etag: string } | null> {
  const key = `${version}/${file}`;
  const hit = appFileCache.get(key);
  if (hit && Date.now() - hit.at < APP_FILE_TTL_MS) return { body: hit.body, etag: hit.etag };
  const db = createServiceClient();
  const { data, error } = await db.storage.from(BID_APP_BUCKET).download(key);
  if (error || !data) return null;
  const body = new Uint8Array(await data.arrayBuffer());
  const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
  appFileCache.set(key, { body, etag, at: Date.now() });
  return { body, etag };
}

export async function checkBidReady(version: string): Promise<{ tables: boolean; app: boolean }> {
  const db = createServiceClient();
  const [{ error }, index] = await Promise.all([
    db.from("bid_raw").select("version", { head: true, count: "exact" }).limit(1),
    loadBidAppFile(version, "index.html"),
  ]);
  return { tables: !error, app: index !== null };
}

/* ------------------------------------------------------------------ */
/* 上傳的檔案(標單 Excel、合約)                                         */
/* ------------------------------------------------------------------ */

export type BidFileError = "invalid_request" | "too_large" | "not_found";

function newBlobId(): string {
  let rand = "";
  for (const b of randomBytes(10)) rand += (b % 36).toString(36);
  return `b${Date.now().toString(36)}${rand}`;
}

/** 檔名只留安全的字(存進 Storage 的路徑用 id,檔名另外記) */
function cleanFileName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const s = name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  return s || null;
}

/** 第一步:登記,拿一個只能上傳這一個檔的一次性網址(瀏覽器直接傳給 Storage,不經過我們的伺服器) */
export async function signBidUpload(input: {
  /** 匯入單機版資料時沿用原本的檔案 id(他的案件資料裡記的是這個) */
  wantedId?: unknown;
  fileName: unknown;
  contentType: unknown;
  sizeBytes: unknown;
  actorId: string;
}): Promise<{ ok: true; id: string; uploadUrl: string } | { ok: false; code: BidFileError }> {
  const size = Number(input.sizeBytes);
  if (!Number.isFinite(size) || size <= 0) return { ok: false, code: "invalid_request" };
  if (size > BID_FILE_MAX_BYTES) return { ok: false, code: "too_large" };
  const contentType =
    typeof input.contentType === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(input.contentType)
      ? input.contentType
      : "application/octet-stream";

  const db = createServiceClient();
  let id = newBlobId();
  if (input.wantedId != null) {
    if (typeof input.wantedId !== "string" || !isBidBlobId(input.wantedId)) return { ok: false, code: "invalid_request" };
    const { data: taken } = await db.from("bid_blobs").select("id").eq("id", input.wantedId).maybeSingle();
    // 已經有了(之前匯入過)→ 換一個新的 id 不行,他的資料指的是原本那個;當作重傳,覆蓋不了就回錯
    if (taken) return { ok: false, code: "invalid_request" };
    id = input.wantedId;
  }
  const now = new Date();
  const path = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${id}`;
  const { error } = await db.from("bid_blobs").insert({
    id,
    storage_path: path,
    file_name: cleanFileName(input.fileName),
    content_type: contentType,
    size_bytes: Math.round(size),
    uploaded_by: input.actorId,
  });
  if (error) {
    if (isNotReady(error)) throw new BidNotReadyError();
    throw new Error(`登記檔案失敗：${error.message}`);
  }
  const { data, error: e } = await db.storage.from(BID_FILE_BUCKET).createSignedUploadUrl(path);
  if (e || !data) throw new Error(`取得上傳網址失敗：${e?.message ?? "沒有回應"}`);
  return { ok: true, id, uploadUrl: data.signedUrl };
}

/** 第二步:傳完回來確認。伺服器自己看檔案在不在、多大,不信瀏覽器報的 */
export async function commitBidUpload(
  id: string,
): Promise<{ ok: true; id: string; sizeBytes: number } | { ok: false; code: BidFileError }> {
  const db = createServiceClient();
  const { data: row, error } = await db
    .from("bid_blobs")
    .select("storage_path, deleted_at")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`讀取檔案登記失敗：${error.message}`);
  if (!row || row.deleted_at) return { ok: false, code: "not_found" };
  const { data: info, error: infoError } = await db.storage.from(BID_FILE_BUCKET).info(row.storage_path as string);
  if (infoError || !info) return { ok: false, code: "not_found" };
  const sizeBytes = Number(info.size ?? 0);
  if (!(sizeBytes > 0)) return { ok: false, code: "invalid_request" };
  if (sizeBytes > BID_FILE_MAX_BYTES) return { ok: false, code: "too_large" };
  const { error: e } = await db
    .from("bid_blobs")
    .update({ committed_at: new Date().toISOString(), size_bytes: sizeBytes })
    .eq("id", id);
  if (e) throw new Error(`更新檔案登記失敗：${e.message}`);
  return { ok: true, id, sizeBytes };
}

/** 他的程式移除檔案(換標單、換合約):只標記,檔案先留著 */
export async function deleteBidBlob(id: string): Promise<void> {
  const db = createServiceClient();
  const { error } = await db
    .from("bid_blobs")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", id)
    .is("deleted_at", null);
  if (error) throw new Error(`移除檔案失敗：${error.message}`);
}

/** 檔案不經過我們的伺服器(Vercel 單次回應上限約 4.5MB):換成 5 分鐘有效的下載網址 */
export async function signBidBlobUrl(id: string): Promise<string | null> {
  const db = createServiceClient();
  const { data: row, error } = await db
    .from("bid_blobs")
    .select("storage_path, committed_at, deleted_at")
    .eq("id", id)
    .maybeSingle();
  if (error || !row || !row.committed_at || row.deleted_at) return null;
  const { data, error: e } = await db.storage.from(BID_FILE_BUCKET).createSignedUrl(row.storage_path as string, 300);
  if (e || !data) return null;
  return data.signedUrl;
}

/** 全部傳完、沒移除的檔案 id(「匯出全部資料」用) */
export async function listBidBlobIds(): Promise<string[]> {
  const db = createServiceClient();
  const { data, error } = await fetchAllRows<{ id: string }>((from, to) =>
    db
      .from("bid_blobs")
      .select("id")
      .not("committed_at", "is", null)
      .is("deleted_at", null)
      .order("created_at")
      .order("id")
      .range(from, to),
  );
  if (error) throw new Error(`讀取檔案清單失敗：${error.message}`);
  return data.map((r) => r.id);
}
