import { roleDefaultPerms } from "@/lib/modules";
import { effectivePerms, type PermOverride } from "@/lib/perms/effective";

/**
 * 帳號管理(/accounts)的「誰可以動誰」規則 — 純函式,畫面與 server action 共用。
 *
 * 原則:**不能透過帳號管理拿到自己沒有的權限。**
 * 辦公室助理與核定人都能管理帳號,但助理不能:
 *   (1) 把任何人(包含自己)改成核定人、把核定人改掉、新增核定人帳號;
 *   (2) 停用核定人的帳號;
 *   (3) 重設「比自己多」的人的密碼(然後用那組密碼登入):核定人、有單獨打開而自己沒有的功能的人、
 *       或有「自己被關掉的功能」的人;
 *   (4) 開一個新帳號、或把人換成某個角色,而那個角色預設有自己被關掉的功能。
 *
 * 畫面上藏按鈕只是體貼,真正的防線在 app/(app)/accounts/actions.ts。
 */
export type PermSubject = { role: string; overrides: readonly PermOverride[] };

const OWNER = "owner";

const keysOf = (p: PermSubject, effect: PermOverride["effect"]) =>
  p.overrides.filter((o) => o.effect === effect).map((o) => o.perm_key);

/** 這個角色可不可以由這位管理者指派(新增帳號、或把別人改成這個角色) */
export function canAssignRole(manager: PermSubject, newRole: string): boolean {
  if (manager.role === OWNER) return true;
  if (newRole === OWNER) return false;
  const byDefault = new Set(roleDefaultPerms(newRole));
  return !keysOf(manager, "deny").some((k) => byDefault.has(k));
}

/** 把 targetRole 的人改成 newRole 可不可以(沒改角色一律可以) */
export function canChangeRole(manager: PermSubject, targetRole: string, newRole: string): boolean {
  if (newRole === targetRole) return true;
  if (manager.role === OWNER) return true;
  return targetRole !== OWNER && canAssignRole(manager, newRole);
}

/** 對方有這位管理者沒有的東西(見檔頭 (3)) */
export function outranks(manager: PermSubject, target: PermSubject): boolean {
  if (manager.role === OWNER) return false;
  if (target.role === OWNER) return true;
  const mine = effectivePerms(manager);
  const theirs = effectivePerms(target);
  return (
    keysOf(target, "grant").some((k) => theirs.has(k) && !mine.has(k)) ||
    keysOf(manager, "deny").some((k) => theirs.has(k))
  );
}

/** 可不可以重設對方的密碼(改自己的不受限 — 本來就能在「我的帳號」改) */
export function canResetPassword(manager: PermSubject, target: PermSubject, isSelf: boolean): boolean {
  return isSelf || !outranks(manager, target);
}

/** 可不可以停用 / 啟用對方的帳號(自己的另外擋,不在這裡) */
export function canToggleActive(managerRole: string, targetRole: string): boolean {
  return managerRole === OWNER || targetRole !== OWNER;
}

export const STAFF_RULE_MESSAGE = {
  assignOwner: "只有核定人可以新增核定人帳號，或把人改成核定人",
  assignRole: "這個角色有你沒有的功能，請核定人來設定",
  changeOwner: "核定人的角色只有核定人可以改",
  resetOwner: "核定人的密碼只有核定人可以重設",
  resetMore: "這位同事有你沒有的功能，他的密碼要請核定人重設",
  toggleOwner: "核定人的帳號只有核定人可以停用或啟用",
} as const;

/** 不能指派這個角色時要說的話 */
export function assignRoleMessage(newRole: string): string {
  return newRole === OWNER ? STAFF_RULE_MESSAGE.assignOwner : STAFF_RULE_MESSAGE.assignRole;
}
