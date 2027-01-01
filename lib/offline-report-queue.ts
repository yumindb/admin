/**
 * 離線現場回報排隊(對應 attendance 的 offline-clock-queue.ts)
 *
 * 設計與 clock queue 同邏輯:純前景 IndexedDB,不做 Service Worker。
 * 照片有兩種:`photos` 是已經傳到 Storage 的,`files` 是還在手機裡、還沒傳的原圖。
 * 補送時先傳 files,每傳好一張就記一次(saveReportProgress)— 傳到一半斷線,下次從剩下的接著傳。
 *
 * id 同時是 client_id:同一則回報重送幾次,伺服器都只會有一筆。
 * 每一筆都記 account_id,只列、只送自己的(理由見 offline-clock-queue.ts)。
 */

import type { FieldReportPhoto } from "@/lib/types";
import type { SubVendor } from "@/lib/logs/sub-vendors";
import { splitByAccount, type AccountSplit } from "@/lib/offline-account";
import { newClientId } from "@/lib/offline-clock-queue";

const DB_NAME = "yumin-offline-field-reports";
const DB_VERSION = 1;
const STORE = "pending_reports";

/** Blob 而不是 File:舊版 Safari 存 File 進 IndexedDB 會掉檔名 */
export type PendingFile = { blob: Blob; name: string };

export type PendingReport = {
  id: string;                  // 本機 uuid
  account_id?: string;         // 誰寫的;2026-12-21 以前存的沒有
  case_id: string;
  note: string;
  photos: FieldReportPhoto[];  // 已上傳到 Storage 的 path + caption
  files?: PendingFile[];       // 還沒上傳的照片(壓縮過)
  subs?: SubVendor[];          // 下包廠商;沒有就不帶
  submit_lat: number | null;
  submit_lng: number | null;
  submit_accuracy_m: number | null;
  client_created_at: string;
  attempts: number;
  last_error: string | null;
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("client_created_at", "client_created_at");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => Promise<T> | T,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const store = t.objectStore(STORE);
        let result: T;
        Promise.resolve(fn(store)).then((r) => {
          result = r;
        }).catch(reject);
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

export async function enqueueReport(
  accountId: string,
  payload: Omit<
    PendingReport,
    "id" | "account_id" | "client_created_at" | "attempts" | "last_error"
  > & { id?: string; client_created_at?: string },
): Promise<PendingReport> {
  const row: PendingReport = {
    ...payload,
    id: payload.id ?? newClientId(),
    account_id: accountId,
    client_created_at: payload.client_created_at ?? new Date().toISOString(),
    attempts: 0,
    last_error: null,
  };
  await tx("readwrite", (store) => {
    return new Promise<void>((resolve, reject) => {
      const req = store.add(row);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  });
  return row;
}

/** 補送到一半:已經傳好的照片、剩下還沒傳的,寫回去(那一筆已經不在就不寫) */
export async function saveReportProgress(row: PendingReport): Promise<void> {
  await tx("readwrite", (store) => {
    const req = store.get(row.id);
    req.onsuccess = () => {
      if (req.result) store.put({ ...req.result, photos: row.photos, files: row.files });
    };
  });
}

/** 這台裝置上所有還沒送出的,依「我的／不知道是誰的／別人的」分開 */
export async function listPendingReports(accountId: string): Promise<AccountSplit<PendingReport>> {
  const rows = await tx("readonly", (store) => {
    return new Promise<PendingReport[]>((resolve, reject) => {
      const req = store.getAll();
      req.onsuccess = () => {
        const arr = (req.result as PendingReport[]) ?? [];
        arr.sort((a, b) => a.client_created_at.localeCompare(b.client_created_at));
        resolve(arr);
      };
      req.onerror = () => reject(req.error);
    });
  });
  return splitByAccount(rows, accountId);
}

/** 更新前存下、沒記是誰的那幾筆 → 使用者自己說是他的,才掛到他名下 */
export async function claimPendingReports(accountId: string, ids: string[]): Promise<void> {
  await tx("readwrite", (store) => {
    for (const id of ids) {
      const req = store.get(id);
      req.onsuccess = () => {
        const row = req.result as PendingReport | undefined;
        if (row && !row.account_id) store.put({ ...row, account_id: accountId });
      };
    }
  });
}

export async function removeReport(id: string): Promise<void> {
  await tx("readwrite", (store) => {
    return new Promise<void>((resolve, reject) => {
      const req = store.delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  });
}

export async function bumpReportAttempts(id: string, errMsg: string): Promise<void> {
  await tx("readwrite", (store) => {
    return new Promise<void>((resolve, reject) => {
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const row = getReq.result as PendingReport | undefined;
        if (!row) {
          resolve();
          return;
        }
        row.attempts += 1;
        row.last_error = errMsg;
        const putReq = store.put(row);
        putReq.onsuccess = () => resolve();
        putReq.onerror = () => reject(putReq.error);
      };
      getReq.onerror = () => reject(getReq.error);
    });
  });
}

export const MAX_REPORT_ATTEMPTS = 5;

/** retry = 沒送到或伺服器一時寫不進去,不是內容不對 */
export type SendReportResult =
  | { ok: true; reportId: string }
  | { ok: false; error: string; accountMismatch?: boolean; retry?: boolean };

/**
 * 共用的補送迴圈。真正怎麼送在 app/(app)/field-reports/send-report.ts。
 *
 * 規則:
 *   - 離線時直接不試
 *   - 沒送到(retry、丟例外)→ 不算次數、中斷整輪,下次連線再試
 *   - 頁面開著時換人登入(accountMismatch)→ 不算次數、中斷整輪
 *   - 伺服器看過、不收 → 算一次(再送也不會過),滿 5 次停止重試
 */
export async function flushPendingReports(
  accountId: string,
  send: (item: PendingReport) => Promise<SendReportResult>,
): Promise<{ sent: number }> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return { sent: 0 };
  const { mine: list } = await listPendingReports(accountId);
  let sent = 0;
  for (const item of list) {
    if (item.attempts >= MAX_REPORT_ATTEMPTS) continue;
    const res = await send(item).catch(() => ({ ok: false as const, error: "", retry: true }));
    if (res.ok) {
      await removeReport(item.id);
      sent += 1;
    } else if (("accountMismatch" in res && res.accountMismatch) || res.retry) {
      break;
    } else {
      await bumpReportAttempts(item.id, res.error);
    }
  }
  return { sent };
}
