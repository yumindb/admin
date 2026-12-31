import { cache } from "react";
import { authError, getActor, type Actor } from "@/lib/auth/require-role";
import { ERROR_DIGEST } from "@/lib/auth/error-codes";
import { BID_PERM } from "@/lib/bid/config";
import { bidEnabled } from "@/lib/bid/enabled";
import { FINANCE_PERM } from "@/lib/finance/config";
import { financeEnabled } from "@/lib/finance/enabled";
import { isSystemAdmin } from "@/lib/monitor/access";
import { permDef } from "@/lib/modules";
import { createClient } from "@/lib/supabase/server";
import { effectivePerms, type PermOverride, type PermSet } from "./effective";

/**
 * 伺服器端讀「這個人的有效權限」(頁面、layout、server action 用)。
 *
 *   const perms = await getPerms(actor);          // Set<string>
 *   if (await hasPerm(actor, "payroll.money")) …
 *   const actor = await requirePerm("payroll.money");   // 沒有就 throw(訊息可直接回給 client)
 *
 * 個人開通 / 關閉存在 user_perm_overrides(migration-2.48),用登入者自己的 client 讀
 * (RLS:只讀得到自己的列)。
 *
 * 表還沒建立的環境:當作沒有任何個人設定(= 角色預設),每台伺服器記 60 秒,不會每次換頁都去問一次。
 *
 * 查詢失敗(不是表不存在)時,個人設定一律當沒有 — 安全預設是嚴的那邊(角色預設還是有)。
 */
type PermActor = Pick<Actor, "id" | "role"> & { email?: string | null };

const MISSING_RECHECK_MS = 60_000;
let overridesMissingUntil = 0;

function isMissingTable(error: { code?: string; message?: string }): boolean {
  return (
    error.code === "PGRST205" ||
    error.code === "42P01" ||
    /Could not find the table/i.test(error.message ?? "")
  );
}

async function loadOverrides(actorId: string): Promise<PermOverride[]> {
  const supabase = await createClient();
  if (Date.now() >= overridesMissingUntil) {
    const { data, error } = await supabase
      .from("user_perm_overrides")
      .select("perm_key, effect")
      .eq("user_id", actorId);
    if (!error) {
      return ((data ?? []) as { perm_key: string; effect: string }[]).filter(
        (r): r is PermOverride => r.effect === "grant" || r.effect === "deny",
      );
    }
    if (!isMissingTable(error)) {
      console.error(`[perms] 讀個人權限失敗 user=${actorId} code=${error.code ?? "-"}: ${error.message}`);
      return [];
    }
    overridesMissingUntil = Date.now() + MISSING_RECHECK_MS;
  }
  return [];
}

// cache() 用參數比對 — 拆成字串,layout 與 page 傳進來的 actor 不是同一個物件也共用一次查詢
const loadPerms = cache(async function loadPerms(
  actorId: string,
  role: string,
  systemAdmin: boolean,
): Promise<PermSet> {
  const overrides = await loadOverrides(actorId);
  const perms = effectivePerms({ role, overrides, systemAdmin });
  // 財務系統、投標估價目前只在測試站:沒開的環境,這兩個權限一律當作沒有
  // (見 lib/finance/enabled.ts、lib/bid/enabled.ts)
  const off: string[] = [];
  if (perms.has(FINANCE_PERM) && !financeEnabled()) off.push(FINANCE_PERM);
  if (perms.has(BID_PERM) && !bidEnabled()) off.push(BID_PERM);
  if (off.length) {
    const without = new Set(perms);
    for (const key of off) without.delete(key);
    return without;
  }
  return perms;
});

/** 這個人的有效權限(同一個 request 只查一次) */
export async function getPerms(actor: PermActor): Promise<PermSet> {
  return loadPerms(actor.id, actor.role, isSystemAdmin({ email: actor.email ?? null }));
}

export async function hasPerm(actor: PermActor, permKey: string): Promise<boolean> {
  return (await getPerms(actor)).has(permKey);
}

/** server action / page 開頭呼叫:沒有這個權限就 throw(訊息可直接回給 client) */
export async function requirePerm(permKey: string, message?: string): Promise<Actor> {
  const actor = await getActor();
  if (!(await hasPerm(actor, permKey))) {
    throw authError(
      ERROR_DIGEST.forbidden,
      message ?? `「${permDef(permKey)?.label ?? permKey}」沒有開給你的帳號，需要的話請跟核定人說`,
    );
  }
  return actor;
}

/** 有其中任何一個就可以 */
export async function requireAnyPerm(permKeys: readonly string[], message?: string): Promise<Actor> {
  const actor = await getActor();
  const perms = await getPerms(actor);
  if (!permKeys.some((k) => perms.has(k))) {
    throw authError(
      ERROR_DIGEST.forbidden,
      message ?? `「${permDef(permKeys[0])?.label ?? permKeys[0]}」沒有開給你的帳號，需要的話請跟核定人說`,
    );
  }
  return actor;
}

/** 測試用:忘掉「表不存在」的記憶 */
export function __resetPermsCacheForTest(): void {
  overridesMissingUntil = 0;
}
