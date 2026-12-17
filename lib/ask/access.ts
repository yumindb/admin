import type { Actor } from "@/lib/auth/require-role";
import { hasPerm } from "@/lib/perms/server";

/**
 * 誰能用 AI 問答（2026-12-18 Evelyn：「目前只能讓老闆身分用」）。
 * 只有核定人（owner）— 系統管理者名單不再額外開放；就算有人被手動開了 mod.ask，角色不是 owner 一樣擋。
 * 頁面、/api/ask、👍👎 都走這一支。之後要開放給其他角色，這裡和 lib/modules.ts 的 ask 一起改。
 */
export const ASK_ROLES: ReadonlySet<string> = new Set(["owner"]);

export async function canUseAsk(actor: Actor): Promise<boolean> {
  if (!ASK_ROLES.has(actor.role)) return false;
  return hasPerm(actor, "mod.ask");
}
