import { createHash, randomBytes } from "node:crypto";
import { tryGetActor, type Actor } from "@/lib/auth/require-role";
import { hasPerm } from "@/lib/perms/server";
import { createServiceClient } from "@/lib/supabase/server";
import {
  FINANCE_APP_BUCKET,
  FINANCE_ASSET_BUCKET,
  FINANCE_ASSET_MAX_BYTES,
  FINANCE_ASSET_TYPES,
  FINANCE_PERM,
  type FinanceCollection,
} from "./config";

/**
 * 財務系統第 1 步的伺服器端(只給 /api/finance/* 的路由與 /finance 頁面用)。
 *
 * 規矩:
 *   - 每一支路由第一件事都是 financeGate():沒登入 401、沒有 mod.finance 一律 404(不透露有這個功能)。
 *   - 資料表與 bucket 一般登入者碰不到(RLS 開著、沒有 policy),這裡一律用 service role。
 *     所以**先過 financeGate() 才能呼叫這個檔裡的其他函式**。
 *   - 寫入只走資料庫函式 finance_write()(帶版本檢查,見 docs/migration-2.49.sql)。
 */

export type FinanceGate =
  | { ok: true; actor: Actor }
  | { ok: false; status: 401 | 404 };

export async function financeGate(): Promise<FinanceGate> {
  const actor = await tryGetActor();
  if (!actor) return { ok: false, status: 401 };
  if (!(await hasPerm(actor, FINANCE_PERM))) return { ok: false, status: 404 };
  return { ok: true, actor };
}

/** 路由共用的 JSON 回應;財務資料一律不給任何快取留著 */
export function financeJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/** 沒過 financeGate() 時的回應。code 是給轉接層看的,不是給人看的。 */
export function financeDenied(status: 401 | 404): Response {
  return financeJson({ code: status === 401 ? "unauthenticated" : "not_found" }, status);
}

/**
 * 會改資料的請求只收「從本站的頁面發出來的」:登入 cookie 是 SameSite=Lax,別的網站本來就帶不過來,
 * 這裡再多看一次 Origin(有帶的話一定要是自己)。
 */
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

/** migration-2.49 還沒套的環境:函式或資料表不存在 */
function isNotReady(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    error.code === "42883" ||
    error.code === "42P01"
  );
}

export class FinanceNotReadyError extends Error {
  constructor() {
    super("財務系統的資料表還沒建立(migration-2.49 沒跑)");
  }
}

export type FinanceDocRow =
  | { p: string; v: number; d: Record<string, unknown> }
  | { p: string; v: number; x: true };

export type FinanceSnapshot = { cursor: number; docs: FinanceDocRow[] };

/** since = 0 → 全部(不含已刪除的);since > 0 → 那個版本號之後有變動的(含「被刪了」) */
export async function readFinanceSnapshot(since: number): Promise<FinanceSnapshot> {
  const db = createServiceClient();
  const { data, error } = await db.rpc("finance_snapshot", { p_since: since });
  if (error) {
    if (isNotReady(error)) throw new FinanceNotReadyError();
    throw new Error(`讀取財務資料失敗:${error.message}`);
  }
  const snap = data as FinanceSnapshot | null;
  return { cursor: Number(snap?.cursor ?? 0), docs: snap?.docs ?? [] };
}

export type FinanceWriteResult = {
  ok: boolean;
  version: number;
  deleted: boolean;
  data: Record<string, unknown> | null;
};

/**
 * 寫一份文件(整份覆蓋)或刪掉它。base = 呼叫的人手上那一份的版本號(不存在 = 0)。
 * ok = false 代表版本對不上、什麼都沒改,回傳的是資料庫現在的樣子。
 */
