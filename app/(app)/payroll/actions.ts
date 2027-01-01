"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { requirePerm } from "@/lib/perms/server";
import { createServiceClient } from "@/lib/supabase/server";
import { requirePayrollAccess } from "@/lib/payroll/access";
import { payNotice } from "@/lib/payroll/grades";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import {
  PAYROLL_SCHEMAS,
  PAYROLL_SECTION_LABEL,
  PAYROLL_SETTING_KEYS,
  type PayrollSettingSection,
} from "@/lib/payroll/settings";
import type { PayrollActionResult } from "./types";

/**
 * 人事／薪資 Phase A 的 server actions。
 *
 * 權限分兩層(lib/payroll/access.ts):
 *   規則、假日 → requirePerm("mod.payroll")
 *   薪制金額   → requirePayrollAccess()(= payroll.money)
 * 寫入一律走 service-role(這幾張表都沒開 INSERT / UPDATE policy)。
 */

function fail(error: string, fieldErrors?: Record<string, string[]>): PayrollActionResult {
  return { ok: false, error, fieldErrors };
}

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

const SECTION_KEYS = Object.keys(PAYROLL_SETTING_KEYS) as [
  PayrollSettingSection,
  ...PayrollSettingSection[],
];

/** 儲存一組薪資規則(整組覆寫)。value 先過該組的 zod schema,壞掉的欄位直接回錯。 */
export async function savePayrollSettingAction(input: {
  section: PayrollSettingSection;
  value: unknown;
}): Promise<PayrollActionResult> {
  let actorId: string;
  try {
    actorId = (await requirePerm("mod.payroll")).id;
  } catch (e) {
    return fail(errorMessage(e, "權限不足"));
  }

  const sectionParsed = z.enum(SECTION_KEYS).safeParse(input?.section);
  if (!sectionParsed.success) return fail("不認識的設定分類");
  const section = sectionParsed.data;

  // 計薪方式與季獎金標準、預支與津貼的門檻、日薪級距、請假給幾成薪與天數上限:核定人,或被授權處理薪資的人才能改
  if (section === "new_pay" || section === "requests" || section === "training" || section === "grades" || section === "leave_pay_ratios" || section === "leave_limits") {
    try {
      await requirePayrollAccess();
    } catch (e) {
      return fail(errorMessage(e, "權限不足"));
    }
  }

  const schema = PAYROLL_SCHEMAS[section];
  const raw =
    input.value && typeof input.value === "object" && !Array.isArray(input.value)
      ? input.value
      : {};
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.map(String).join(".") || "_";
      (fieldErrors[key] ??= []).push(issue.message);
    }
    return fail("有欄位填得不對，請檢查紅字", fieldErrors);
  }

  const admin = createServiceClient();
  const { error } = await admin.from("app_settings").upsert(
    {
      key: PAYROLL_SETTING_KEYS[section],
      value: parsed.data,
      description: `薪資規則：${PAYROLL_SECTION_LABEL[section]}(結構見 lib/payroll/settings.ts)`,
      updated_by: actorId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" },
  );
  if (error) return fail("儲存失敗：" + error.message);

  revalidatePath("/payroll");
  revalidatePath("/payroll/settings");
  return { ok: true };
}

const PayProfileSchema = z.object({
  userId: z.string().uuid(),
  employmentType: z.enum(["monthly", "daily"]),
  amount: z.number().int("金額要是整數").min(0, "金額不能是負的").max(10_000_000),
  effectiveFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "生效日格式要是 YYYY-MM-DD"),
  note: z.string().trim().max(200).optional().or(z.literal("")),
});

