import type { Actor } from "@/lib/auth/require-role";
import { hasPerm } from "@/lib/perms/server";

/**
 * 誰能用 AI 問答：預設只有核定人（2026-12-18 Evelyn：「目前只能讓老闆身分用」），
 * 其他人由核定人在「帳號管理 → 權限」單獨打開（2026-12-31）。系統管理者名單不額外開放。
 * 頁面、/api/ask、👍👎 都走這一支。查得到什麼照問的人自己的權限（資料庫規則）。
 */
export async function canUseAsk(actor: Actor): Promise<boolean> {
  return hasPerm(actor, "mod.ask");
}
