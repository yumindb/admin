"use server";

import { revalidatePath } from "next/cache";
import { links } from "@/lib/links";
import { noteActivity } from "@/lib/monitor/server";
import { after } from "next/server";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/server";
import { tryGetActor } from "@/lib/auth/require-role";
import { usernameSchema } from "@/lib/auth/username";
import { CATEGORY_KEYS } from "@/lib/notifications/prefs";
import { hasPayrollAccess } from "@/lib/payroll/access";
import {
  STAFF_RULE_MESSAGE,
  canChangeRole,
  canResetPassword,
  type StaffTarget,
} from "@/lib/staff/manage-rules";
import { setAccountActive } from "@/lib/staff/account-active";
import { BULK_CHUNK, matchPerson, type KnownAccount, type KnownEmployee } from "@/lib/staff/bulk";
import { createAccount } from "@/lib/staff/create-account";
import { JOB_ROLES } from "@/lib/staff/employees";
import type { StaffActionResult } from "./types";

/**
 * 共用 tryGetActor:本機驗 JWT、而且會擋「已停用」的帳號 —
 * 以前這裡自己 getUser() + 撈 profile,沒看 is_active,停用的助理在 token 過期前
 * (最長 1 小時)還能新增 / 重設別人的帳號。
 */
async function requireManager() {
  const actor = await tryGetActor();
  if (!actor) return { ok: false as const, error: "未登入" };
  if (actor.role !== "office_staff" && actor.role !== "owner") {
    return { ok: false as const, error: "只有辦公室助理或核定人可以管理人員" };
  }
  return { ok: true as const, currentUserId: actor.id, role: actor.role };
}

/** 姓名與電話兩邊同步,所以人事那邊的名單也要更新 */
function revalidateAccounts() {
  revalidatePath("/accounts");
  revalidatePath("/staff");
}

/**
 * 要動的那個人現在的角色與薪資旗標(service role 讀)。
 * can_manage_payroll 是 migration-2.40 的欄位;欄位不存在的環境退回只讀角色、旗標當 false。
 */
async function loadTarget(
  admin: ReturnType<typeof createServiceClient>,
  userId: string,
): Promise<StaffTarget | null> {
  const full = await admin
    .from("profiles")
    .select("role, can_manage_payroll")
    .eq("id", userId)
    .maybeSingle();
  if (!full.error) {
    if (!full.data) return null;
    const row = full.data as { role: string; can_manage_payroll?: boolean | null };
    return { role: row.role, canManagePayroll: row.can_manage_payroll === true };
  }
  const basic = await admin.from("profiles").select("role").eq("id", userId).maybeSingle();
  if (basic.error || !basic.data) return null;
  return { role: (basic.data as { role: string }).role, canManagePayroll: false };
}

const CreateSchema = z.object({
  username: usernameSchema,
  password: z.string().min(6, "密碼至少 6 碼").max(72),
  full_name: z.string().trim().min(1, "姓名必填").max(60),
  role: z.enum([
    "owner",
    "office_staff",
    "reviewer",
    "site_supervisor",
    "field_assistant",
  ]),
  phone: z.string().trim().max(40).optional().or(z.literal("")),
  /** 這個帳號是誰的:new = 同時加進員工名冊、none = 不是員工、uuid = 已經有的員工 */
  employee: z.union([z.literal("new"), z.literal("none"), z.string().uuid()]).default("none"),
});

export async function createStaffAction(
  _prev: StaffActionResult | undefined,
  formData: FormData,
): Promise<StaffActionResult> {
  const auth = await requireManager();
  if (!auth.ok) return { ok: false, error: auth.error };

  const parsed = CreateSchema.safeParse({
    username: formData.get("username"),
    password: formData.get("password"),
    full_name: formData.get("full_name"),
    role: formData.get("role"),
    phone: formData.get("phone") ?? "",
    employee: formData.get("employee") ?? undefined,
  });
  if (!parsed.success) {
    return {
      ok: false,
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    };
  }
  const data = parsed.data;
  const res = await createAccount(createServiceClient(), auth.role, {
    username: data.username,
    password: data.password,
    fullName: data.full_name,
    role: data.role,
    phone: data.phone ?? "",
    employee: data.employee,
  });
  if (!res.ok) {
    return res.usernameTaken
      ? { ok: false, fieldErrors: { username: [res.error] } }
      : { ok: false, error: res.error };
  }
  void noteActivity({ target: links.adminPerson(res.id) });
  revalidateAccounts();
  return res.warning ? { ok: false, error: res.warning } : { ok: true };
}

