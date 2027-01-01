import { canHandleLeaving } from "@/lib/leaving/access";
import { requirePage } from "@/lib/perms/page";
import { emailToUsername } from "@/lib/auth/username";
import { hasPayrollAccess } from "@/lib/payroll/access";
import { loadGradeChanges } from "@/lib/payroll/grades-data";
import type { PayProfile } from "@/lib/payroll/pay-profiles";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { parseRank } from "@/lib/requests/allowance";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { parseDuties } from "@/lib/staff/employees";
import type { UserRole } from "@/lib/types";
import { EmployeeList, type AccountOption, type EmployeeRow } from "./employee-list";

export const dynamic = "force-dynamic";

/**
 * /staff 人員管理(人事)— 全部員工,有沒有登入帳號都在。職務、公司、到職離職、薪制、連到哪個帳號。
 * 薪制只在這裡設定(2026-12-21 薪資頁的「人員薪制」表併過來);/staff?show=no-pay = 只看還沒設薪制的。
 * 登入帳號的角色、密碼、權限在系統的 /accounts(2026-12-21 拆開)。
 */
export default async function StaffPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const { show } = await searchParams;
  const { actor, opens, perms } = await requirePage("/staff");

  const supabase = await createClient();
  const admin = createServiceClient();
  const [payrollAccess, canLeave, grades] = await Promise.all([
    hasPayrollAccess(actor),
    canHandleLeaving(actor),
    // 職等跟薪水有關:看得到薪資總表的人才帶(離職、改月薪的人在「日薪職等」看不到,這裡看)
    perms.has("payroll.totals") ? loadGradeChanges() : null,
  ]);
  const [employeesRes, orgRes, placeRes, rankRes, annualRes, profilesRes, usersRes, payRes] = await Promise.all([
    supabase
      .from("employees")
      .select("id, full_name, role, company, phone, hired_on, left_on, note, is_active")
      .order("full_name"),
    // 分開讀:這幾欄還沒建立的環境(migration-2.57 沒套)只是不顯示,名單照常
    supabase.from("employees").select("id, duties, supervisor_id, perf_bonus"),
    supabase.from("employees").select("id, unit, title"), // migration-2.69
    supabase.from("employees").select("id, rank, year_days"), // migration-2.62
    supabase.from("employees").select("id, annual_used, annual_used_from"), // migration-2.63
    admin.from("profiles").select("id, full_name, role, phone, company, is_active").order("full_name"),
    admin.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    // 用 RLS 生效的 client 讀,看不到金額的人自然拿到空的
    payrollAccess
      ? supabase
          .from("employee_pay_profiles")
          .select("id, user_id, employment_type, amount, effective_from, note, created_by, created_at")
      : Promise.resolve({ data: [] }),
  ]);
  const payByUser = new Map<string, PayProfile[]>();
  for (const p of (payRes.data ?? []) as PayProfile[]) {
    (payByUser.get(p.user_id) ?? payByUser.set(p.user_id, []).get(p.user_id)!).push(p);
  }
  const orgById = new Map((orgRes.data ?? []).map((o) => [o.id as string, o]));
  const placeById = new Map((placeRes.data ?? []).map((o) => [o.id as string, o]));
  const rankById = new Map((rankRes.data ?? []).map((o) => [o.id as string, o]));
  const annualById = new Map((annualRes.data ?? []).map((o) => [o.id as string, o]));
  const usernameById = new Map((usersRes.data?.users ?? []).map((u) => [u.id, emailToUsername(u.email) ?? u.email ?? ""]));
  const accountById = new Map(
    (profilesRes.data ?? []).map((p) => [
      p.id as string,
      { username: usernameById.get(p.id as string) ?? "", isActive: p.is_active !== false, role: p.role as UserRole },
    ]),
  );

  const rows: EmployeeRow[] = (employeesRes.data ?? []).map((e) => ({
    id: e.id as string,
    name: e.full_name as string,
    role: e.role as UserRole,
    company: (e.company as string | null) ?? null,
    phone: (e.phone as string | null) ?? null,
    hiredOn: (e.hired_on as string | null) ?? null,
    leftOn: (e.left_on as string | null) ?? null,
    note: (e.note as string | null) ?? null,
    isActive: e.is_active !== false,
    account: accountById.get(e.id as string) ?? null,
    payHistory: payByUser.get(e.id as string) ?? [],
    grades: (grades ?? []).filter((g) => g.employee_id === e.id),
    duties: parseDuties(orgById.get(e.id as string)?.duties),
    supervisorId: (orgById.get(e.id as string)?.supervisor_id as string | null | undefined) ?? null,
    perfBonus: orgById.get(e.id as string)?.perf_bonus !== false,
    unit: (placeById.get(e.id as string)?.unit as string | null | undefined) ?? null,
    title: (placeById.get(e.id as string)?.title as string | null | undefined) ?? null,
    rank: parseRank(rankById.get(e.id as string)?.rank),
    yearDays: (rankById.get(e.id as string)?.year_days as number | null | undefined) ?? null,
    annualBefore: annualById.get(e.id as string)?.annual_used_from
      ? { days: Number(annualById.get(e.id as string)!.annual_used), from: annualById.get(e.id as string)!.annual_used_from as string }
      : null,
  }));

  // 還沒連到員工的啟用中帳號(核定人、審閱人通常不在員工名冊裡)
  const employeeIds = new Set(rows.map((r) => r.id));
  const freeAccounts: AccountOption[] = (profilesRes.data ?? [])
    .filter((p) => p.is_active !== false && !employeeIds.has(p.id as string))
    .map((p) => ({
      id: p.id as string,
      name: (p.full_name as string | null) ?? "未命名",
      role: p.role as UserRole,
      phone: (p.phone as string | null) ?? null,
      company: (p.company as string | null) ?? null,
      hint: `${usernameById.get(p.id as string) ?? ""}・${ROLE_LABEL[p.role as string] ?? p.role}`,
    }));

  return (
    <EmployeeList
      rows={rows}
      freeAccounts={freeAccounts}
      payrollAccess={payrollAccess}
      orgReady={!orgRes.error}
      placeReady={!placeRes.error}
      rankReady={!rankRes.error}
      annualReady={!annualRes.error}
      canSeePerms={opens("/accounts/[id]")}
      canLeave={canLeave}
      initialPick={payrollAccess && show === "no-pay" ? "no-pay" : ""}
      loadError={employeesRes.error ? "員工名冊的資料表還沒建立，請先跟系統管理員說。" : null}
    />
  );
}
