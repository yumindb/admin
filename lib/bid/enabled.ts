import { supabaseTargetOf } from "@/lib/env-guard";

/**
 * 投標估價系統在這個環境開不開(同 lib/finance/enabled.ts 的做法)。
 *
 * 現在只在測試站:連著測試站資料庫才開。不開的環境,mod.bid 一律當作沒有
 * (lib/perms/server.ts 在算完有效權限之後拿掉),導覽列、卡片、/bid、/api/bid/* 全部跟著不見。
 *
 * 正式站要開:先做完 docs/BID.md 最後一節的事,再在 Vercel 的 Production 環境變數加 BID_ENABLED=1。
 * 設成 0 可以在測試站暫時關掉。
 */
export function bidEnabled(): boolean {
  const flag = process.env.BID_ENABLED;
  if (flag === "1") return true;
  if (flag === "0") return false;
  return supabaseTargetOf(process.env.NEXT_PUBLIC_SUPABASE_URL) === "test";
}
