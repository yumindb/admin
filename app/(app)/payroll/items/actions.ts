"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/server";
import { requirePayrollAccess } from "@/lib/payroll/access";
import { INSURED_COMPANIES } from "@/lib/payroll/insured";
import { loadLateMonth } from "@/lib/payroll/late-data";
import { payItemNameProblem } from "@/lib/payroll/pay-items";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { ADVANCE_ITEM } from "@/lib/requests/advance";
import { isMonthKey } from "@/lib/payroll/work-hours-data";
import type { PayrollActionResult } from "../types";

/**
 * 薪資加減項與勞健保(migration-2.45)。
 *
 * 全部都帶金額 → 一律 requirePayrollAccess()(核定人,或被授權「可處理薪資」的助理)。
 * 寫入走 service-role(四張表都沒開寫入 policy)。
 */

function fail(error: string, fieldErrors?: Record<string, string[]>): PayrollActionResult {
  return { ok: false, error, fieldErrors };
}

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

/** 表還沒建(migration-2.45 沒跑)→ 給看得懂的中文,不要丟 PostgREST 原文 */
function dbError(error: { code?: string; message: string }, what: string): PayrollActionResult {
  if (error.code === "42P01" || error.code === "PGRST205") {
    return fail("薪資項目的資料表還沒建立，請先跟系統管理員說");
  }
  if (error.code === "YM001") return fail("這個月的薪資已經結算鎖定，要改請先到月結頁重新開啟");
  if (error.code === "23505") return fail("已經有同名的項目了");
  if (error.code === "23503") return fail("找不到對應的人員或項目，請重新整理頁面再試");
  return fail(`${what}失敗：${error.message}`);
}

async function actorId(): Promise<string | PayrollActionResult> {
  try {
    return (await requirePayrollAccess()).id;
  } catch (e) {
    return fail(errorMessage(e, "權限不足"));
  }
}

function done(): PayrollActionResult {
  revalidatePath("/payroll/items");
  revalidatePath("/payroll/close");
  return { ok: true };
}

const Amount = z
  .number({ message: "請填金額" })
  .int("金額要是整數")
  .min(1, "金額要大於 0")
  .max(10_000_000, "金額太大了，請再確認");
const Note = z.string().trim().max(60, "備註最多 60 個字").optional().or(z.literal(""));

/* ------------------------------------------------------------------ */
/* 項目目錄                                                             */
/* ------------------------------------------------------------------ */

const PayItemSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, "請填項目名稱").max(20, "名稱最多 20 個字"),
  kind: z.enum(["add", "deduct"]),
  isActive: z.boolean().default(true),
});

/** 新增 / 改名 / 改加減方向 / 停用一個項目。項目不刪(舊月份要對得回名稱) */
export async function savePayItemAction(input: z.input<typeof PayItemSchema>): Promise<PayrollActionResult> {
  const actor = await actorId();
  if (typeof actor !== "string") return actor;

  const parsed = PayItemSchema.safeParse(input);
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? "輸入格式錯誤", parsed.error.flatten().fieldErrors as Record<string, string[]>);
  }
  const data = parsed.data;
  // 停用不擋:目錄裡本來就有的「代墊費用」要停用得掉
  const problem = data.isActive ? payItemNameProblem(data.name) : null;
  if (problem) return fail(problem);

  const admin = createServiceClient();
  if (data.id) {
    const { data: old, error: oldError } = await admin.from("pay_items").select("name").eq("id", data.id).maybeSingle();
    if (oldError) return dbError(oldError, "儲存");
    if (old?.name === ADVANCE_ITEM) return fail(`「${ADVANCE_ITEM}」是預支申請單自動用的項目，不能改`);
    const { error } = await admin
      .from("pay_items")
      .update({ name: data.name, kind: data.kind, is_active: data.isActive })
      .eq("id", data.id);
    if (error) return dbError(error, "儲存");
  } else {
    // 新項目排在同類的最後面
    const { data: last } = await admin
      .from("pay_items")
      .select("sort_order")
      .eq("kind", data.kind)
      .order("sort_order", { ascending: false })
      .limit(1)
      .maybeSingle();
    const base = data.kind === "add" ? 0 : 200;
    const sortOrder = Math.max(base, (last?.sort_order as number | undefined) ?? base) + 10;
    const { error } = await admin
      .from("pay_items")
      .insert({ name: data.name, kind: data.kind, is_active: data.isActive, sort_order: sortOrder });
    if (error) return dbError(error, "新增");
  }
  return done();
}

