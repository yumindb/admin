import { usernameToEmail } from "@/lib/auth/username";
import { assignRoleMessage, canAssignRole, type PermSubject } from "@/lib/staff/manage-rules";
import { isJobRole } from "@/lib/staff/employees";
import type { createServiceClient } from "@/lib/supabase/server";
import type { UserRole } from "@/lib/types";

export type NewAccount = {
  username: string;
  password: string;
  fullName: string;
  role: UserRole;
  phone: string;
  /** 這個帳號是誰的:new = 同時加進員工名冊、none = 不是員工、uuid = 已經有的員工 */
  employee: string;
};

export type CreateAccountResult =
  /** warning:帳號建好了,但後面有一步沒成功 */
  | { ok: true; id: string; warning?: string }
  | { ok: false; error: string; usernameTaken?: boolean };

/**
 * 建一個登入帳號 — 「新增帳號」與「一次建多人」共用。
 * 呼叫前要先確認可以管理帳號;能不能建這個角色在這裡再檢查一次(lib/staff/manage-rules.ts)。
 */
export async function createAccount(
  admin: ReturnType<typeof createServiceClient>,
  manager: PermSubject,
  data: NewAccount,
): Promise<CreateAccountResult> {
  // 不能生出一個權限比自己大的帳號
  if (!canAssignRole(manager, data.role)) return { ok: false, error: assignRoleMessage(data.role) };

  const existing = data.employee !== "new" && data.employee !== "none" ? data.employee : null;
  let company: string | null = null;
  if (existing) {
    const [emp, acc] = await Promise.all([
      admin.from("employees").select("id, company").eq("id", existing).maybeSingle(),
      admin.from("profiles").select("id").eq("id", existing).maybeSingle(),
    ]);
    if (emp.error || !emp.data) return { ok: false, error: "找不到這位員工，請重新整理頁面" };
    if (acc.error || acc.data) return { ok: false, error: "這位員工已經有帳號了，請重新整理頁面" };
    company = (emp.data.company as string | null) ?? null;
  }
  const created = await admin.auth.admin.createUser({
    // 幫已經有的員工開帳號:帳號直接用員工的 id,出勤與薪資就對得上(lib/staff/employees.ts)
    ...(existing ? { id: existing } : {}),
    email: usernameToEmail(data.username),
    password: data.password,
    email_confirm: true,
    user_metadata: { full_name: data.fullName, role: data.role },
  });
  if (created.error || !created.data.user) {
    const msg = created.error?.message ?? "建立失敗";
    if (/already.*registered|exists/i.test(msg)) return { ok: false, error: "此帳號已建立過", usernameTaken: true };
    return { ok: false, error: msg };
  }
  const id = created.data.user.id;

  // handle_new_user trigger 已寫入 profiles。再覆寫一次以確保 role/full_name/phone 落地。
  const upd = await admin
    .from("profiles")
    .update({
      full_name: data.fullName,
      role: data.role,
      phone: data.phone || null,
      is_active: true,
      // 沒有就留資料庫的預設值
      ...(company ? { company } : {}),
    })
    .eq("id", id)
    .select("company")
    .maybeSingle();
  if (upd.error) {
    return { ok: true, id, warning: "帳號已建立但 profile 寫入失敗：" + upd.error.message };
  }
  company = (upd.data?.company as string | null) ?? null;
  if (data.employee === "new") {
    const emp = await admin.from("employees").insert({
      id,
      full_name: data.fullName,
      role: isJobRole(data.role) ? data.role : "office_staff",
      phone: data.phone || null,
      company,
    });
    if (emp.error) {
      return { ok: true, id, warning: "帳號已建立，但沒有加進員工名冊：" + emp.error.message };
    }
  }
  return { ok: true, id };
}
