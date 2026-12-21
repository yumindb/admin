/**
 * 投標估價系統(1 號專責助理)— 伺服器、轉接層、腳本、測試共用的設定。純資料,沒有 I/O。
 * 整件事的說明在 docs/BID.md。
 */

/** 開投標估價要的權限(lib/modules.ts 的 bid 模組;核定人預設有,其他人個人開通) */
export const BID_PERM = "mod.bid";

/**
 * 現在給使用者用的是哪一版程式(bid-app bucket 裡的資料夾名稱)。
 * 換版 = 先用 scripts/bid-upload-app.mjs 傳到新資料夾,再改這一行;舊資料夾留著,改回來就是退版。
 * 「yumin-」開頭 = 裕民維護版(交接包 repo 的 yumin 分支,以 Phil 的原版為底)。
 */
export const BID_APP_VERSION = "yumin-2026-12-20";

export const BID_APP_BUCKET = "bid-app";
export const BID_FILE_BUCKET = "bid-files";

/** 所有路由都在這底下(/api/ 開頭:不進使用足跡) */
export const BID_API_BASE = "/api/bid";

/** 他的程式的儲存區(store.js 的 store 名稱)。blobs 走檔案的路由,不在這裡 */
export const BID_STORES = ["cases", "kv"] as const;
export type BidStore = (typeof BID_STORES)[number];

/**
 * kv 裡哪些 key 存到伺服器(全公司共用)。
 * 不在清單上的(dir、hdir、cdir:<案件>)是資料夾連結 — 瀏覽器給的「這台電腦上的資料夾」鑰匙,
 * 存不到伺服器,轉接層留在這台電腦的瀏覽器裡。
 */
export const BID_SHARED_KV = ["settings", "price", "hist"] as const;

/**
 * 「整份重讀」的資料:兩個人同時存,後存的贏,不擋(價格表、以前的報價資料都是讀檔案整份換掉)。
 * settings 不在這裡:轉接層遇到衝突會先合併再存(見 public/bid-adapter.js)。
 */
export const BID_FORCE_KV: ReadonlySet<string> = new Set(["price", "hist"]);

/** 單筆資料解壓縮後的上限(資料庫函式那邊還有一道 40MB) */
export const BID_DOC_MAX_BYTES = 30_000_000;

/** 上傳檔案(標單 Excel、合約)的大小上限;bucket 本身是 30MB */
export const BID_FILE_MAX_BYTES = 25 * 1024 * 1024;

const VERSION_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// key:投標編號(BID-11512-001)、settings / price / hist;不含斜線、空白、控制字元
const KEY_RE = /^[^/\s\u0000-\u001f\u007f]{1,120}$/;
const BLOB_ID_RE = /^b[a-z0-9]{6,40}$/;

export function isBidVersion(v: string): boolean {
  return VERSION_RE.test(v) && !v.includes("..");
}

export function isBidBlobId(id: string): boolean {
  return BLOB_ID_RE.test(id);
}

/** 伺服器收不收這一筆(store + key) */
export function isBidKey(store: unknown, key: unknown): store is BidStore {
  if (store !== "cases" && store !== "kv") return false;
  if (typeof key !== "string" || !KEY_RE.test(key)) return false;
  if (store === "kv") return (BID_SHARED_KV as readonly string[]).includes(key);
  return true;
}

/** 他的程式檔:副檔名 → Content-Type。清單以外的副檔名不送。 */
const APP_FILE_TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
};

/** 入口:網址上是沒有副檔名的 index(proxy 不處理 .html 結尾的網址,有副檔名就驗不到登入) */
export const BID_APP_ENTRY = "index";

/**
 * 網址上的檔案路徑 → bucket 裡的檔名與 Content-Type。
 * 只收「英數 . _ - 組成的幾段、最後一段有清單上的副檔名」;其餘 → null。
 */
export function resolveBidAppFile(
  segments: readonly string[],
): { file: string; contentType: string } | null {
  if (segments.length === 0 || segments.length > 3) return null;
  if (segments.length === 1 && segments[0] === BID_APP_ENTRY) {
    return { file: "index.html", contentType: APP_FILE_TYPES.html };
  }
  for (const s of segments) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(s) || s.includes("..")) return null;
  }
  const last = segments[segments.length - 1];
  const ext = last.includes(".") ? last.slice(last.lastIndexOf(".") + 1).toLowerCase() : "";
  if (ext === "html") return null;
  const contentType = APP_FILE_TYPES[ext];
  if (!contentType) return null;
  return { file: segments.join("/"), contentType };
}
