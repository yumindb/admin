import { getActor } from "@/lib/auth/require-role";
import { permDef } from "@/lib/modules";
import { createServiceClient } from "@/lib/supabase/server";
import { checkOverrideChange } from "./rules";

/**
 * 改某個人的個人權限(開通 / 關閉 / 取消)。只能在伺服器端呼叫(server action 裡),
 * 寫入用 service role;「誰能改誰的什麼」在 lib/perms/rules.ts,這裡每次都重新驗一次。
 *
 * 過渡期:有 legacyColumn 的權限(薪資金額 = profiles.can_manage_payroll)的「開通 / 取消」
 * 是寫那個欄位 — 資料庫的 trigger 會同步成 user_perm_overrides 的一列(migration-2.48),
 * 2.48 還沒跑的環境也照樣有效。「關閉」與其他權限直接寫 user_perm_overrides。
 */
export type SetPermResult = { ok: true } | { ok: false; error: string };

const fail = (error: string): SetPermResult => ({ ok: false, error });

function isMissingTable(error: { code?: string; message?: string }): boolean {
  return (
    error.code === "PGRST205" ||
    error.code === "42P01" ||
    /Could not find the table/i.test(error.message ?? "")
  );
}

export async function setPermOverride(input: {
  targetUserId: string;
  permKey: string;
  effect: "grant" | "deny" | null;
  note?: string;
}): Promise<SetPermResult> {
  let actor;
  try {
    actor = await getActor();
  } catch {
    return fail("請先登入");
  }

  const admin = createServiceClient();
  const { data: target, error: targetErr } = await admin
    .from("profiles")
    .select("id, role")
    .eq("id", input.targetUserId)
    .maybeSingle();
  if (targetErr) return fail("讀取人員失敗:" + targetErr.message);
  if (!target) return fail("找不到這位人員");

  const rule = checkOverrideChange({
    actor: { id: actor.id, role: actor.role },
    target: { id: target.id as string, role: target.role as string },
    permKey: input.permKey,
    effect: input.effect,
  });
  if (!rule.ok) return fail(rule.error);

  const def = permDef(input.permKey)!;

  if (def.legacyColumn && input.effect !== "deny") {
    // 開通 / 取消開通:寫舊欄位,trigger 同步。取消時連同可能存在的「關閉」一起清掉。
    const { error } = await admin
      .from("profiles")
      .update({ [def.legacyColumn]: input.effect === "grant" })
      .eq("id", target.id);
    if (error) return fail("儲存失敗:" + error.message);
    if (input.effect === "grant") {
      // 補上「誰開的」(trigger 裡拿不到操作者);表還沒建立就算了
      await admin
        .from("user_perm_overrides")
        .update({ granted_by: actor.id, ...(input.note ? { note: input.note } : {}) })
        .eq("user_id", target.id)
        .eq("perm_key", def.key)
        .eq("effect", "grant");
    } else {
      await admin
        .from("user_perm_overrides")
        .delete()
        .eq("user_id", target.id)
        .eq("perm_key", def.key);
    }
    return { ok: true };
  }

  if (input.effect === null) {
    const { error } = await admin
      .from("user_perm_overrides")
      .delete()
      .eq("user_id", target.id)
      .eq("perm_key", def.key);
    if (error && !isMissingTable(error)) return fail("儲存失敗:" + error.message);
    return { ok: true };
  }

  const { error } = await admin.from("user_perm_overrides").upsert(
    {
      user_id: target.id,
      perm_key: def.key,
      effect: input.effect,
      granted_by: actor.id,
      note: input.note ?? null,
    },
    { onConflict: "user_id,perm_key" },
  );
  if (error) {
    if (isMissingTable(error)) {
      return fail("個人權限的資料表還沒建立(migration-2.48 尚未執行),請先跟 Evelyn 說");
    }
    return fail("儲存失敗:" + error.message);
  }
  return { ok: true };
}
