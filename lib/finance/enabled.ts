import { supabaseTargetOf } from "@/lib/env-guard";

/**
 * 財務系統在這個環境開不開。
 *
 * 現在(第 1 步)只在測試站:連著測試站資料庫才開。正式站沒有資料表、沒有 Phil 的程式檔,
 * 程式就算被合進 main,核定人也不該看到一個點進去是「資料表還沒建立」的「財務」入口。
 *
 * 做法:不開的環境,mod.finance 這個權限一律當作沒有(lib/perms/server.ts 在算完有效權限之後拿掉)。
 * 導覽列、「全部功能」卡片、/finance 頁面、每一支 /api/finance/* 都只看這個權限,所以一處擋住全部。
 *
 * 正式站要開的時候:先做完 docs/FINANCE.md 最後一節的事(套 migration-2.49、上傳程式檔、備份…),
 * 再在 Vercel 的 Production 環境變數加 FINANCE_ENABLED=1。設成 0 可以在測試站暫時關掉。
 */
export function financeEnabled(): boolean {
  const flag = process.env.FINANCE_ENABLED;
  if (flag === "1") return true;
  if (flag === "0") return false;
  return supabaseTargetOf(process.env.NEXT_PUBLIC_SUPABASE_URL) === "test";
}