const BulkRow = z.object({
  /** 畫面上那一列的編號,原樣帶回去 */
  key: z.string().max(60),
  name: z.string().trim().min(1, "姓名必填").max(60, "姓名太長"),
  role: z.enum(JOB_ROLES),
  phone: z.string().trim().max(40, "電話太長"),
  username: usernameSchema,
  password: z.string().min(6, "密碼至少 6 碼").max(72),
  /** 連到名冊上的哪位員工;null = 新的人 */
  employeeId: z.string().uuid().nullable(),
  /** 使用者看過提示,說跟系統裡同名的不是同一個人 */
  different: z.boolean(),
});
export type BulkRowInput = z.input<typeof BulkRow>;
export type BulkRowResult = { key: string; ok: boolean; message?: string };

/**
 * 一次建幾個人的帳號(畫面分批呼叫,一次最多 BULK_CHUNK 個)。
 * 每一列各自成功或失敗;每一列都重新比對一次現在的帳號與名冊,畫面開著的時候別人建過的不會重複建。
 */
export async function createAccountsAction(
  rows: BulkRowInput[],
): Promise<{ ok: true; results: BulkRowResult[] } | { ok: false; error: string }> {
  const auth = await requireManager();
  if (!auth.ok) return { ok: false, error: auth.error };
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > BULK_CHUNK) {
    return { ok: false, error: "資料格式不對，請重新整理再試" };
  }

  const admin = createServiceClient();
  const [profiles, employees] = await Promise.all([
    admin.from("profiles").select("id, full_name, phone, is_active"),
    admin.from("employees").select("id, full_name, phone, is_active"),
  ]);
  if (profiles.error || employees.error) return { ok: false, error: "讀取現在的名單失敗，請再試一次" };
  const accountIds = new Set((profiles.data ?? []).map((p) => p.id as string));
  const accounts: KnownAccount[] = (profiles.data ?? []).map((p) => ({
    name: p.full_name as string,
    phone: p.phone as string | null,
    username: null,
    active: p.is_active !== false,
  }));
  const free: KnownEmployee[] = (employees.data ?? [])
    .filter((e) => !accountIds.has(e.id as string))
    .map((e) => ({
      id: e.id as string,
      name: e.full_name as string,
      phone: e.phone as string | null,
      active: e.is_active === true,
    }));

  const results: BulkRowResult[] = [];
  for (const raw of rows) {
    const key = String(raw?.key ?? "");
    const parsed = BulkRow.safeParse(raw);
    if (!parsed.success) {
      results.push({ key, ok: false, message: parsed.error.issues[0]?.message ?? "有欄位填得不對" });
      continue;
    }
    const d = parsed.data;
    if (!d.different) {
      const found = matchPerson(d, accounts, free);
      const agreed = found.kind === "new" ? null : found.kind === "employee" ? found.id : undefined;
      if (agreed !== d.employeeId) {
        results.push({ key, ok: false, message: "名單剛剛有變動，這個人已經在系統裡了，請重新整理再看一次" });
        continue;
      }
    }
    const res = await createAccount(admin, auth.role, {
      username: d.username,
      password: d.password,
      fullName: d.name,
      role: d.role,
      phone: d.phone,
      employee: d.different ? "new" : (d.employeeId ?? "new"),
    });
    if (!res.ok) {
      results.push({ key, ok: false, message: res.usernameTaken ? "這個帳號有人用了，換一個" : res.error });
      continue;
    }
    accounts.push({ name: d.name, phone: d.phone, username: d.username, active: true });
    results.push({ key, ok: true, message: res.warning });
  }

  const made = results.filter((r) => r.ok).length;
  void noteActivity({ target: "/accounts", detail: `一次建多人：${made} 個` });
  if (made > 0) revalidateAccounts();
  return { ok: true, results };
}

