import { supabaseTargetOf } from "@/lib/env-guard";

/**
 * 頁面最上面的環境標示條 — 讓人一眼看出現在連的是哪個資料庫。
 *
 * 看的是**實際連到哪個資料庫**(NEXT_PUBLIC_SUPABASE_URL 裡的 project ref),不是只看有沒有設標籤:
 *   測試站資料庫                    → 琥珀色:「測試站 — 可以放心試;操作過程會記錄下來,用來改善系統」
 *                                     (2026-12-07:告知試用的人他的操作會被記下來 — 見 docs/TEST-ENV.md「使用足跡」)
 *   正式站資料庫 + 正式站網址       → 什麼都不顯示
 *   正式站資料庫 + 不是正式站的地方 → 紅色(本機開發、或預覽網址設錯了):任何寫入都是真的
 *   不認得的資料庫                  → 琥珀色提醒
 *
 * NEXT_PUBLIC_ENV_LABEL 只用來改琥珀色條上的名稱(預設「測試站」)。設定方式見 docs/TEST-ENV.md。
 */
export function EnvRibbon() {
  const target = supabaseTargetOf(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const label = process.env.NEXT_PUBLIC_ENV_LABEL?.trim() || "測試站";
  const isDev = process.env.NODE_ENV === "development";
  // Vercel 上:只有 Production 環境才是正式站網址;本機 build(沒有 VERCEL_ENV)不算
  const vercelEnv = process.env.VERCEL_ENV;
  const isRealProduction = !isDev && (vercelEnv === undefined || vercelEnv === "production");

  if (target === "test") {
    return (
      // 手機:色條固定在最上面,右邊讓出位置給「回報問題」(components/feedback-button.tsx)
      <div className="bg-warning-line px-4 py-1 text-center text-xs font-medium tracking-wide text-warning-strong max-md:sticky max-md:top-0 max-md:z-30 max-md:flex max-md:h-11 max-md:items-center max-md:pr-28 max-md:text-left max-md:leading-snug max-md:tracking-normal print:hidden">
        {label} — 可以放心試；操作過程會記錄下來，用來改善系統
      </div>
    );
  }
  if (target === "production") {
    if (isRealProduction) return null;
    return (
      <div className="bg-destructive px-4 py-1 text-center text-xs font-medium tracking-wide text-white print:hidden">
        注意：這裡正連著「正式站」資料庫，任何新增、修改、刪除都是真的
      </div>
    );
  }
  return (
    <div className="bg-warning-line px-4 py-1 text-center text-xs font-medium tracking-wide text-warning-strong print:hidden">
      不認得的資料庫 — 請確認環境設定
    </div>
  );
}