/* ------------------------------------------------------------------ */
/* 某個人的一筆加減項(每月固定 / 當月單筆)                              */
/* ------------------------------------------------------------------ */

const FROM_REQUEST = "這一筆是申請單帶進來的，要改請到「預支與津貼」那張申請單";

/** 預支扣回、津貼:由申請單產生,在這裡改會跟申請單對不起來。讀不到就當作是(寧可擋下來) */
async function fromRequest(admin: ReturnType<typeof createServiceClient>, id: string): Promise<boolean> {
  const { data, error } = await admin.from("pay_month_items").select("request_id").eq("id", id).maybeSingle();
  return !!error || (data?.request_id ?? null) !== null;
}

const PayLineSchema = z
  .object({
    /** 有 id = 修改既有的那一筆 */
    id: z.string().uuid().optional(),
    scope: z.enum(["recurring", "month"]),
    userId: z.string().uuid(),
    itemId: z.string().uuid(),
    amount: Amount,
    note: Note,
    /** scope = month 時必填:薪資月份 YYYY-MM */
    month: z.string().optional(),
  })
  .refine((v) => v.scope !== "month" || isMonthKey(v.month), { message: "月份格式錯誤", path: ["month"] });

export async function savePayLineAction(input: z.input<typeof PayLineSchema>): Promise<PayrollActionResult> {
  const actor = await actorId();
  if (typeof actor !== "string") return actor;

  const parsed = PayLineSchema.safeParse(input);
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? "輸入格式錯誤", parsed.error.flatten().fieldErrors as Record<string, string[]>);
  }
  const data = parsed.data;
  const note = data.note ? data.note : null;
  const admin = createServiceClient();

  if (data.scope === "recurring") {
    if (data.id) {
      const { error } = await admin
        .from("employee_pay_items")
        .update({ item_id: data.itemId, amount: data.amount, note, updated_by: actor })
        .eq("id", data.id)
        .eq("user_id", data.userId);
      if (error) {
        if (error.code === "23505") return fail("這個人已經有這個固定項目了，直接改那一筆的金額就好");
        return dbError(error, "儲存");
      }
    } else {
      // 一人一項一列:同一個項目再加一次 = 改金額
      const { error } = await admin
        .from("employee_pay_items")
        .upsert(
          { user_id: data.userId, item_id: data.itemId, amount: data.amount, note, updated_by: actor },
          { onConflict: "user_id,item_id" },
        );
      if (error) return dbError(error, "儲存");
    }
    return done();
  }

  if (data.id) {
    if (await fromRequest(admin, data.id)) return fail(FROM_REQUEST);
    const { error } = await admin
      .from("pay_month_items")
      .update({ item_id: data.itemId, amount: data.amount, note })
      .eq("id", data.id)
      .eq("user_id", data.userId);
    if (error) return dbError(error, "儲存");
  } else {
    const { error } = await admin.from("pay_month_items").insert({
      user_id: data.userId,
      pay_month: data.month,
      item_id: data.itemId,
      amount: data.amount,
      note,
      created_by: actor,
    });
    if (error) return dbError(error, "儲存");
  }
  return done();
}

const DeleteLineSchema = z.object({
  id: z.string().uuid(),
  scope: z.enum(["recurring", "month"]),
});

export async function deletePayLineAction(input: z.input<typeof DeleteLineSchema>): Promise<PayrollActionResult> {
  const actor = await actorId();
  if (typeof actor !== "string") return actor;

  const parsed = DeleteLineSchema.safeParse(input);
  if (!parsed.success) return fail("輸入格式錯誤");

  const admin = createServiceClient();
  const table = parsed.data.scope === "recurring" ? "employee_pay_items" : "pay_month_items";
  if (table === "pay_month_items" && (await fromRequest(admin, parsed.data.id))) return fail(FROM_REQUEST);
  const { error } = await admin.from(table).delete().eq("id", parsed.data.id);
  if (error) return dbError(error, "刪除");
  return done();
}

