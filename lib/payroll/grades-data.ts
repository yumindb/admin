import { cache } from "react";
import { createServiceClient } from "@/lib/supabase/server";
import type { UserRole } from "@/lib/types";
import type { GradeChange } from "./grades";

/**
 * 職等紀錄的讀取(migration-2.67),全部 service role — 登入者的連線讀不到這張表。
 * **呼叫前頁面 / action 要先驗過**(payroll.totals,或只讀自己的)。
 */
type Row = {
  id: string;
  employee_id: string;
  from_grade: number | null;
  to_grade: number;
  reason: string;
  status: GradeChange["status"];
  proposed_on: string;
  decided_on: string | null;
  proposer: { full_name: string } | null;
  decider: { full_name: string } | null;
};
const COLUMNS =
  "id, employee_id, from_grade, to_grade, reason, status, proposed_on, decided_on, proposer:profiles!grade_changes_proposed_by_fkey(full_name), decider:profiles!grade_changes_decided_by_fkey(full_name)";

const toChange = (r: Row): GradeChange => ({
  id: r.id,
  employee_id: r.employee_id,
  from: r.from_grade,
  to: r.to_grade,
  reason: r.reason,
  status: r.status,
  proposedBy: r.proposer?.full_name ?? null,
  proposedOn: r.proposed_on,
  decidedBy: r.decider?.full_name ?? null,
  decidedOn: r.decided_on,
});

export function isMissingGrades(e: { code?: string } | null | undefined): boolean {
  return e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "PGRST202";
}

/** 由新到舊。沒給 employeeId = 全部的人;null = 資料庫還沒更新 */
export async function loadGradeChanges(employeeId?: string): Promise<GradeChange[] | null> {
  let q = createServiceClient().from("grade_changes").select(COLUMNS).order("created_at", { ascending: false }).limit(1000);
  if (employeeId) q = q.eq("employee_id", employeeId);
  const { data, error } = await q.returns<Row[]>();
  if (isMissingGrades(error)) return null;
  if (error) throw new Error("讀取職等失敗：" + error.message);
  return (data ?? []).map(toChange);
}

/** 自己核定過的職等(「我的資料」用);讀不到就當沒有 */
export async function loadMyGrade(employeeId: string): Promise<number | null> {
  const { data, error } = await createServiceClient()
    .from("grade_changes")
    .select("to_grade")
    .eq("employee_id", employeeId)
    .eq("status", "approved")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error && !isMissingGrades(error)) console.error("[grades] 讀自己的職等失敗:", error.message);
  return (data?.to_grade as number | undefined) ?? null;
}

/** 等核定人核定的職等有幾件;其他人一律 0。同一個 request 只查一次 */
export const loadGradeTodo = cache(async (actor: { id: string; role: UserRole }): Promise<number> => {
  if (actor.role !== "owner") return 0;
  const { data, error } = await createServiceClient().rpc("staff_todo", { p_uid: actor.id });
  if (error) {
    if (!isMissingGrades(error)) console.error("[grades] 讀待辦數字失敗:", error.message);
    return 0;
  }
  return Number((data as { grades?: number } | null)?.grades) || 0;
});

/** 可以提出調整職等的人:登記的協理,和核定人自己 */
export async function canProposeGrade(actor: { id: string; role: UserRole }): Promise<boolean> {
  if (actor.role === "owner") return true;
  if (actor.role === "site_supervisor") return false;
  const { data } = await createServiceClient().from("employees").select("duties, is_active").eq("id", actor.id).maybeSingle();
  return data?.is_active === true && ((data.duties as string[] | null) ?? []).includes("deputy");
}
