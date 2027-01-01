import { createServiceClient } from "@/lib/supabase/server";
import { overrideSummary } from "@/lib/admin/perm-view";
import { emailToUsername } from "@/lib/auth/username";
import { canHandleLeaving } from "@/lib/leaving/access";
import { ALL_ROLES, modPerm } from "@/lib/modules";
import type { NotificationPrefs } from "@/lib/notifications/prefs";
import type { PermOverride } from "@/lib/perms/effective";
import { requirePage } from "@/lib/perms/page";
import type { Profile, UserRole } from "@/lib/types";
import { JOB_LABEL, type LinkOption } from "@/lib/staff/employees";
import { canAssignRole, canResetPassword, canToggleActive } from "@/lib/staff/manage-rules";
import { AdminTabsMobile } from "../admin/admin-ui";
import { AccountManager } from "./account-manager";

export type StaffRow = Profile & {
  email: string | null;
  username: string | null;
  last_sign_in_at: string | null;
  /** LINE 綁定狀態(migration-2.27;表不存在時皆為未綁定) */
  line_bound: boolean;
  /** 通知分類開關(migration-2.28;null = 從未設定 → 角色預設) */
  notification_prefs: NotificationPrefs | null;
  /** 正在看的人可不可以重設他的密碼、停用他(lib/staff/manage-rules.ts) */
  can_reset: boolean;
  can_toggle: boolean;
  /** 連到哪位員工(migration-2.54);null = 這個帳號不在員工名冊裡 */
  employee_name: string | null;
  /** 「開通 1 項」;null = 權限完全照角色。看不到權限頁的人一律 null */
  adjusted: string | null;
};

const ROLE_ORDER: UserRole[] = [
  "owner",
  "office_staff",
  "reviewer",
  "site_supervisor",
  "field_assistant",
];

type SearchParams = Promise<{ new?: string; show?: string }>;

/**
 * /accounts 帳號管理(系統)— 登入用的帳號:角色、密碼、停用、LINE 通知、個人權限。
 * 員工資料(職務、公司、薪制、離職)在人事的 /staff。2026-12-21 從 /staff 拆出來。
 */
export default async function AccountsPage({ searchParams }: { searchParams: SearchParams }) {
  const { actor, perms } = await requirePage("/accounts");
  const { new: newFor, show } = await searchParams;

  const admin = createServiceClient();
  const canSeePerms = perms.has(modPerm("admin"));
  // 系統管理者不是核定人 / 助理時看得到名單,但不能改
  const canManage = actor.role === "owner" || actor.role === "office_staff";
  // 停用 / 啟用只給會計以上(業主定的規則)
  const canDisable = canManage && (await canHandleLeaving(actor));
  const [profilesRes, usersRes, { data: bindings }, employeesRes, overridesRes] =
    await Promise.all([
      admin.from("profiles").select("*").order("full_name", { ascending: true }),
      admin.auth.admin.listUsers({ page: 1, perPage: 1000 }),
      // migration-2.27 沒跑時 query 會錯,data 為 null → 全視為未綁定
      admin.from("line_bindings").select("profile_id, line_user_id, notification_prefs"),
      admin.from("employees").select("id, full_name, role, phone, company, is_active").order("full_name"),
      admin.from("user_perm_overrides").select("user_id, perm_key, effect"),
    ]);
  if (profilesRes.error) throw new Error(`讀取帳號失敗：${profilesRes.error.message}`);
  // 讀不到時不能當成「沒有調整」— 畫面會說謊
  if (overridesRes.error) throw new Error(`讀取個人權限失敗：${overridesRes.error.message}`);

  const userById = new Map((usersRes.data?.users ?? []).map((u) => [u.id, u]));
  const bindingById = new Map(
    (bindings ?? []).map((b) => [
      b.profile_id as string,
      { bound: Boolean(b.line_user_id), prefs: (b.notification_prefs as NotificationPrefs | null) ?? null },
    ]),
  );
  const employeeById = new Map((employeesRes.data ?? []).map((e) => [e.id as string, e]));
  const overridesByUser = new Map<string, PermOverride[]>();
  for (const o of (overridesRes.data ?? []) as (PermOverride & { user_id: string })[]) {
    (overridesByUser.get(o.user_id) ?? overridesByUser.set(o.user_id, []).get(o.user_id)!).push(o);
  }

  const manager = { role: actor.role, overrides: overridesByUser.get(actor.id) ?? [] };

  const profiles = (profilesRes.data ?? []) as Profile[];
  const staff: StaffRow[] = profiles.map((p) => {
    const email = userById.get(p.id)?.email ?? null;
    const binding = bindingById.get(p.id);
    const overrides = overridesByUser.get(p.id) ?? [];
    return {
      ...p,
      is_active: p.is_active ?? true,
      email,
      username: emailToUsername(email),
      last_sign_in_at: userById.get(p.id)?.last_sign_in_at ?? null,
      line_bound: binding?.bound ?? false,
      notification_prefs: binding?.prefs ?? null,
      can_reset: canManage && canResetPassword(manager, { role: p.role, overrides }, p.id === actor.id),
      can_toggle: canDisable && canToggleActive(actor.role, p.role),
      employee_name: (employeeById.get(p.id)?.full_name as string | undefined) ?? null,
      adjusted: canSeePerms ? overrideSummary(overrides) : null,
    };
  });

  const byRole = Object.fromEntries(ROLE_ORDER.map((r) => [r, staff.filter((s) => s.role === r)])) as Record<
    UserRole,
    StaffRow[]
  >;

  // 還沒有帳號的在職員工:新增帳號、連結時選
  const accountIds = new Set(profiles.map((p) => p.id));
  const freeEmployees: LinkOption[] = (employeesRes.data ?? [])
    .filter((e) => e.is_active && !accountIds.has(e.id as string))
    .map((e) => ({
      id: e.id as string,
      name: e.full_name as string,
      role: e.role as string,
      phone: (e.phone as string | null) ?? null,
      hint: JOB_LABEL[e.role as UserRole] ?? "",
    }));

  return (
    <div className="mx-auto max-w-7xl">
      {canSeePerms && <AdminTabsMobile active="accounts" />}
      <AccountManager
        currentUserId={actor.id}
        currentUserRole={actor.role}
        staffByRole={byRole}
        lockedRoles={ALL_ROLES.filter((r) => !canAssignRole(manager, r))}
        canSeePerms={canSeePerms}
        freeEmployees={freeEmployees}
        initialNever={show === "never"}
        newFor={freeEmployees.some((e) => e.id === newFor) ? newFor! : null}
      />
    </div>
  );
}
