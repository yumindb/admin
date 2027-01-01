import { canHandleRequests } from "@/lib/requests/data";
import { createServiceClient } from "@/lib/supabase/server";
import type { UserRole } from "@/lib/types";

/**
 * 報到與員工資料裡,誰看得到什麼(業主定的規則,2026-12)。能進這個功能的人都可以產生報到連結、看進度;另外:
 *   review 協理、會計以上:看本人填的(號碼遮住)、核薪、退回。看完整號碼和證件會留紀錄
 *   handle 會計、可處理薪資的人、核定人:確認到職、加保、員工基本資料、健康資料、體檢報告
 *   approve 核定人
 * 工地主任的帳號一律不行(連功能都看不到)。
 */
export type OnboardingAccess = { review: boolean; handle: boolean; approve: boolean };
type Who = { id: string; role: UserRole };

export async function onboardingAccess(actor: Who): Promise<OnboardingAccess> {
  if (actor.role === "site_supervisor") return { review: false, handle: false, approve: false };
  const handle = await canHandleRequests(actor);
  if (handle) return { review: true, handle, approve: actor.role === "owner" };
  const { data } = await createServiceClient().from("employees").select("duties, is_active").eq("id", actor.id).maybeSingle();
  const deputy = data?.is_active === true && ((data.duties as string[] | null) ?? []).includes("deputy");
  return { review: deputy, handle: false, approve: false };
}

/** 急救資料:工地主任、會計、可處理薪資的人、核定人。協理、領班、一般助理都不行 */
export async function canSeeFirstAid(actor: Who): Promise<boolean> {
  return actor.role === "site_supervisor" || canHandleRequests(actor);
}

export const REVIEW_ONLY = "這個動作只有協理、會計和核定人能做";
export const DETAILS_ONLY = "這個動作只有會計和可處理薪資的人能做";
export const APPROVE_ONLY = "只有核定人可以核定";
export const FIRST_AID_ONLY = "急救資料只有工地主任、會計和核定人看得到";