/** 新增一筆薪制(append-only:調薪就是再新增一筆新的生效日) */
export async function savePayProfileAction(
  input: z.input<typeof PayProfileSchema>,
): Promise<PayrollActionResult & { notice?: string }> {
  let actorId: string;
  try {
    actorId = (await requirePayrollAccess()).id;
  } catch (e) {
    return fail(errorMessage(e, "權限不足"));
  }

  const parsed = PayProfileSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      "有欄位填得不對",
      parsed.error.flatten().fieldErrors as Record<string, string[]>,
    );
  }
  const data = parsed.data;

  const admin = createServiceClient();
  const { data: target, error: targetErr } = await admin
    .from("employees")
    .select("full_name")
    .eq("id", data.userId)
    .maybeSingle();
  if (targetErr) return fail("讀取人員失敗：" + targetErr.message);
  if (!target) return fail("找不到這位員工，請重新整理頁面");

  const { data: before } = await admin
    .from("employee_pay_profiles")
    .select("id, user_id, employment_type, amount, effective_from, note, created_by, created_at")
    .eq("user_id", data.userId);

  const { data: saved, error } = await admin
    .from("employee_pay_profiles")
    .insert({
      user_id: data.userId,
      employment_type: data.employmentType,
      amount: data.amount,
      effective_from: data.effectiveFrom,
      note: data.note ? data.note : null,
      created_by: actorId,
    })
    .select("id")
    .single();
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") {
      return fail("薪制資料表還沒建立，請先跟系統管理員說");
    }
    return fail("儲存失敗：" + error.message);
  }

  // 調薪通知本人:第一次設定、金額沒變、補登更早的紀錄都不發
  const rows = (before ?? []) as PayProfile[];
  const old = payProfileOn(rows, data.effectiveFrom);
  const changed = old && (old.employment_type !== data.employmentType || old.amount !== data.amount);
  const notice =
    changed && !rows.some((r) => r.effective_from > data.effectiveFrom)
      ? payNotice(target.full_name as string, old, { employment_type: data.employmentType, amount: data.amount }, data.effectiveFrom)
      : undefined;
  if (notice) {
    after(async () => {
      const { messagePayChanged } = await import("@/lib/notifications/events");
      await messagePayChanged({ profileRowId: saved.id as string, employeeId: data.userId, text: notice, actorId });
    });
  }

  revalidatePath("/staff");
  revalidatePath("/staff/grades");
  revalidatePath("/payroll");
  return { ok: true, notice };
}

const HolidaySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式要是 YYYY-MM-DD"),
  name: z.string().trim().min(1, "名稱必填").max(60),
  isWorkday: z.boolean().default(false),
});

/** 新增 / 修改一天(同一天重填就是覆蓋) */
export async function saveHolidayAction(
  input: z.input<typeof HolidaySchema>,
): Promise<PayrollActionResult> {
  let actorId: string;
  try {
    actorId = (await requirePerm("mod.payroll")).id;
  } catch (e) {
    return fail(errorMessage(e, "權限不足"));
  }

  const parsed = HolidaySchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      "有欄位填得不對",
      parsed.error.flatten().fieldErrors as Record<string, string[]>,
    );
  }
  if (Number.isNaN(new Date(`${parsed.data.date}T00:00:00Z`).getTime())) {
    return fail("日期不存在", { date: ["日期不存在"] });
  }

  const admin = createServiceClient();
  const { error } = await admin.from("holidays").upsert(
    {
      holiday_date: parsed.data.date,
      name: parsed.data.name,
      is_workday: parsed.data.isWorkday,
      created_by: actorId,
    },
    { onConflict: "holiday_date" },
  );
  if (error) return fail("儲存失敗：" + error.message);

  revalidatePath("/payroll/holidays");
  return { ok: true };
}

export async function deleteHolidayAction(input: {
  date: string;
}): Promise<PayrollActionResult> {
  try {
    await requirePerm("mod.payroll");
  } catch (e) {
    return fail(errorMessage(e, "權限不足"));
  }
  const parsed = z
    .object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
    .safeParse(input);
  if (!parsed.success) return fail("日期格式錯誤");

  const admin = createServiceClient();
  const { error } = await admin
    .from("holidays")
    .delete()
    .eq("holiday_date", parsed.data.date);
  if (error) return fail("刪除失敗：" + error.message);

  revalidatePath("/payroll/holidays");
  return { ok: true };
}
