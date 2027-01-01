import { uploadPhotoAction } from "@/app/(app)/logs/[id]/photo-actions";
import {
  enqueueReport,
  flushPendingReports,
  removeReport,
  saveReportProgress,
  type PendingReport,
  type SendReportResult,
} from "@/lib/offline-report-queue";
import { newClientId } from "@/lib/offline-clock-queue";
import { withTimeout } from "@/lib/with-timeout";
import { createFieldReportAction } from "./actions";

/**
 * 瀏覽器端送現場回報 — 新增回報、回報列表、下班打卡的回報共用。
 * 照片一張一張傳,每傳好一張就記下來,斷線之後從剩下的接著傳;同一則重送不會變兩則(client_id)。
 */

const UPLOAD_TIMEOUT_MS = 45_000;
const SEND_TIMEOUT_MS = 15_000;

export async function sendPendingReport(
  accountId: string,
  item: PendingReport,
): Promise<SendReportResult> {
  let row = item;
  try {
    while (row.files && row.files.length > 0) {
      const [next, ...rest] = row.files;
      const fd = new FormData();
      fd.set("file", new File([next.blob], next.name, { type: next.blob.type || "image/jpeg" }));
      const up = await withTimeout(uploadPhotoAction(fd), UPLOAD_TIMEOUT_MS);
      if (!up?.ok) {
        // 不是圖片、太大:再傳也不會過。其他(儲存空間一時寫不進去、登入過期)晚點再試
        const refused = up !== undefined && /不是圖片|超過/.test(up.error);
        return { ok: false, error: up?.error ?? "照片上傳失敗", retry: !refused };
      }
      row = { ...row, photos: [...row.photos, { path: up.path, caption: "" }], files: rest };
      await saveReportProgress(row).catch(() => {});
    }
    const res = await withTimeout(
      createFieldReportAction({
        accountId,
        clientId: row.id,
        caseId: row.case_id,
        note: row.note,
        photos: row.photos,
        subs: row.subs,
        pressedAt: row.client_created_at,
        sentAt: new Date().toISOString(),
        submitLocation:
          row.submit_lat !== null && row.submit_lng !== null
            ? { lat: row.submit_lat, lng: row.submit_lng, accuracy_m: row.submit_accuracy_m }
            : null,
      }),
      SEND_TIMEOUT_MS,
    );
    return res ?? { ok: false, error: "登入可能過期了", retry: true };
  } catch {
    return { ok: false, error: "沒送出去", retry: true };
  }
}

let running: Promise<{ sent: number }> | null = null;

/** 補送這個帳號存在手機裡的回報。同時呼叫幾次都只跑一輪 */
export function flushReports(accountId: string): Promise<{ sent: number }> {
  running ??= flushPendingReports(accountId, (item) => sendPendingReport(accountId, item)).finally(() => {
    running = null;
  });
  return running;
}

type NewReport = Omit<
  PendingReport,
  "id" | "account_id" | "client_created_at" | "attempts" | "last_error"
> & {
  /** 哪一刻的回報;沒給 = 現在。離開工地時給按下去的時間,跟那張卡對得起來 */
  client_created_at?: string;
};

/** 先存進手機。stored = false:這個瀏覽器不能存(無痕視窗之類),只能直接送 */
export async function storeReport(
  accountId: string,
  payload: NewReport,
): Promise<{ item: PendingReport; stored: boolean }> {
  try {
    return { item: await enqueueReport(accountId, payload), stored: true };
  } catch {
    return {
      item: {
        ...payload,
        id: newClientId(),
        account_id: accountId,
        client_created_at: payload.client_created_at ?? new Date().toISOString(),
        attempts: 0,
        last_error: null,
      },
      stored: false,
    };
  }
}

/** 送出剛才存的那一則;送到了才從手機刪掉。failed = 沒送到,手機裡也沒留 */
export async function sendStoredReport(
  accountId: string,
  { item, stored }: { item: PendingReport; stored: boolean },
): Promise<{ status: "sent"; reportId: string } | { status: "queued" } | { status: "failed"; error: string }> {
  const res: SendReportResult = navigator.onLine
    ? await sendPendingReport(accountId, item)
    : { ok: false, error: "目前沒有網路", retry: true };
  if (res.ok) {
    if (stored) await removeReport(item.id).catch(() => {});
    return { status: "sent", reportId: res.reportId };
  }
  if (res.retry && stored) return { status: "queued" };
  if (stored) await removeReport(item.id).catch(() => {});
  return { status: "failed", error: res.error };
}
