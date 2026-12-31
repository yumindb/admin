import type { UserRole } from "@/lib/types";

/**
 * 員工名冊(employees,migration-2.54)的共用定義 — 純資料,畫面與伺服器都能用。
 *
 * 員工 ≠ 帳號:人事 → 人員管理列的是全部員工(有沒有登入帳號都在),系統 → 帳號管理列的是登入帳號。
 * **兩邊是同一個人 ⟺ employees.id = profiles.id。** 出勤、班表、薪資的 user_id 都是員工 id。
 * 角色分開:帳號的角色決定能用什麼功能,員工的職務決定點名表排在哪一組。
 */

/** 可以選的職務(沿用 user_role 的值,畫面上叫職務) */
export const JOB_ROLES = ["field_assistant", "site_supervisor", "office_staff"] as const;
export type JobRole = (typeof JOB_ROLES)[number];

export const JOB_LABEL: Record<UserRole, string> = {
  field_assistant: "現場人員",
  site_supervisor: "工地主任",
  office_staff: "辦公室",
  // 下面兩個不給新選,只有原本就有出勤或薪資資料的帳號帶進來時才會出現
  owner: "負責人",
  reviewer: "審閱人",
};

export function isJobRole(v: unknown): v is JobRole {
  return typeof v === "string" && (JOB_ROLES as readonly string[]).includes(v);
}

/** 新開帳號時,這個角色的人預設要不要一起加進員工名冊 */
export function joinsEmployeesByDefault(role: string): boolean {
  return isJobRole(role);
}

/** 帳號管理、人員管理的下拉選單用:還沒連到另一邊的人 */
export type LinkOption = { id: string; name: string; role: string; phone: string | null; hint: string };

export type LinkBlock = "no-payroll" | null;

/**
 * 把員工連到一個已經有的帳號:那個帳號登入後看得到這位員工的薪資單。
 * 所以員工名下已經有薪資資料時,只有看得到薪資的人可以連(不然助理可以把別人的薪資單連到自己帳號)。
 */
export function linkBlock(input: { hasPayData: boolean; managerHasPayroll: boolean }): LinkBlock {
  return input.hasPayData && !input.managerHasPayroll ? "no-payroll" : null;
}

export const LINK_BLOCK_MESSAGE: Record<Exclude<LinkBlock, null>, string> = {
  "no-payroll": "這位員工已經有薪資資料，連到帳號後對方看得到薪資單，要由核定人或可處理薪資的人來連",
};

/* ------------------------------------------------------------------ */
/* 協理、會計、直屬主管、季績效獎金(migration-2.57)                          */
/* ------------------------------------------------------------------ */

/**
 * 公司職務(可以都沒有,也可以兩個都是)。
 * **只是登記「誰是什麼」,不會多給任何權限** — 權限看帳號的角色與 lib/perms。
 */
export const DUTIES = ["deputy", "accountant"] as const;
export type Duty = (typeof DUTIES)[number];

export const DUTY_LABEL: Record<Duty, string> = { deputy: "協理", accountant: "會計" };

/** 資料庫讀出來的 → 認得的職務,照固定順序 */
export function parseDuties(raw: unknown): Duty[] {
  return Array.isArray(raw) ? DUTIES.filter((d) => raw.includes(d)) : [];
}

/**
 * 系統權限級別(employees.tier,migration-2.58),分法照 Phil 的人事系統。
 * **現在只是登記,不要拿它判斷權限** — 收據、財務、AI 助理開放時才接;
 * 級別 4 也不等於核定人(核定看帳號的角色)。
 */
export const TIERS = [1, 2, 3, 4] as const;
export type Tier = (typeof TIERS)[number];

export const TIER_CAN: Record<Tier, string> = {
  1: "打卡、回報、個人資料、材料簽收",
  2: "同 1，加上收據上傳、AI 助理",
  3: "同 2，加上財務",
  4: "全部功能",
};

/** 資料庫讀出來的 → 1–4;認不得的當 1 */
export function parseTier(raw: unknown): Tier {
  return TIERS.find((t) => t === raw) ?? 1;
}

export type SupervisorLink = { id: string; supervisorId: string | null };

/** 把 employeeId 的直屬主管設成 supervisorId 會不會繞成一圈(A 的主管是 B、B 的主管又是 A) */
export function makesSupervisorLoop(
  links: readonly SupervisorLink[],
  employeeId: string,
  supervisorId: string,
): boolean {
  const next = new Map(links.map((l) => [l.id, l.supervisorId]));
  const seen = new Set<string>();
  for (let at: string | null = supervisorId; at && !seen.has(at); at = next.get(at) ?? null) {
    if (at === employeeId) return true;
    seen.add(at);
  }
  return false;
}

/** 直屬主管現在能不能當主管:離職、帳號停用、資料不見了,都要請人改選 */
export type SupervisorIssue = "missing" | "left" | "account-off" | null;

export function supervisorIssue(
  supervisor: { isActive: boolean; account: { isActive: boolean } | null } | undefined,
): SupervisorIssue {
  if (!supervisor) return "missing";
  if (!supervisor.isActive) return "left";
  return supervisor.account && !supervisor.account.isActive ? "account-off" : null;
}

export const SUPERVISOR_ISSUE_LABEL: Record<Exclude<SupervisorIssue, null>, string> = {
  missing: "找不到這個人",
  left: "已離職",
  "account-off": "帳號已停用",
};
