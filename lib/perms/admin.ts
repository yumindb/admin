import { getActor } from "@/lib/auth/require-role";
import { createServiceClient } from "@/lib/supabase/server";
import type { PermOverride } from "./effective";
import { planAccessChange } from "./plan";

/**
 * 對某個人打開 / 關掉一個功能。只能在伺服器端呼叫(server action 裡),寫入用 service role;
 * 「誰能改誰的什麼」在 lib/perms/rules.ts,要改哪幾列在 lib/perms/plan.ts,這裡每次都重新算一次。
 */
export type SetPermResult = { ok: true; changed: number } | { ok: false; error: string };

const fail = (error: string): SetPermResult => ({ ok: false, error });

export async function setAccess(input: {
  targetUserId: string;
  permKey: string;
  open: boolean;
  note?: string;
}): Promise<SetPermResult> {
  let actor;
  try {
    actor = await getActor();
  } catch {
    return fail("請先登入");
  }

  const admin = createServiceClient();
  const [person, rows] = await Promise.all([
    admin.from("profiles").select("id, role").eq("id", input.targetUserId).maybeSingle(),
    admin.from("user_perm_overrides").select("perm_key, effect").eq("user_id", input.targetUserId),
  ]);
  if (person.error || rows.error) {
    return fail("讀取失敗：" + (person.error ?? rows.error)!.message);
  }
  if (!person.data) return fail("找不到這位人員");
  const target = { id: person.data.id as string, role: person.data.role as string };

  const plan = planAccessChange({
    actor: { id: actor.id, role: actor.role },
    target,
    overrides: (rows.data ?? []) as PermOverride[],
    permKey: input.permKey,
    open: input.open,
  });
  if (!plan.ok) return fail(plan.error);

  const upserts = plan.writes.filter((w) => w.effect !== null);
  const deletes = plan.writes.filter((w) => w.effect === null).map((w) => w.permKey);
  if (upserts.length > 0) {
    const { error } = await admin.from("user_perm_overrides").upsert(
      upserts.map((w) => ({
        user_id: target.id,
        perm_key: w.permKey,
        effect: w.effect,
        granted_by: actor.id,
        note: input.note ?? null,
      })),
      { onConflict: "user_id,perm_key" },
    );
    if (error) return fail("儲存失敗：" + error.message);
  }
  if (deletes.length > 0) {
    const { error } = await admin
      .from("user_perm_overrides")
      .delete()
      .eq("user_id", target.id)
      .in("perm_key", deletes);
    if (error) return fail("儲存失敗：" + error.message);
  }
  return { ok: true, changed: plan.writes.length };
}

/**
 * 換角色之後整理個人設定:單獨打開的一律收回(新角色要什麼重新給),
 * 單獨關掉的只留「新角色預設有」的那幾項。
 */
export async function resetGrantsAfterRoleChange(userId: string): Promise<string | null> {
  const { error } = await createServiceClient()
    .from("user_perm_overrides")
    .delete()
    .eq("user_id", userId)
    .eq("effect", "grant");
  return error ? error.message : null;
}
