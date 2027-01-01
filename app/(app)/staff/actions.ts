"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { type Actor } from "@/lib/auth/require-role";
import { requirePerm } from "@/lib/perms/server";
import { ACCOUNT_HANDLER_ONLY, canHandleLeaving } from "@/lib/leaving/access";
import { isMissingLeavings } from "@/lib/leaving/data";
import { isMissingGrades } from "@/lib/payroll/grades-data";
import { noteActivity } from "@/lib/monitor/server";
import { hasPayrollAccess } from "@/lib/payroll/access";
import { RANKS } from "@/lib/requests/allowance";
import { setAccountActive } from "@/lib/staff/account-active";
import { DUTIES, JOB_ROLES, LINK_BLOCK_MESSAGE, linkBlock, makesSupervisorLoop } from "@/lib/staff/employees";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 人員管理(人事)— 員工資料。登入帳號的事在 app/(app)/accounts/actions.ts。
 * employees 沒有寫入 policy,一律在這裡驗過角色再用 service role 寫。
 */
export type EmployeeActionResult = { ok: true; id: string } | { ok: false; error: string };

type Admin = ReturnType<typeof createServiceClient>;

const DateText = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式不對")
  .nullable();

const Fields = z.object({
  fullName: z.string().trim().min(1, "姓名必填").max(60, "姓名太長"),
  /** null = 維持原本的職務(原本是「負責人」這種不給新選的) */
  role: z.enum(JOB_ROLES).nullable(),
  company: z.string().trim().max(60).nullable(),
  phone: z.string().trim().max(40, "電話太長"),
  hiredOn: DateText,
  note: z.string().trim().max(500, "備註太長"),
  /** 連到哪個登入帳號;null = 沒有帳號 */
  accountId: z.string().uuid().nullable(),
  /** 協理、會計、直屬主管、季績效獎金。沒給 = 不動(資料庫還沒有這些欄位的環境,畫面不會送) */
  org: z
    .object({
      duties: z.array(z.enum(DUTIES)).max(DUTIES.length),
      supervisorId: z.string().uuid().nullable(),
      /** 沒給 = 不動(月薪人員不適用,畫面不顯示) */
      perfBonus: z.boolean().optional(),
    })
    .optional(),
  /** 單位、職稱。沒給 = 不動(migration-2.69) */
  place: z.object({ unit: z.string().trim().max(40, "單位太長"), title: z.string().trim().max(40, "職稱最多 40 個字") }).optional(),
  /** 津貼用的身分、近一年出勤天數(null = 看出勤登記)。沒給 = 不動 */
  allowance: z
    .object({
      rank: z.enum(RANKS),
      yearDays: z
        .number({ message: "近一年出勤天數要填數字" })
        .min(0, "近一年出勤天數不能是負的")
        .max(366, "近一年出勤最多 366 天")
        .multipleOf(0.5, "近一年出勤天數最小單位是半天")
        .nullable(),
    })
    .optional(),
  /** 系統上線前,from 那個特休年度已經休掉幾天(null = 沒有)。沒給 = 不動 */
  annualBefore: z
    .object({
      days: z
        .number({ message: "已休特休天數要填數字" })
        .min(0, "已休特休天數不能是負的")
        .max(60, "已休特休天數太多了")
        .multipleOf(0.5, "已休特休天數最小單位是半天"),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式不對"),
    })
    .nullable()
    .optional(),
});
type Org = NonNullable<z.output<typeof Fields>["org"]>;
type AllowanceInfo = z.output<typeof Fields>["allowance"];
const Update = Fields.extend({
  id: z.string().uuid(),
  isActive: z.boolean(),
  leftOn: DateText,
  /** 在職狀況有改時,帳號要不要一起停用 / 啟用 */
  alsoAccount: z.boolean(),
});

const PATHS = ["/staff", "/accounts", "/payroll", "/payroll/attendance", "/payroll/items", "/payroll/close", "/schedule"];

function refresh() {
  for (const p of PATHS) revalidatePath(p);
}

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

async function manager() {
  return requirePerm("mod.staff");
}

function dbMessage(e: { code?: string; message: string }): string {
  if (e.code === "42P01" || e.code === "PGRST205") return "員工名冊的資料表還沒建立，請先跟系統管理員說";
  if (e.code === "23505" || e.code === "YM012") return "這個帳號已經連到別的員工";
  if (e.code === "42703" || e.code === "PGRST204") return "這裡有欄位還沒建立，請先跟系統管理員說";
  if (e.code === "23514") return "離職日不能早於到職日";
  if (e.code === "YM010") return "找不到這位員工，請重新整理頁面";
  if (e.code === "YM011") return "找不到這個帳號，請重新整理頁面";
  return "儲存失敗：" + e.message;
}

