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