const UpdateSchema = z.object({
  user_id: z.string().uuid(),
  full_name: z.string().trim().min(1, "姓名必填").max(60),
  role: z.enum([
    "owner",
    "office_staff",
    "reviewer",
    "site_supervisor",
    "field_assistant",
  ]),
  phone: z.string().trim().max(40).optional().or(z.literal("")),
  /**
   * 「可處理薪資」旗標(migration-2.40)。表單只在老闆編輯助理時才送這個欄位;
   * 沒送就完全不碰(migration 沒跑時欄位不存在,碰了會整筆失敗)。
   */
  can_manage_payroll: z.enum(["true", "false"]).optional(),
});

export async function updateStaffAction(
  _prev: StaffActionResult | undefined,
  formData: FormData,
): Promise<StaffActionResult> {
  const auth = await requireManager();
  if (!auth.ok) return { ok: false, error: auth.error };

  const parsed = UpdateSchema.safeParse({
    user_id: formData.get("user_id"),
    full_name: formData.get("full_name"),
    role: formData.get("role"),
    phone: formData.get("phone") ?? "",
    can_manage_payroll: formData.get("can_manage_payroll") ?? undefined,
  });
  if (!parsed.success) {
    return {
      ok: false,
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    };
  }
  const data = parsed.data;

  const admin = createServiceClient();
  const target = await loadTarget(admin, data.user_id);
  if (!target) return { ok: false, error: "找不到這位人員" };
  // 改成核定人、或把核定人改掉,只有核定人能做(助理改自己也一樣)。姓名 / 電話不受限。
  if (!canChangeRole(auth.role, target.role, data.role)) {
    return {
      ok: false,
      error:
        data.role === "owner"
          ? STAFF_RULE_MESSAGE.assignOwner
          : STAFF_RULE_MESSAGE.changeOwner,
    };
  }

  const patch: Record<string, unknown> = {
    full_name: data.full_name,
    role: data.role,
    phone: data.phone || null,
  };
  if (data.can_manage_payroll !== undefined) {
    // 只有老闆能授權;而且只有助理需要這個旗標(改成別的角色一律歸零)
    if (auth.role !== "owner") {
      return { ok: false, error: "只有核定人可以設定「可處理薪資」" };
    }
    patch.can_manage_payroll =
      data.role === "office_staff" && data.can_manage_payroll === "true";
  } else if (target.canManagePayroll && data.role !== target.role) {
    // 角色換了、而且這次沒有核定人明確設定 → 「可處理薪資」一律收回。
    // 以前助理改別人角色時旗標會留著,之後角色改回助理,薪資權限就自己回來,沒有人重新勾過。
    patch.can_manage_payroll = false;
  }

  const upd = await admin.from("profiles").update(patch).eq("id", data.user_id);
  if (upd.error) return { ok: false, error: upd.error.message };

  void noteActivity({ target: links.adminPerson(data.user_id) });
  // 角色可能變了 → 已綁定 LINE 的人把 Rich Menu 換成新角色的(失敗只 log)
  after(async () => {
    try {
      const { data: binding } = await admin
        .from("line_bindings")
        .select("line_user_id")
        .eq("profile_id", data.user_id)
        .maybeSingle();
      if (binding?.line_user_id) {
        const { linkRoleRichMenu } = await import("@/lib/line/richmenu");
        await linkRoleRichMenu(binding.line_user_id as string, data.role);
        if (data.role === "owner") {
          const { syncOwnerApprovalMenus } = await import(
            "@/lib/line/pending-menu"
          );
          await syncOwnerApprovalMenus();
        }
      }
    } catch (e) {
      console.error("[staff] rich menu 重掛失敗:", e);
    }
  });

  revalidateAccounts();
  return { ok: true };
}

