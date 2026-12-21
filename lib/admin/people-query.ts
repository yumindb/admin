import { emailToUsername } from "@/lib/auth/username";
import { isSystemAdmin } from "@/lib/monitor/access";
import type { PermOverride } from "@/lib/perms/effective";
import { createServiceClient } from "@/lib/supabase/server";

/** 後台要用的人員清單(service role;呼叫前要先驗過管理員後台的權限) */
export type AdminPerson = {
  id: string;
  name: string;
  username: string | null;
  role: string;
  isActive: boolean;
  /** 最後一次輸入密碼登入 */
  lastSignIn: string | null;
  /** 在系統管理者名單上 */
  systemAdmin: boolean;
  overrides: PermOverride[];
};

export async function loadAdminPeople(): Promise<AdminPerson[]> {
  const db = createServiceClient();
  const [profiles, users, overrides] = await Promise.all([
    db.from("profiles").select("id, full_name, role, is_active"),
    db.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    db.from("user_perm_overrides").select("user_id, perm_key, effect"),
  ]);
  if (profiles.error) throw new Error(`讀取人員失敗：${profiles.error.message}`);
  // 讀不到時不能當成「沒有調整」「沒登入過」— 畫面會說謊
  if (overrides.error) throw new Error(`讀取個人權限失敗：${overrides.error.message}`);
  if (users.error) throw new Error(`讀取登入帳號失敗：${users.error.message}`);
  const userById = new Map(users.data.users.map((u) => [u.id, u]));
  const byUser = new Map<string, PermOverride[]>();
  for (const o of (overrides.data ?? []) as (PermOverride & { user_id: string })[]) {
    byUser.set(o.user_id, [...(byUser.get(o.user_id) ?? []), { perm_key: o.perm_key, effect: o.effect }]);
  }
  return (profiles.data ?? []).map((p) => {
    const user = userById.get(p.id as string);
    const username = emailToUsername(user?.email) ?? null;
    return {
      id: p.id as string,
      name: (p.full_name as string | null) || username || "（未命名）",
      username,
      role: p.role as string,
      isActive: p.is_active !== false,
      lastSignIn: user?.last_sign_in_at ?? null,
      systemAdmin: isSystemAdmin({ email: user?.email ?? null }),
      overrides: byUser.get(p.id as string) ?? [],
    };
  });
}