/** 名下有沒有薪資資料(薪制、加減項、勞健保、薪資單) */
async function hasPayData(admin: Admin, employeeId: string): Promise<boolean> {
  const tables = ["employee_pay_profiles", "employee_pay_items", "pay_month_items", "employee_insurance", "pay_slips"];
  const counts = await Promise.all(
    tables.map((t) => admin.from(t).select("id", { count: "exact", head: true }).eq("user_id", employeeId)),
  );
  const requests = await admin.from("hr_requests").select("id", { count: "exact", head: true }).eq("applicant_id", employeeId);
  const leavings = await admin.from("leavings").select("id", { count: "exact", head: true }).eq("employee_id", employeeId);
  const grades = await admin.from("grade_changes").select("id", { count: "exact", head: true }).eq("employee_id", employeeId);
  // 讀不到就當作有(寧可擋下來);離職單、職等的表還沒建立 = 沒有
  return [...counts, requests, ...(isMissingLeavings(leavings.error) ? [] : [leavings]), ...(isMissingGrades(grades.error) ? [] : [grades])].some((c) => c.error || (c.count ?? 0) > 0);
}

/** 換連結;回傳員工現在的 id */
async function relink(
  admin: Admin,
  actor: Pick<Actor, "id" | "role">,
  employeeId: string,
  accountId: string | null,
): Promise<EmployeeActionResult> {
  if (accountId === employeeId) return { ok: true, id: employeeId };
  if (accountId !== null) {
    const blocked = linkBlock({
      hasPayData: await hasPayData(admin, employeeId),
      managerHasPayroll: await hasPayrollAccess(actor),
    });
    if (blocked) return fail(LINK_BLOCK_MESSAGE[blocked]);
  }
  const { data, error } = await admin.rpc("relink_employee", { p_employee: employeeId, p_account: accountId });
  if (error) return fail(dbMessage(error));
  return { ok: true, id: data as string };
}

/** 直屬主管能不能這樣設;回傳要給使用者看的原因,null = 可以。employeeId = null 是新增 */
async function supervisorProblem(admin: Admin, employeeId: string | null, supervisorId: string): Promise<string | null> {
  if (supervisorId === employeeId) return "直屬主管不能是自己";
  const { data, error } = await admin.from("employees").select("id, full_name, is_active, supervisor_id");
  if (error) return dbMessage(error);
  const people = data ?? [];
  const boss = people.find((p) => p.id === supervisorId);
  if (!boss) return "找不到這位直屬主管，請重新整理頁面";
  // 本來就是這個人、後來離職了:先讓其他欄位存得進去,名單上會一直標「要改選」
  const unchanged = employeeId !== null && people.find((p) => p.id === employeeId)?.supervisor_id === supervisorId;
  if (boss.is_active === false && !unchanged) return `${boss.full_name}已經離職，請選別的直屬主管`;
  const links = people.map((p) => ({ id: p.id as string, supervisorId: (p.supervisor_id as string | null) ?? null }));
  if (employeeId !== null && makesSupervisorLoop(links, employeeId, supervisorId)) {
    return `${boss.full_name}的主管往上找會回到這位員工，兩邊不能互為主管`;
  }
  return null;
}

function allowanceColumns(a: AllowanceInfo) {
  return a ? { rank: a.rank, year_days: a.yearDays } : {};
}

function placeColumns(p: z.output<typeof Fields>["place"]) {
  return p ? { unit: p.unit || null, title: p.title || null } : {};
}

function annualColumns(a: z.output<typeof Fields>["annualBefore"]) {
  return a === undefined ? {} : { annual_used: a?.days ?? null, annual_used_from: a?.from ?? null };
}

/** 要寫進 employees 的欄位;沒給就什麼都不寫 */
function orgColumns(org: Org | undefined) {
  if (!org) return {};
  return {
    duties: DUTIES.filter((d) => org.duties.includes(d)),
    supervisor_id: org.supervisorId,
    ...(org.perfBonus === undefined ? {} : { perf_bonus: org.perfBonus }),
  };
}

export async function createEmployeeAction(input: z.input<typeof Fields>): Promise<EmployeeActionResult> {
  try {
    await manager();
  } catch (e) {
    return fail(e instanceof Error ? e.message : "權限不足");
  }
  const parsed = Fields.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "有欄位填得不對");
  const d = parsed.data;
  if (!d.role) return fail("請選職務");

  void noteActivity({ target: "/staff", detail: d.fullName });
  const admin = createServiceClient();
  if (d.accountId) {
    const acc = await admin.from("profiles").select("id").eq("id", d.accountId).maybeSingle();
    if (acc.error || !acc.data) return fail("找不到這個帳號，請重新整理頁面");
  }
  if (d.org?.supervisorId) {
    const problem = await supervisorProblem(admin, null, d.org.supervisorId);
    if (problem) return fail(problem);
  }
  const { data, error } = await admin
    .from("employees")
    .insert({
      // 連到帳號 = 用同一個 id(lib/staff/employees.ts)
      ...(d.accountId ? { id: d.accountId } : {}),
      full_name: d.fullName,
      role: d.role,
      company: d.company,
      phone: d.phone || null,
      hired_on: d.hiredOn,
      note: d.note || null,
      ...orgColumns(d.org),
      ...placeColumns(d.place),
      ...allowanceColumns(d.allowance),
      ...annualColumns(d.annualBefore),
    })
    .select("id")
    .single();
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true, id: data.id as string };
}

