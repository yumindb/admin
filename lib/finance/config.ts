/**
 * 財務系統第 1 步(Phil 的財務系統原樣接進來)— 伺服器與測試共用的設定,純資料、沒有 I/O。
 *
 * 整件事的說明在 docs/FINANCE.md。這個檔只放「兩邊要講好的東西」:
 * 現在用哪一版、他的程式會用到哪些集合、附件收哪些檔案、網址長什麼樣。
 */

/** 開財務系統要的權限(lib/modules.ts 的 finance 模組;核定人預設有,其他人個人開通) */
export const FINANCE_PERM = "mod.finance";

/**
 * 現在給使用者用的是哪一版 Phil 的程式。
 * 程式檔放在 finance-app bucket 的同名資料夾(scripts/finance-upload-app.mjs 上傳)。
 * 換版 = 先把新版上傳到新的資料夾,再改這一行;舊資料夾留著,隨時可以改回來。
 */
export const FINANCE_APP_VERSION = "phil-2026-12-17";

export const FINANCE_APP_BUCKET = "finance-app";
export const FINANCE_ASSET_BUCKET = "finance-assets";

/** 所有財務系統的路由都在這底下(/api/ 開頭:不進使用足跡,免得每 20 秒一次的同步把紀錄灌爆) */
export const FINANCE_API_BASE = "/api/finance";

/**
 * 他的程式會讀寫的集合(app.js 2026-12-07 版用到的全部;2026-12-17 版沒有新增)。
 * 清單以外的一律拒絕:寫錯字不會默默多出一個集合;他哪天加了新的集合,
 * scripts/finance-upload-app.mjs 上傳新版時會先列出來。
 */
export const FINANCE_COLLECTIONS = [
  "claims",
  "claimbook",
  "pays",
  "chqstat",
  "vcons",
  "vinfo",
  "exp",
  "expbook",
  "settle",
  "income",
  "contracts",
  "ar",
  "arbook",
  "rcpts",
  "invbooks",
  "work",
  "settings",
] as const;

export type FinanceCollection = (typeof FINANCE_COLLECTIONS)[number];

/** 一份文件(JSON 字串)的大小上限;資料庫函式那邊還有一道 1.5MB */
export const FINANCE_DOC_MAX_BYTES = 1_000_000;

/** 附件:收哪些類型(跟他原本的儲存層一樣)、存成什麼副檔名 */
export const FINANCE_ASSET_TYPES: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

/** 附件大小上限(他的畫面上寫的就是 20MB) */
export const FINANCE_ASSET_MAX_BYTES = 20 * 1024 * 1024;

const VERSION_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const COLLECTION_SET: ReadonlySet<string> = new Set(FINANCE_COLLECTIONS);
// 文件 id:他的程式自己組的(n…、pL…、115-12、YM-115-11、k001);不含斜線、空白、控制字元
const DOC_ID_RE = /^[^/\s\u0000-\u001f\u007f]{1,200}$/;
const ASSET_ID_RE = /^b[a-z0-9]{8,40}$/;

export function isFinanceVersion(v: string): boolean {
  return VERSION_RE.test(v) && !v.includes("..");
}

export function isFinanceAssetId(id: string): boolean {
  return ASSET_ID_RE.test(id);
}

/** "claims/n123" → { collection, docId };格式不對或集合不在清單上 → null */
export function parseFinanceDocPath(
  path: unknown,
): { collection: FinanceCollection; docId: string } | null {
  if (typeof path !== "string") return null;
  const cut = path.indexOf("/");
  if (cut <= 0) return null;
  const collection = path.slice(0, cut);
  const docId = path.slice(cut + 1);
  if (!COLLECTION_SET.has(collection) || !DOC_ID_RE.test(docId)) return null;
  return { collection: collection as FinanceCollection, docId };
}

/** 他的程式檔:副檔名 → Content-Type。清單以外的副檔名不送。 */
const APP_FILE_TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  woff2: "font/woff2",
};

/** 入口:網址上是沒有副檔名的 index(proxy 不處理 .html 結尾的網址,有副檔名就驗不到登入) */
export const FINANCE_APP_ENTRY = "index";

/** 這個檔名由我們的轉接層頂替,不從 bucket 送 */
export const FINANCE_APP_STORAGE_FILE = "storage.js";

/** 我們的轉接層(public/ 底下的靜態檔;內容不含任何機密,資料都要登入加權限才拿得到) */
export const FINANCE_ADAPTER_PATH = "/finance-adapter.js";

/**
 * 網址上的檔案路徑 → bucket 裡的檔名與 Content-Type。
 * 只收「英數 . _ - 組成的幾段、最後一段有清單上的副檔名」;其餘(.. 、反斜線、隱藏檔…)→ null。
 */
export function resolveFinanceAppFile(
  segments: readonly string[],
): { file: string; contentType: string } | null {
  if (segments.length === 0 || segments.length > 4) return null;
  if (segments.length === 1 && segments[0] === FINANCE_APP_ENTRY) {
    return { file: "index.html", contentType: APP_FILE_TYPES.html };
  }
  for (const s of segments) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(s) || s.includes("..")) return null;
  }
  const last = segments[segments.length - 1];
  const ext = last.includes(".") ? last.slice(last.lastIndexOf(".") + 1).toLowerCase() : "";
  // index.html 只從沒有副檔名的入口進來
  if (ext === "html") return null;
  const contentType = APP_FILE_TYPES[ext];
  if (!contentType) return null;
  return { file: segments.join("/"), contentType };
}