export async function writeFinanceDoc(input: {
  collection: FinanceCollection;
  docId: string;
  data: Record<string, unknown> | null;
  base: number;
  remove: boolean;
  actorId: string;
}): Promise<FinanceWriteResult> {
  const db = createServiceClient();
  const { data, error } = await db.rpc("finance_write", {
    p_collection: input.collection,
    p_doc_id: input.docId,
    p_data: input.remove ? null : input.data,
    p_base: input.base,
    p_delete: input.remove,
    p_actor: input.actorId,
  });
  if (error) {
    if (isNotReady(error)) throw new FinanceNotReadyError();
    throw new Error(`寫入財務資料失敗:${error.message}`);
  }
  const r = data as FinanceWriteResult;
  return {
    ok: r.ok === true,
    version: Number(r.version ?? 0),
    deleted: r.deleted === true,
    data: r.data ?? null,
  };
}

/* ------------------------------------------------------------------ */
/* Phil 的程式檔(finance-app bucket)                                    */
/* ------------------------------------------------------------------ */

type CachedFile = { body: Uint8Array<ArrayBuffer>; etag: string; at: number };
// 同一台伺服器重複被要同一個檔時不用每次回 bucket 拿(xlsx 那個函式庫將近 900KB)。
// 版本在路徑裡,同一個路徑的內容不會變;保留 10 分鐘是為了重新上傳同一版時不用等重新部署。
const APP_FILE_TTL_MS = 10 * 60_000;
const appFileCache = new Map<string, CachedFile>();

/** 找不到 → null */
export async function loadFinanceAppFile(
  version: string,
  file: string,
): Promise<{ body: Uint8Array<ArrayBuffer>; etag: string } | null> {
  const key = `${version}/${file}`;
  const hit = appFileCache.get(key);
  if (hit && Date.now() - hit.at < APP_FILE_TTL_MS) return { body: hit.body, etag: hit.etag };
  const db = createServiceClient();
  const { data, error } = await db.storage.from(FINANCE_APP_BUCKET).download(key);
  if (error || !data) return null;
  const body = new Uint8Array(await data.arrayBuffer());
  // 內容的指紋:瀏覽器每次帶著它回來問「還是這一份嗎」,是就不用重新下載
  const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
  appFileCache.set(key, { body, etag, at: Date.now() });
  return { body, etag };
}

/* ------------------------------------------------------------------ */
/* 附件(finance-assets bucket + finance_assets 登記簿)                  */
/* ------------------------------------------------------------------ */

export type FinanceAssetError = "invalid_request" | "unsupported_type" | "too_large" | "not_found";

/** 附件 id:跟他原本的儲存層同一個樣子(b + 時間 + 亂數),他的程式把它存在文件裡 */
function newAssetId(): string {
  let rand = "";
  for (const b of randomBytes(10)) rand += (b % 36).toString(36);
  return `b${Date.now().toString(36)}${rand}`;
}

/**
 * 第一步:登記一個附件,拿一個「只能上傳這一個檔」的一次性網址。
 * 檔案由瀏覽器直接傳給 Storage,不經過我們的伺服器(Vercel 單次請求上限約 4.5MB,附件可以到 20MB)。
 */
