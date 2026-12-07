import { PERMS, SYSTEM_ADMIN_PERMS, permDef, roleDefaultPerms } from "@/lib/modules";

/**
 * 有效權限的計算(純函式,沒有 I/O;資料庫那邊的對應是 has_perm(),migration-2.48)。
 *
 *   有效權限 = (角色預設 ∪ 個人開通) − 個人關閉        ← 關閉優先
 *            ∪ 系統管理者名單帶來的權限(環境變數,不存資料庫)
 *
 * - 角色預設寫在 lib/modules.ts;個人開通 / 關閉是 user_perm_overrides 的列。
 * - 清單裡沒有的 key 一律忽略(手動塞進資料庫的怪 key 不會生效)。
 * - envOnly 的權限(系統監控)只看系統管理者名單,資料庫的開通 / 關閉對它無效。
 */
export type PermOverride = {
  perm_key: string;
  effect: "grant" | "deny";
};

export type PermSet = ReadonlySet<string>;

export function effectivePerms(input: {
  role: string | null | undefined;
  overrides?: readonly PermOverride[];
  systemAdmin?: boolean;
}): Set<string> {
  const set = new Set<string>(roleDefaultPerms(input.role));
  const overrides = (input.overrides ?? []).filter((o) => {
    const def = permDef(o.perm_key);
    return def !== undefined && !def.envOnly;
  });
  for (const o of overrides) if (o.effect === "grant") set.add(o.perm_key);
  for (const o of overrides) if (o.effect === "deny") set.delete(o.perm_key);
  if (input.systemAdmin) for (const k of SYSTEM_ADMIN_PERMS) set.add(k);
  return set;
}

/** 清單上所有的權限 key(順序固定) */
export function allPermKeys(): string[] {
  return PERMS.map((p) => p.key);
}
