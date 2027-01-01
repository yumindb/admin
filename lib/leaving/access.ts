import { canHandleRequests } from "@/lib/requests/data";
import type { UserRole } from "@/lib/types";

/**
 * 可以辦離職、列為離職、停用帳號的人:登記的會計、可處理薪資的人、核定人(業主定的規則:「只給會計以上」)。
 * 跟預支津貼是同一批人;工地主任的帳號一律不行。
 */
export function canHandleLeaving(actor: { id: string; role: UserRole }): Promise<boolean> {
  return canHandleRequests(actor);
}

export const HANDLER_ONLY = "這個動作只有會計和可處理薪資的人能做";
export const ACCOUNT_HANDLER_ONLY = "標成離職、停用或啟用帳號，只有會計和可處理薪資的人能做";
