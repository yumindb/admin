import type { createServiceClient } from "@/lib/supabase/server";
import type { PermSubject } from "@/lib/staff/manage-rules";
import type { PermOverride } from "./effective";

/** 某個人的角色與個人設定(service role 讀;呼叫前要先驗過操作者)。找不到人回 null,讀不到就 throw */
export async function loadPermSubject(
  admin: ReturnType<typeof createServiceClient>,
  userId: string,
): Promise<PermSubject | null> {
  const [person, rows] = await Promise.all([
    admin.from("profiles").select("role").eq("id", userId).maybeSingle(),
    admin.from("user_perm_overrides").select("perm_key, effect").eq("user_id", userId),
  ]);
  const error = person.error ?? rows.error;
  if (error) throw new Error("讀取權限失敗：" + error.message);
  if (!person.data) return null;
  return { role: person.data.role as string, overrides: (rows.data ?? []) as PermOverride[] };
}