export async function signFinanceUpload(input: {
  contentType: string;
  sizeBytes: number;
  actorId: string;
}): Promise<{ ok: true; id: string; uploadUrl: string } | { ok: false; code: FinanceAssetError }> {
  const ext = FINANCE_ASSET_TYPES[input.contentType];
  if (!ext) return { ok: false, code: "unsupported_type" };
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    return { ok: false, code: "invalid_request" };
  }
  if (input.sizeBytes > FINANCE_ASSET_MAX_BYTES) return { ok: false, code: "too_large" };

  const db = createServiceClient();
  const id = newAssetId();
  const now = new Date();
  const path = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${id}.${ext}`;

  const { error: insertError } = await db.from("finance_assets").insert({
    id,
    storage_path: path,
    content_type: input.contentType,
    size_bytes: Math.round(input.sizeBytes),
    uploaded_by: input.actorId,
  });
  if (insertError) {
    if (isNotReady(insertError)) throw new FinanceNotReadyError();
    throw new Error(`登記附件失敗:${insertError.message}`);
  }

  const { data, error } = await db.storage.from(FINANCE_ASSET_BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw new Error(`取得上傳網址失敗:${error?.message ?? "沒有回應"}`);
  return { ok: true, id, uploadUrl: data.signedUrl };
}

/** 第二步:瀏覽器傳完之後回來確認。伺服器自己去看檔案真的在、大小與類型是多少,不信瀏覽器報的。 */
export async function commitFinanceUpload(
  id: string,
): Promise<
  | { ok: true; id: string; sizeBytes: number; contentType: string }
  | { ok: false; code: FinanceAssetError }
> {
  const db = createServiceClient();
  const { data: row, error } = await db
    .from("finance_assets")
    .select("id, storage_path, content_type, deleted_at")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`讀取附件登記失敗:${error.message}`);
  if (!row || row.deleted_at) return { ok: false, code: "not_found" };

  const { data: info, error: infoError } = await db.storage
    .from(FINANCE_ASSET_BUCKET)
    .info(row.storage_path as string);
  if (infoError || !info) return { ok: false, code: "not_found" };
  const sizeBytes = Number(info.size ?? 0);
  const contentType = String(info.contentType ?? row.content_type);
  if (!FINANCE_ASSET_TYPES[contentType]) return { ok: false, code: "unsupported_type" };
  if (!(sizeBytes > 0)) return { ok: false, code: "invalid_request" };
  if (sizeBytes > FINANCE_ASSET_MAX_BYTES) return { ok: false, code: "too_large" };

  const { error: updateError } = await db
    .from("finance_assets")
    .update({
      committed_at: new Date().toISOString(),
      size_bytes: sizeBytes,
      content_type: contentType,
    })
    .eq("id", id);
  if (updateError) throw new Error(`更新附件登記失敗:${updateError.message}`);
  return { ok: true, id, sizeBytes, contentType };
}

/** 使用者移除附件:只在登記簿標成已移除(之後開不到);檔案本身先留著。 */
export async function deleteFinanceAsset(id: string): Promise<void> {
  const db = createServiceClient();
  const { error } = await db
    .from("finance_assets")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", id)
    .is("deleted_at", null);
  if (error) throw new Error(`移除附件失敗:${error.message}`);
}

/** 附件的短效下載網址(5 分鐘);沒有這個附件、還沒傳完、已移除 → null */
export async function signFinanceAssetUrl(id: string): Promise<string | null> {
  const db = createServiceClient();
  const { data: row, error } = await db
    .from("finance_assets")
    .select("storage_path, committed_at, deleted_at")
    .eq("id", id)
    .maybeSingle();
  if (error || !row || !row.committed_at || row.deleted_at) return null;
  const { data, error: signError } = await db.storage
    .from(FINANCE_ASSET_BUCKET)
    .createSignedUrl(row.storage_path as string, 300);
  if (signError || !data) return null;
  return data.signedUrl;
}

/** 文件裡記的使用者 id → 姓名(畫面上的「建檔:某某」)。只回姓名,其他欄位不帶。 */
export async function loadFinanceUserNames(ids: readonly string[]): Promise<Record<string, string>> {
  const uuids = [...new Set(ids)].filter((id) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  );
  if (uuids.length === 0) return {};
  const db = createServiceClient();
  const { data, error } = await db.from("profiles").select("id, full_name").in("id", uuids.slice(0, 200));
  if (error || !data) return {};
  const out: Record<string, string> = {};
  for (const r of data as { id: string; full_name: string | null }[]) {
    if (r.full_name) out[r.id] = r.full_name;
  }
  return out;
}

/**
 * /finance 頁面打開前先看兩件事:資料表在不在(migration-2.49)、這一版的程式檔傳上去了沒。
 * 少一樣就顯示說明,不要讓使用者對著一個空白框。
 */
export async function checkFinanceReady(version: string): Promise<{ tables: boolean; app: boolean }> {
  const db = createServiceClient();
  const [{ error }, index] = await Promise.all([
    db.from("finance_docs").select("version", { head: true, count: "exact" }).limit(1),
    loadFinanceAppFile(version, "index.html"),
  ]);
  return { tables: !error, app: index !== null };
}