/* ------------------------------------------------------------------ */
/* 勞健保                                                               */
/* ------------------------------------------------------------------ */

const InsuranceSchema = z
  .object({
    userId: z.string().uuid(),
    mode: z.enum(["grade", "fixed", "none"]),
    insuredSalary: z.number().int().min(0).max(1_000_000).default(0),
    dependents: z.number().int().min(0).max(20).default(0),
    fixedAmount: z.number().int().min(0).max(1_000_000).default(0),
    note: Note,
  })
  .refine((v) => v.mode !== "grade" || v.insuredSalary > 0, { message: "請選投保薪資", path: ["insuredSalary"] })
  .refine((v) => v.mode !== "fixed" || v.fixedAmount > 0, { message: "請填每月要扣的金額", path: ["fixedAmount"] });

export async function saveInsuranceAction(input: z.input<typeof InsuranceSchema>): Promise<PayrollActionResult> {
  const actor = await actorId();
  if (typeof actor !== "string") return actor;

  const parsed = InsuranceSchema.safeParse(input);
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? "輸入格式錯誤", parsed.error.flatten().fieldErrors as Record<string, string[]>);
  }
  const data = parsed.data;

  const admin = createServiceClient();
  const { error } = await admin.from("employee_insurance").upsert(
    {
      user_id: data.userId,
      mode: data.mode,
      insured_salary: data.mode === "grade" ? data.insuredSalary : 0,
      dependents: data.mode === "grade" ? data.dependents : 0,
      fixed_amount: data.mode === "fixed" ? data.fixedAmount : 0,
      note: data.note ? data.note : null,
      updated_by: actor,
    },
    { onConflict: "user_id" },
  );
  if (error) return dbError(error, "儲存");
  return done();
}

/* ------------------------------------------------------------------ */
/* 投保公司、遲到扣項(migration-2.67)                                    */
/* ------------------------------------------------------------------ */

const InsuredSchema = z.object({
  userId: z.string().uuid(),
  company: z.enum(INSURED_COMPANIES as unknown as [string, ...string[]], { message: "請選投保公司" }),
  month: z.string().refine(isMonthKey, "請選月份"),
});

/** 從某個月 1 日起換一家投保。已經鎖定的月份、跟原本同一家 → 資料庫會擋 */
export async function setInsuredCompanyAction(input: z.input<typeof InsuredSchema>): Promise<PayrollActionResult> {
  const actor = await actorId();
  if (typeof actor !== "string") return actor;
  const parsed = InsuredSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "輸入格式錯誤");
  const { userId, company, month } = parsed.data;
  const { error } = await createServiceClient().rpc("set_insured_company", {
    p_employee: userId,
    p_company: company,
    p_from: `${month}-01`,
    p_actor: actor,
  });
  if (error) return error.code === "YM010" ? fail(error.message) : dbError(error, "換投保公司");
  return done();
}

const LateSchema = z.object({ userId: z.string().uuid(), month: z.string().refine(isMonthKey, "月份格式不對") });

/** 遲到記成扣項。次數與金額由伺服器重算,不收畫面傳來的數字 */
export async function addLateCutAction(input: z.input<typeof LateSchema>): Promise<PayrollActionResult> {
  const actor = await actorId();
  if (typeof actor !== "string") return actor;
  const parsed = LateSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "輸入格式錯誤");
  const { userId, month } = parsed.data;
  const admin = createServiceClient();
  let late;
  try {
    late = (await loadLateMonth(month, await loadPayrollSettings(admin))).find((p) => p.id === userId);
  } catch (e) {
    return fail(errorMessage(e, "讀取遲到資料失敗"));
  }
  if (!late || late.ok || late.amount <= 0) return fail("這個人這個月不用扣，請重新整理");
  const { error } = await admin.rpc("add_late_cut", {
    p_employee: userId,
    p_month: month,
    p_amount: late.amount,
    p_note: `遲到 ${late.count} 次共 ${late.total} 分鐘，扣 ${late.minutes} 分鐘`,
    p_actor: actor,
  });
  if (error) return error.code === "YM010" ? fail(error.message) : dbError(error, "記扣項");
  return done();
}
