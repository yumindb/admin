/**
 * 頁面最上面的環境標示條 — 讓人一眼看出現在連的是哪個資料庫。
 *
 *   NEXT_PUBLIC_ENV_LABEL 有值(例如「測試站」)→ 琥珀色:「測試站 — 跟正式站完全分開,可以放心試」
 *   本機開發(next dev)卻沒設這個值          → 紅色:代表本機正連著正式站的資料庫,任何寫入都是真的
 *   正式站(Vercel production,不設這個值)    → 什麼都不顯示
 *
 * 設定方式見 docs/TEST-ENV.md。
 */
export function EnvRibbon() {
  const label = process.env.NEXT_PUBLIC_ENV_LABEL?.trim();
  const isDev = process.env.NODE_ENV === "development";

  if (label) {
    return (
      <div className="bg-[#FDE68A] px-4 py-1 text-center text-xs font-medium tracking-wide text-[#78350F] print:hidden">
        {label} — 跟正式站完全分開，可以放心試
      </div>
    );
  }
  if (isDev) {
    return (
      <div className="bg-[#B91C1C] px-4 py-1 text-center text-xs font-medium tracking-wide text-white print:hidden">
        注意：本機正連著「正式站」資料庫，任何新增、修改、刪除都是真的
      </div>
    );
  }
  return null;
}
