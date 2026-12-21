import { createServiceClient } from "@/lib/supabase/server";
import type { UserRole } from "@/lib/types";

/**
 * 員工名冊的讀取(service role)。
 *
 * employees 的 RLS 只讓辦公室助理與核定人讀(有電話、到職日)。工地主任的唯讀班表、日誌的今日上工
 * 也要列人,所以走伺服器、只回姓名與職務。**呼叫前頁面要先做完自己的角色檢查。**
 * 讀不到回空的(不讓整頁壞掉)。
 */
export type EmployeeEntry = {
  id: string;
  name: string;
  role: UserRole;
  company: string | null;
};

export async function loadEmployeeDirectory(opts: {
  roles?: readonly UserRole[];
  /** true = 只列在職的 */
  activeOnly: boolean;
}): Promise<EmployeeEntry[]> {
  try {
    let query = createServiceClient().from("employees").select("id, full_name, role, company").order("full_name");
    if (opts.roles) query = query.in("role", [...opts.roles]);
    if (opts.activeOnly) query = query.eq("is_active", true);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return (data ?? []).map((p) => ({
      id: p.id as string,
      name: p.full_name as string,
      role: p.role as UserRole,
      company: (p.company as string | null) ?? null,
    }));
  } catch (e) {
    console.error("[employees] 讀員工名冊失敗:", (e as Error).message);
    return [];
  }
}

/** 一批員工 id → 姓名(離職的也查得到) */
export async function loadEmployeeNames(ids?: readonly string[]): Promise<Map<string, string>> {
  if (ids && ids.length === 0) return new Map();
  try {
    let query = createServiceClient().from("employees").select("id, full_name");
    if (ids) query = query.in("id", [...ids]);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return new Map((data ?? []).map((e) => [e.id as string, e.full_name as string]));
  } catch (e) {
    console.error("[employees] 讀員工姓名失敗:", (e as Error).message);
    return new Map();
  }
}
