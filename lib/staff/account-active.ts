import type { createServiceClient } from "@/lib/supabase/server";
import { ACCOUNT_HANDLER_ONLY, canHandleLeaving } from "@/lib/leaving/access";
import type { UserRole } from "@/lib/types";
import { STAFF_RULE_MESSAGE, canToggleActive } from "@/lib/staff/manage-rules";

/**
 * 停用 / 啟用一個登入帳號(帳號管理,以及人員管理標成離職時「同時停用帳號」)。
 * 只有會計、可處理薪資的人、核定人能做(業主定的規則,2026-12);「誰可以動誰」也在這裡檢查。
 * 只影響能不能登入 — 出勤與薪資看的是 employees.is_active。
 */
export async function setAccountActive(
  admin: ReturnType<typeof createServiceClient>,
  manager: { id: string; role: UserRole },
  userId: string,
  next: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (userId === manager.id) return { ok: false, error: "無法停用你自己的帳號" };
  if (!(await canHandleLeaving(manager))) return { ok: false, error: ACCOUNT_HANDLER_ONLY };
  // 核定人的帳號只有核定人能停用 / 啟用(助理不能把核定人鎖在外面,
  // 也不能把一個已停用的核定人帳號重新打開)
  const target = await admin.from("profiles").select("role").eq("id", userId).maybeSingle();
  if (target.error || !target.data) return { ok: false, error: "找不到這個帳號" };
  if (!canToggleActive(manager.role, target.data.role as string)) {
    return { ok: false, error: STAFF_RULE_MESSAGE.toggleOwner };
  }
  const upd = await admin.from("profiles").update({ is_active: next }).eq("id", userId);
  if (upd.error) return { ok: false, error: upd.error.message };
  // 真正擋登入:用 ban_duration(停用 = 100 年;啟用 = 'none')
  const ban = await admin.auth.admin.updateUserById(userId, { ban_duration: next ? "none" : "876000h" });
  if (ban.error) return { ok: false, error: ban.error.message };
  return { ok: true };
}
