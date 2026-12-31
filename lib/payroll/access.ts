import { authError, getActor, type Actor } from "@/lib/auth/require-role";
import { ERROR_DIGEST } from "@/lib/auth/error-codes";
import { hasPerm } from "@/lib/perms/server";

/**
 * 薪資的兩層權限(2026-09-26 Evelyn 拍板「權限分開」):
 *
 *   規則設定(倍率、天數、開關、假日行事曆) → `mod.payroll`
 *   薪資金額、月結、薪資單                → `payroll.money`
 *
 * 兩個都是功能清單(lib/modules.ts)裡的權限,核定人可以對個人單獨打開或關掉;這裡只是別名。
 * 資料庫的 has_payroll_access() 走同一套 has_perm()。
 */
export const PAYROLL_MONEY_PERM = "payroll.money";

export async function hasPayrollAccess(actor: Pick<Actor, "id" | "role">): Promise<boolean> {
  return hasPerm(actor, PAYROLL_MONEY_PERM);
}

/** server action / page 開頭呼叫:沒有薪資金額權限就 throw(訊息可直接回給 client) */
export async function requirePayrollAccess(): Promise<Actor> {
  const actor = await getActor();
  if (!(await hasPayrollAccess(actor))) {
    throw authError(
      ERROR_DIGEST.forbidden,
      "「薪資金額」沒有開給你的帳號，需要的話請跟核定人說",
    );
  }
  return actor;
}
