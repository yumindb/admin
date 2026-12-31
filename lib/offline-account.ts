/**
 * 離線佇列(打卡、現場回報)怎麼分帳號 — 兩個佇列共用的規則。
 *
 * 工地會共用手機 / 平板。佇列存在瀏覽器裡,不分帳號的話 A 離線打的卡
 * 會在 B 登入時用 B 的名字補送(2026-12-21 以前就是這樣)。
 */

export type AccountSplit<T> = {
  /** 這個帳號自己的:列出來、自動補送 */
  mine: T[];
  /** 更新前存下、沒記是誰的:不自動送,由使用者自己認領 */
  unclaimed: T[];
  /** 其他帳號的:只告訴他有幾筆,不送也不顯示內容 */
  others: T[];
};

export function splitByAccount<T extends { account_id?: string }>(
  rows: readonly T[],
  accountId: string,
): AccountSplit<T> {
  const out: AccountSplit<T> = { mine: [], unclaimed: [], others: [] };
  for (const row of rows) {
    if (!row.account_id) out.unclaimed.push(row);
    else if (row.account_id === accountId) out.mine.push(row);
    else out.others.push(row);
  }
  return out;
}

/**
 * Server action 用:頁面帶來的帳號跟現在登入的人不同 → 不收。
 * 會發生在 A 的頁面還開著、同一個瀏覽器的另一個分頁換 B 登入。
 * 沒帶帳號的(更新前就開著的舊頁面)照舊收。
 */
export function accountMismatch(
  sentAccountId: unknown,
  actorId: string,
): { ok: false; error: string; accountMismatch: true } | null {
  if (typeof sentAccountId !== "string" || !sentAccountId || sentAccountId === actorId) return null;
  return {
    ok: false,
    error: "這台裝置已經換另一個帳號登入，請重新整理這一頁再試",
    accountMismatch: true,
  };
}
