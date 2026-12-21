import { authError, getActor, type Actor } from "@/lib/auth/require-role";
import { ERROR_DIGEST } from "@/lib/auth/error-codes";
import { hasPerm } from "@/lib/perms/server";

/**
 * 薪資的兩層權限(2026-09-26 Evelyn 拍板「權限分開」):
 *
 *   規則設定(倍率、天數、開關、假日行事曆) → office_staff / owner:用 requireRole 就好
 *   薪資金額、月結、薪資單                → 有 `payroll.money` 權限的人:
 *                                            核定人(角色預設),或核定人在 /accounts 勾了「可處理薪資」的辦公室助理
 *
 * 2026-12 起 `payroll.money` 是功能清單(lib/modules.ts)裡的一個權限,這裡只是它的別名:
 *   - migration-2.48 套了:讀 user_perm_overrides(勾選寫的還是 profiles.can_manage_payroll,
 *     資料庫 trigger 同步成一筆開通);資料庫的 has_payroll_access() 走同一套 has_perm()。
 *   - 2.48 沒套:退回讀 profiles.can_manage_payroll(migration-2.40),跟以前一模一樣。
 * 旗標故意**不**加進 loadActor 的 select:migration 還沒跑時那一欄不存在,放進 loadActor 會讓
 * 全站登入都壞掉。查不到(欄位不存在 / 查詢失敗)一律當「沒有權限」— 安全預設是嚴的那邊。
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
      "只有核定人，或被授權處理薪資的辦公室助理可以進行這個操作",
    );
  }
  return actor;
}

/** 規則設定的權限:辦公室助理以上(不看薪資旗標) */
export function canEditPayrollRules(role: Actor["role"]): boolean {
  return role === "office_staff" || role === "owner";
}
