/**
 * 帳號管理(/accounts)的「誰可以動誰」規則 — 純函式,畫面與 server action 共用。
 *
 * 原則:**不能透過帳號管理拿到比自己大的權限。**
 * 辦公室助理與核定人都能管理人員,但助理以前可以
 *   (1) 把任何人(包含自己)的角色改成核定人、或直接新增一個核定人帳號;
 *   (2) 重設核定人的密碼(然後用那組密碼登入);
 *   (3) 停用核定人的帳號;
 *   (4) 重設「可處理薪資」助理的密碼(然後登入看薪資金額)。
 * 2026-12-07 起這四條都只有權限不低於對方的人能做。
 *
 * 畫面上藏按鈕只是體貼,真正的防線在 app/(app)/accounts/actions.ts。
 */
export type StaffManager = {
  role: string;
  /** 這個人自己看不看得到薪資金額(核定人,或被勾了「可處理薪資」的助理) */
  hasPayroll: boolean;
};

export type StaffTarget = {
  role: string;
  /** profiles.can_manage_payroll(欄位不存在的環境一律 false) */
  canManagePayroll: boolean;
};

const OWNER = "owner";

/** 這個角色可不可以由這位管理者指派(新增帳號、或把別人改成這個角色) */
export function canAssignRole(managerRole: string, newRole: string): boolean {
  return newRole !== OWNER || managerRole === OWNER;
}

/** 把 target 的角色改成 newRole 可不可以(沒改角色一律可以) */
export function canChangeRole(
  managerRole: string,
  targetRole: string,
  newRole: string,
): boolean {
  if (newRole === targetRole) return true;
  if (managerRole === OWNER) return true;
  // 改成核定人、或把核定人改掉,都只有核定人能做
  return newRole !== OWNER && targetRole !== OWNER;
}

/** 對方的權限比這位管理者大(核定人;或有薪資權限而管理者沒有) */
export function outranks(manager: StaffManager, target: StaffTarget): boolean {
  if (manager.role === OWNER) return false;
  if (target.role === OWNER) return true;
  return target.role === "office_staff" && target.canManagePayroll && !manager.hasPayroll;
}

/** 可不可以重設對方的密碼(改自己的不受限 — 本來就能在「我的帳號」改) */
export function canResetPassword(
  manager: StaffManager,
  target: StaffTarget,
  isSelf: boolean,
): boolean {
  return isSelf || !outranks(manager, target);
}

/** 可不可以停用 / 啟用對方的帳號(自己的另外擋,不在這裡) */
export function canToggleActive(managerRole: string, targetRole: string): boolean {
  return managerRole === OWNER || targetRole !== OWNER;
}

export const STAFF_RULE_MESSAGE = {
  assignOwner: "只有核定人可以新增核定人帳號，或把人改成核定人",
  changeOwner: "核定人的角色只有核定人可以改",
  resetOwner: "核定人的密碼只有核定人可以重設",
  resetPayroll: "這位同事可以處理薪資，他的密碼只有核定人或同樣有薪資權限的人可以重設",
  toggleOwner: "核定人的帳號只有核定人可以停用或啟用",
} as const;
