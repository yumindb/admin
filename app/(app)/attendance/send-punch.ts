import {
  bumpAttempts,
  enqueue,
  listPending,
  remove,
  toPendingClock,
  MAX_ATTEMPTS,
  type NewClock,
  type PendingClock,
} from "@/lib/offline-clock-queue";
import { withTimeout } from "@/lib/with-timeout";
import { clockAction, type ClockResult } from "./actions";

/**
 * 瀏覽器端送打卡 — 打卡頁與首頁共用。
 *
 * 一律「先存手機、再送、送到了才刪」:按下去之後不管斷線、逾時、把 app 關掉,那張卡都還在,
 * 下次打開首頁或打卡頁自動補送。同一張卡重送不會變兩張(client_event_id)。
 */

/** 訊號很差時不要讓人一直等;超過就當作沒送到,留著補送 */
const SEND_TIMEOUT_MS = 12_000;

async function send(accountId: string, item: PendingClock): Promise<ClockResult> {
  if (!navigator.onLine) return { ok: false, error: "目前沒有網路", retry: true };
  const fd = new FormData();
  fd.set("event_type", item.event_type);
  fd.set("case_id", item.case_id ?? "");
  fd.set("place_id", item.place_id ?? "");
  fd.set("place_name", item.place_id ? (item.site_label ?? "") : "");
  fd.set("lat", item.lat === null ? "" : String(item.lat));
  fd.set("lng", item.lng === null ? "" : String(item.lng));
  fd.set("accuracy_m", item.accuracy_m === null ? "" : String(item.accuracy_m));
  fd.set("note", item.note ?? "");
  fd.set("account_id", accountId);
  fd.set("client_event_id", item.id);
  fd.set("pressed_at", item.client_created_at);
  fd.set("sent_at", new Date().toISOString());
  try {
    const res = await withTimeout(clockAction(fd), SEND_TIMEOUT_MS);
    // 登入過期會被導走,回來的是空的
    return res ?? { ok: false, error: "登入可能過期了", retry: true };
  } catch {
    return { ok: false, error: "沒送出去", retry: true };
  }
}

export type PunchOutcome =
  | { status: "sent"; result: Extract<ClockResult, { ok: true }> }
  /** 存在手機裡,有網路會自動補送 */
  | { status: "queued" }
  /** 伺服器不收(打卡功能關掉、換人登入),沒有留在手機裡 */
  | { status: "refused"; error: string }
  /** 沒送到,手機也存不了(無痕視窗之類) */
  | { status: "lost" };

export async function submitPunch(accountId: string, clock: NewClock): Promise<PunchOutcome> {
  const item = toPendingClock(accountId, clock);
  let stored = true;
  try {
    await enqueue(item);
  } catch {
    stored = false;
  }
  const res = await send(accountId, item);
  if (res.ok) {
    if (stored) await remove(item.id).catch(() => {});
    return { status: "sent", result: res };
  }
  if (res.retry) return stored ? { status: "queued" } : { status: "lost" };
  if (stored) await remove(item.id).catch(() => {});
  return { status: "refused", error: res.error };
}

let running: Promise<number> | null = null;

/** 補送這個帳號存在手機裡的打卡,回傳送成功幾筆。同時呼叫幾次都只跑一輪 */
export function flushPunches(accountId: string): Promise<number> {
  running ??= flush(accountId).finally(() => {
    running = null;
  });
  return running;
}

async function flush(accountId: string): Promise<number> {
  if (!navigator.onLine) return 0;
  const { mine } = await listPending(accountId);
  let sent = 0;
  for (const item of mine) {
    if (item.attempts >= MAX_ATTEMPTS) continue;
    const res = await send(accountId, item);
    if (res.ok) {
      await remove(item.id);
      sent += 1;
    } else if (res.retry || res.accountMismatch) {
      break; // 沒送到、或頁面開著時換人登入 → 留著,下次再試
    } else {
      await bumpAttempts(item.id, res.error);
    }
  }
  return sent;
}
