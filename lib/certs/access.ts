import { canHandleRequests } from "@/lib/requests/data";
import { createServiceClient } from "@/lib/supabase/server";
import type { UserRole } from "@/lib/types";

/**
 * 別人的證照誰看得到(業主定的規則,2026-12:關係到隱私,只給本人和會計以上):
 *   manage 登記的會計、可處理薪資的人、核定人:確認、退回、登記送訓,體檢報告也看得到
 *   view   登記的協理:看名單和檔案,體檢報告除外
 * 工地主任的帳號一律只有自己的。
 */
export type CertAccess = "manage" | "view" | null;

export async function certAccess(actor: { id: string; role: UserRole }): Promise<CertAccess> {
  if (actor.role === "site_supervisor") return null;
  if (await canHandleRequests(actor)) return "manage";
  const { data } = await createServiceClient().from("employees").select("duties, is_active").eq("id", actor.id).maybeSingle();
  return data?.is_active === true && ((data.duties as string[] | null) ?? []).includes("deputy") ? "view" : null;
}

export const CERT_MANAGER_ONLY = "這個動作只有會計和可處理薪資的人能做";
