/**
 * 表單草稿的 localStorage 鍵 — 一定帶帳號。
 *
 * 工地會共用手機 / 平板:鍵沒帶帳號的話,A 沒送出的日誌會出現在 B 的表單裡,
 * B 一按送出就用自己的名字送掉 A 寫的內容(2026-12-21 以前就是這樣)。
 * 登出不清草稿 — 同一個人再登入要接得回來;分帳號之後別人也看不到。
 */

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** 這個帳號自己的草稿鍵 */
export function accountDraftKey(baseKey: string, accountId: string): string {
  return `${baseKey}::${accountId}`;
}

/**
 * 讀草稿原文。帳號自己的草稿優先;沒有才接手舊版(沒帶帳號)的那一份,
 * 接手時搬到自己的鍵並刪掉舊的 — 舊草稿看不出是誰寫的,直接丟掉會讓
 * 更新當天寫到一半的人白寫,所以讓更新後第一個打開表單的人接走,只會發生一次。
 */
export function readAccountDraft(
  storage: DraftStorage,
  baseKey: string,
  accountId: string,
): string | null {
  const key = accountDraftKey(baseKey, accountId);
  const own = storage.getItem(key);
  if (own !== null) return own;

  const legacy = storage.getItem(baseKey);
  if (legacy === null) return null;
  try {
    storage.setItem(key, legacy);
    storage.removeItem(baseKey);
  } catch {
    // 空間不足搬不過去 → 舊草稿留在原地,這次照樣還原
  }
  return legacy;
}
