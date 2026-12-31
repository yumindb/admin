import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { isOnMonthRoster, rosterGroupOf } from "./attendance-days";
import { isInsuranceMode, type EmployeeInsurance } from "./insurance";
import {
  checkBeforeClose,
  computeSlip,
  parseSlip,
  type CloseCheck,
  type PayFormula,
  type Slip,
  type UnpaidPerson,
} from "./month-close";
import { buildPayLines, isPayItemKind, type MonthPayItem, type PayItem, type RecurringPayItem } from "./pay-items";
import type { PayProfile } from "./pay-profiles";
import { loadPayrollSettings, type PayrollSettings } from "./settings";
import { monthRange } from "./work-hours-data";

/**
 * 月結的資料層(D3)。
 *
 *   loadPayRun    這個月鎖了沒(pay_runs;office_staff / owner 都讀得到,沒有金額)
 *   loadLiveSlips 即時試算:撈出勤、薪制、加減項、勞健保 → computeSlip
 *   loadClosedSlips 已鎖定:讀快照(pay_slips.detail),不重算
 *
 * 帶金額的兩支用 RLS 生效的 client 呼叫也可以(有薪資權限的人讀得到);
 * server action 裡用 service client(先 requirePayrollAccess)。
 */

export type PayRun = {
  id: string;
  pay_month: string;
  status: "closed" | "reopened";
  closed_at: string | null;
  closed_by: string | null;
  reopened_at: string | null;
  reopened_by: string | null;
};

/** 表不存在(migration-2.46 沒跑)→ missing: true,頁面提示、其餘照常 */
export async function loadPayRun(
  supabase: SupabaseClient,
  month: string,
): Promise<{ run: PayRun | null; missing: boolean }> {
  const { data, error } = await supabase
    .from("pay_runs")
    .select("id, pay_month, status, closed_at, closed_by, reopened_at, reopened_by")
    .eq("pay_month", month)
    .maybeSingle();
  if (error) return { run: null, missing: true };
  if (!data || (data.status !== "closed" && data.status !== "reopened")) return { run: null, missing: false };
  return { run: data as PayRun, missing: false };
}

/** 已鎖定的月份,新的在前(薪資單頁的月份選單);讀不到 → 空 */
export async function listClosedMonths(
  supabase: SupabaseClient,
): Promise<{ id: string; pay_month: string; closed_at: string | null }[]> {
  const { data, error } = await supabase
    .from("pay_runs")
    .select("id, pay_month, closed_at")
    .eq("status", "closed")
    .order("pay_month", { ascending: false })
    .limit(24);
  if (error) return [];
  return (data ?? []) as { id: string; pay_month: string; closed_at: string | null }[];
}

/** 這個月是不是已經結算鎖定(查不到一律當沒鎖 — 鎖定另有 DB trigger 把關) */
export async function isMonthClosed(supabase: SupabaseClient, month: string): Promise<boolean> {
  const { run } = await loadPayRun(supabase, month);
  return run?.status === "closed";
}

export function formulaFrom(settings: PayrollSettings): PayFormula {
  return {
    dailyHours: settings.work_rules.daily_hours,
    monthlyDivisorDays: settings.work_rules.monthly_divisor_days,
    otDivisor: settings.day_pay.ot_divisor,
    otMultiplier: settings.day_pay.ot_multiplier,
  };
}

export type LiveMonth = {
  slips: Slip[];
  unpaid: UnpaidPerson[];
  check: CloseCheck;
  formula: PayFormula;
  settings: PayrollSettings;
  /** 任何一張表讀不到(migration 沒跑)*/
  missingTables: boolean;
};