export async function updateEmployeeAction(input: z.input<typeof Update>): Promise<EmployeeActionResult> {
  let actor;
  try {
    actor = await manager();
  } catch (e) {
    return fail(e instanceof Error ? e.message : "權限不足");
  }
  const parsed = Update.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "有欄位填得不對");
  const d = parsed.data;
  if (d.hiredOn && d.leftOn && d.leftOn < d.hiredOn) return fail("離職日不能早於到職日");

  const admin = createServiceClient();
  const cur = await admin.from("employees").select("id, is_active").eq("id", d.id).maybeSingle();
  if (cur.error) return fail(dbMessage(cur.error));
  if (!cur.data) return fail("找不到這位員工，請重新整理頁面");
  // 業主定的規則:標成離職、停用帳號只給會計以上
  if (cur.data.is_active !== d.isActive && !(await canHandleLeaving(actor))) return fail(ACCOUNT_HANDLER_ONLY);
  const account = await admin.from("profiles").select("id").eq("id", d.id).maybeSingle();
  if (account.error) return fail("讀取帳號失敗：" + account.error.message);
  if (d.org?.supervisorId) {
    const problem = await supervisorProblem(admin, d.id, d.org.supervisorId);
    if (problem) return fail(problem);
  }

  void noteActivity({ target: "/staff", detail: d.fullName });
  // 先換連結:這一步可能被擋,擋下來時其他欄位都還沒動
  let id = d.id;
  if ((account.data ? d.id : null) !== d.accountId) {
    const linked = await relink(admin, actor, d.id, d.accountId);
    if (!linked.ok) return linked;
    id = linked.id;
  }

  const { error } = await admin
    .from("employees")
    .update({
      full_name: d.fullName,
      ...(d.role ? { role: d.role } : {}),
      company: d.company,
      phone: d.phone || null,
      hired_on: d.hiredOn,
      left_on: d.isActive ? null : d.leftOn,
      note: d.note || null,
      is_active: d.isActive,
      ...orgColumns(d.org),
      ...placeColumns(d.place),
      ...allowanceColumns(d.allowance),
      ...annualColumns(d.annualBefore),
    })
    .eq("id", id);
  if (error) return fail(dbMessage(error));

  if (d.accountId && d.alsoAccount && cur.data.is_active !== d.isActive) {
    const res = await setAccountActive(admin, actor, d.accountId, d.isActive);
    if (!res.ok) {
      refresh();
      return fail(`員工資料已儲存，但帳號沒有${d.isActive ? "啟用" : "停用"}：${res.error}`);
    }
  }
  refresh();
  return { ok: true, id };
}

/** 帳號管理那邊的連結 / 解除 */
export async function linkEmployeeAction(input: {
  employeeId: string;
  accountId: string | null;
}): Promise<EmployeeActionResult> {
  let actor;
  try {
    actor = await manager();
  } catch (e) {
    return fail(e instanceof Error ? e.message : "權限不足");
  }
  const parsed = z.object({ employeeId: z.string().uuid(), accountId: z.string().uuid().nullable() }).safeParse(input);
  if (!parsed.success) return fail("資料格式不對，請重新整理再試");
  void noteActivity({ target: "/staff", detail: parsed.data.accountId ? "連結員工與帳號" : "解除員工與帳號的連結" });
  const res = await relink(createServiceClient(), actor, parsed.data.employeeId, parsed.data.accountId);
  if (res.ok) refresh();
  return res;
}

/** 建錯的才刪;有出勤、班表或薪資資料的只能標成離職 */
export async function deleteEmployeeAction(id: string): Promise<EmployeeActionResult> {
  try {
    await manager();
  } catch (e) {
    return fail(e instanceof Error ? e.message : "權限不足");
  }
  if (!z.string().uuid().safeParse(id).success) return fail("資料格式不對，請重新整理再試");
  const admin = createServiceClient();
  const [pay, days, shifts, crew] = await Promise.all([
    hasPayData(admin, id),
    admin.from("attendance_days").select("id", { count: "exact", head: true }).eq("user_id", id),
    admin.from("schedule_entries").select("id", { count: "exact", head: true }).eq("user_id", id),
    admin.from("daily_logs").select("id", { count: "exact", head: true }).contains("manpower", { crew: [id] }),
  ]);
  if (pay || [days, shifts, crew].some((r) => r.error || (r.count ?? 0) > 0)) {
    return fail("這位員工已經有出勤、排班或薪資資料，不能刪除；離開公司請改成離職");
  }
  void noteActivity({ target: "/staff" });
  const { error } = await admin.from("employees").delete().eq("id", id);
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true, id };
}
