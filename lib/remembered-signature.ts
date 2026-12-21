/**
 * 60 分鐘內共用的簽名 cache (localStorage)。
 *
 * 工地主任視角:戴手套在工地簽名痛苦,每天可能 5+ 次簽 (日誌送出 + 退回後修 + 複核)。
 * 老闆視角:批簽已有,但單份簽核也想記住。
 *
 * 用法:簽完之後 writeRemembered(dataUrl) → 下次任何簽名場景 readRemembered()
 * 拿到 dataUrl 後 sigRef.fromDataURL() 還原 + 顯示「已使用上次簽名」hint。
 *
 * 不分 stage / form 共用一份,但**一定分帳號**:共用手機或平板時,
 * B 登入後不能自動帶出 A 的簽名(2026-12-21 以前鍵沒帶帳號)。
 */

import { accountDraftKey } from "@/lib/form-draft";

const BASE_KEY = "yumin-approval-sig-v1";
const TTL_MS = 60 * 60 * 1000;

type Stored = { dataUrl: string; savedAt: number };

/** 舊版沒帶帳號的那一份看不出是誰的簽名 → 直接刪,不讓任何人接手(本來也只留 60 分鐘) */
function dropLegacy(): void {
  window.localStorage.removeItem(BASE_KEY);
}

export function readRememberedSig(accountId: string): Stored | null {
  if (typeof window === "undefined") return null;
  try {
    dropLegacy();
    const key = accountDraftKey(BASE_KEY, accountId);
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const obj = JSON.parse(raw) as Stored;
    if (!obj?.dataUrl || !obj?.savedAt) return null;
    if (Date.now() - obj.savedAt > TTL_MS) {
      window.localStorage.removeItem(key);
      return null;
    }
    return obj;
  } catch {
    return null;
  }
}

export function writeRememberedSig(accountId: string, dataUrl: string): void {
  if (typeof window === "undefined") return;
  try {
    dropLegacy();
    window.localStorage.setItem(
      accountDraftKey(BASE_KEY, accountId),
      JSON.stringify({ dataUrl, savedAt: Date.now() } satisfies Stored),
    );
  } catch {
    // quota exceeded — silently ignore
  }
}

export function clearRememberedSig(accountId: string): void {
  if (typeof window === "undefined") return;
  try {
    dropLegacy();
    window.localStorage.removeItem(accountDraftKey(BASE_KEY, accountId));
  } catch {
    // ignore
  }
}