/** 即時試算一個月。today = 台北今天(YYYY-MM-DD) */
export async function loadLiveSlips(supabase: SupabaseClient, month: string, today: string): Promise<LiveMonth> {
  const { from, to } = monthRange(month);

  const [settings, employeesRes, payRes, itemsRes, recurringRes, monthRes, insuranceRes, attendanceRes] = await Promise.all([
    loadPayrollSettings(supabase),
    // 離職的也撈:這個月有出勤 / 當月加減項的離職員工一樣要結(isOnMonthRoster)
    supabase.from("employees").select("id, full_name, role, is_active").order("full_name"),
    supabase
      .from("employee_pay_profiles")
      .select("id, user_id, employment_type, amount, effective_from, note, created_by, created_at"),
    supabase.from("pay_items").select("id, name, kind, sort_order, is_active").order("sort_order"),
    supabase.from("employee_pay_items").select("id, user_id, item_id, amount, note").limit(2000),
    supabase
      .from("pay_month_items")
      .select("id, user_id, item_id, amount, note, pay_month")
      .eq("pay_month", month)
      .order("created_at")
      .limit(2000),
    supabase.from("employee_insurance").select("user_id, mode, insured_salary, dependents, fixed_amount, note").limit(2000),
    // 一個月 ~30 人 × 31 天可能接近 1000 列,分頁撈
    fetchAllRows<{ user_id: string; work_date: string; days: number; ot_hours: number }>((lo, hi) =>
      supabase
        .from("attendance_days")
        .select("user_id, work_date, days, ot_hours")
        .gte("work_date", from)
        .lte("work_date", to)
        .order("work_date", { ascending: true })
        .order("user_id", { ascending: true })
        .range(lo, hi),
    ),
  ]);

  const missingTables = !!(
    employeesRes.error ||
    payRes.error ||
    itemsRes.error ||
    recurringRes.error ||
    monthRes.error ||
    insuranceRes.error ||
    attendanceRes.error
  );

  const items: PayItem[] = (itemsRes.data ?? [])
    .filter((i) => isPayItemKind(i.kind))
    .map((i) => ({
      id: i.id as string,
      name: i.name as string,
      kind: i.kind as PayItem["kind"],
      sort_order: Number(i.sort_order) || 0,
      is_active: i.is_active !== false,
    }));
  const recurring: RecurringPayItem[] = (recurringRes.data ?? []).map((r) => ({
    id: r.id as string,
    user_id: r.user_id as string,
    item_id: r.item_id as string,
    amount: Number(r.amount) || 0,
    note: (r.note as string | null) ?? null,
  }));
  const monthItems: MonthPayItem[] = (monthRes.data ?? []).map((r) => ({
    id: r.id as string,
    user_id: r.user_id as string,
    item_id: r.item_id as string,
    amount: Number(r.amount) || 0,
    note: (r.note as string | null) ?? null,
    pay_month: r.pay_month as string,
  }));

  const payByUser = new Map<string, PayProfile[]>();
  for (const p of (payRes.data ?? []) as PayProfile[]) {
    (payByUser.get(p.user_id) ?? payByUser.set(p.user_id, []).get(p.user_id)!).push(p);
  }
  const insuranceByUser = new Map<string, EmployeeInsurance>();
  for (const r of insuranceRes.data ?? []) {
    if (!isInsuranceMode(r.mode)) continue;
    insuranceByUser.set(r.user_id as string, {
      user_id: r.user_id as string,
      mode: r.mode,
      insured_salary: Number(r.insured_salary) || 0,
      dependents: Number(r.dependents) || 0,
      fixed_amount: Number(r.fixed_amount) || 0,
      note: (r.note as string | null) ?? null,
    });
  }
  const attendanceByUser = new Map<string, { work_date: string; days: number; ot_hours: number }[]>();
  for (const a of attendanceRes.data) {
    const row = { work_date: a.work_date, days: Number(a.days) || 0, ot_hours: Number(a.ot_hours) || 0 };
    (attendanceByUser.get(a.user_id) ?? attendanceByUser.set(a.user_id, []).get(a.user_id)!).push(row);
  }

  const formula = formulaFrom(settings);
  const slips: Slip[] = [];
  const unpaid: UnpaidPerson[] = [];
  const inactiveNames: string[] = [];
  const monthItemUsers = new Set(monthItems.map((i) => i.user_id));

  for (const p of employeesRes.data ?? []) {
    const id = p.id as string;
    const isActive = p.is_active !== false;
    const attendance = attendanceByUser.get(id) ?? [];
    const hasMonthData = attendance.some((a) => a.days > 0 || a.ot_hours > 0) || monthItemUsers.has(id);
    if (!isOnMonthRoster({ id, role: p.role as string, isActive }, settings.roster, hasMonthData)) continue;
    if (!isActive) inactiveNames.push(p.full_name as string);
    const lines = buildPayLines(id, items, recurring, monthItems);
    const slip = computeSlip(
      {
        user: { id, name: p.full_name as string, group: rosterGroupOf(p.role as string) },
        payProfiles: payByUser.get(id) ?? [],
        attendance,
        lines,
        insurance: insuranceByUser.get(id) ?? null,
      },
      to,
      formula,
      settings.insurance,
    );
    if (slip) {
      slips.push(slip);
    } else {
      unpaid.push({
        id,
        name: p.full_name as string,
        hasData: attendance.some((a) => a.days > 0 || a.ot_hours > 0) || lines.length > 0,
      });
    }
  }

  // 日薪在前、月薪在後(跟出勤登記、加減項頁同一個順序)
  slips.sort((a, b) => (a.employment_type === b.employment_type ? 0 : a.employment_type === "daily" ? -1 : 1));

  return {
    slips,
    unpaid,
    check: checkBeforeClose({ today, monthEnd: to, slips, unpaid, inactiveNames }),
    formula,
    settings,
    missingTables,
  };
}

/** 已鎖定月份的快照。讀不到 / 形狀不對的列略過 */
export async function loadClosedSlips(supabase: SupabaseClient, runId: string): Promise<Slip[]> {
  const { data, error } = await supabase
    .from("pay_slips")
    .select("detail")
    .eq("run_id", runId)
    .limit(1000);
  if (error) return [];
  const slips = (data ?? []).map((r) => parseSlip(r.detail)).filter((s): s is Slip => s !== null);
  slips.sort((a, b) =>
    a.employment_type === b.employment_type ? a.name.localeCompare(b.name, "zh-Hant") : a.employment_type === "daily" ? -1 : 1,
  );
  return slips;
}
