"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole, type Actor } from "@/lib/auth/require-role";
import { noteActivity } from "@/lib/monitor/server";
import { hasPayrollAccess } from "@/lib/payroll/access";
import { setAccountActive } from "@/lib/staff/account-active";
import { JOB_ROLES, LINK_BLOCK_MESSAGE, linkBlock } from "@/lib/staff/employees";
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
});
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
  return requireRole(["office_staff", "owner"]);
}

function dbMessage(e: { code?: string; message: string }): string {
  if (e.code === "42P01" || e.code === "PGRST205") return "員工名冊的資料表還沒建立，請先跟系統管理員說";
  if (e.code === "23505" || e.code === "YM012") return "這個帳號已經連到別的員工";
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
  // 讀不到就當作有(寧可擋下來)
  return counts.some((c) => c.error || (c.count ?? 0) > 0);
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
  const account = await admin.from("profiles").select("id").eq("id", d.id).maybeSingle();
  if (account.error) return fail("讀取帳號失敗：" + account.error.message);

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