export async function resetPasswordAction(
  _prev: StaffActionResult | undefined,
  formData: FormData,
): Promise<StaffActionResult> {
  const auth = await requireManager();
  if (!auth.ok) return { ok: false, error: auth.error };

  const userId = String(formData.get("user_id") ?? "");
  const password = String(formData.get("password") ?? "");
  if (!userId) return { ok: false, error: "缺少使用者 ID" };
  void noteActivity({ target: links.adminPerson(userId) });
  if (password.length < 6) {
    return { ok: false, fieldErrors: { password: ["密碼至少 6 碼"] } };
  }

  const admin = createServiceClient();
  // 重設別人的密碼 = 可以用那個人的身分登入 → 不能重設權限比自己大的人
  // (核定人;或有薪資權限的助理,而自己沒有)。改自己的不受限。
  const isSelf = userId === auth.currentUserId;
  if (!isSelf && auth.role !== "owner") {
    const target = await loadTarget(admin, userId);
    if (!target) return { ok: false, error: "找不到這位人員" };
    const manager = {
      role: auth.role,
      hasPayroll: await hasPayrollAccess({ id: auth.currentUserId, role: auth.role }),
    };
    if (!canResetPassword(manager, target, isSelf)) {
      return {
        ok: false,
        error:
          target.role === "owner"
            ? STAFF_RULE_MESSAGE.resetOwner
            : STAFF_RULE_MESSAGE.resetPayroll,
      };
    }
  }
  const upd = await admin.auth.admin.updateUserById(userId, { password });
  if (upd.error) return { ok: false, error: upd.error.message };

  return { ok: true };
}

/**
 * 設定某人的 LINE 通知分類開關(migration-2.28)。
 * 只有老闆 / 辦公室助理可操作;寫入走 service-role(line_bindings RLS 只准
 * 本人動自己那列,管理端統一從這裡過 requireManager 後代寫)。
 * 對方還沒綁定 LINE 也能先設定(建一列 line_user_id 為 null 的 row),
 * 綁定完成後設定直接生效。
 */
export async function setNotificationPrefsAction(input: {
  userId: string;
  prefs: Record<string, boolean>;
}): Promise<StaffActionResult> {
  const auth = await requireManager();
  if (!auth.ok) return { ok: false, error: auth.error };

  const parsed = z
    .object({
      userId: z.string().uuid(),
      prefs: z.record(z.string(), z.boolean()),
    })
    .safeParse(input);
  if (!parsed.success) return { ok: false, error: "輸入格式錯誤" };

  // 只收合法分類 key,其他丟掉(防手殘或惡意欄位塞進 jsonb)
  const cleaned: Record<string, boolean> = {};
  for (const key of CATEGORY_KEYS) {
    const v = parsed.data.prefs[key];
    if (typeof v === "boolean") cleaned[key] = v;
  }

  const admin = createServiceClient();
  const { error } = await admin.from("line_bindings").upsert(
    {
      profile_id: parsed.data.userId,
      notification_prefs: cleaned,
    },
    { onConflict: "profile_id" },
  );
  if (error) return { ok: false, error: "儲存失敗：" + error.message };

  revalidateAccounts();
  revalidatePath("/account");
  return { ok: true };
}

export async function toggleActiveAction(formData: FormData): Promise<StaffActionResult> {
  const auth = await requireManager();
  if (!auth.ok) return { ok: false, error: auth.error };

  const userId = String(formData.get("user_id") ?? "");
  const next = formData.get("next") === "true";
  if (!userId) return { ok: false, error: "缺少使用者 ID" };
  void noteActivity({ target: links.adminPerson(userId), detail: next ? "啟用" : "停用" });
  const res = await setAccountActive(
    createServiceClient(),
    { id: auth.currentUserId, role: auth.role },
    userId,
    next,
  );
  if (!res.ok) return res;

  revalidateAccounts();
  return { ok: true };
}

// (2026-09-13)人員管理頁原本的簽核規則開關(雙簽 → 審閱關)都已拿掉:
// 審閱人的加簽跟流程無關,沒有需要開關的規則。app_settings 表留著給之後的設定用。
