import type { SupabaseClient } from "@supabase/supabase-js";
import { loadDayCloseRows } from "@/lib/day-check/close";
import { loadNoShows } from "@/lib/day-check/no-show";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { fullDayLeaveDates } from "@/lib/leave";
import { leaveCloseChecks } from "@/lib/leaves/close";
import { loadLeavesBetween, type LeaveForm } from "@/lib/leaves/data";
import { loadCompPeople } from "@/lib/overtime/data";
import { loadPlanBook } from "@/lib/shift-plan/rows";
import { createServiceClient } from "@/lib/supabase/server";
import { awolAlerts, isOnMonthRoster, rosterGroupOf } from "./attendance-days";
import { insuranceInMonth, isInsuranceMode, type EmployeeInsurance } from "./insurance";
import { insuredCompanyOn, type InsuredRow } from "./insured";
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
import {
  currentQuarter,
  isNewPayMonth,
  missingDays,
  offHolidaysOf,
  payoutQuarter,
  quarterInput,
  type AttendanceInput,
  type MissingDay,
  type StopPeriod,
} from "./new-pay";
import type { PayProfile } from "./pay-profiles";
import { addDays } from "./schedule";
import { loadPayrollSettings, type PayrollSettings } from "./settings";
import { planBook } from "./shift-plan";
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

/** 最近一個已鎖定的月份(薪資單頁打開時先看它);沒有或讀不到 → null */
export async function latestClosedMonth(supabase: SupabaseClient): Promise<string | null> {
  const { data, error } = await supabase
    .from("pay_runs")
    .select("pay_month")
    .eq("status", "closed")
    .order("pay_month", { ascending: false })
    .limit(1)
    .maybeSingle();
  return error || !data ? null : (data.pay_month as string);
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
    newPay: settings.new_pay,
    otMonthCap: settings.work_rules.monthly_ot_cap_hours,
  };
}

/** 該有出勤紀錄卻沒有的日子;鎖定前要有人看過 */
export type MissingDays = MissingDay[];

export type LiveMonth = {
  slips: Slip[];
  unpaid: UnpaidPerson[];
  check: CloseCheck;
  missing: MissingDays;
  formula: PayFormula;
  settings: PayrollSettings;
  /** 任何一張表讀不到(migration 沒跑)*/
  missingTables: boolean;
};

type EmployeeRow = {
  id: string;
  full_name: string;
  company: string | null;
  role: string;
  is_active: boolean;
  hired_on: string | null;
  left_on: string | null;
  perf_bonus?: boolean;
};
type AttendanceRow = AttendanceInput & { user_id: string };

/** migration-2.57 的欄位還沒建立的環境:少讀那幾欄,照舊算 */
async function loadEmployeeRows(supabase: SupabaseClient) {
  const read = (columns: string) => supabase.from("employees").select(columns).order("full_name").returns<EmployeeRow[]>();
  const base = "id, full_name, company, role, is_active, hired_on, left_on";
  const res = await read(`${base}, perf_bonus`);
  return res.error ? read(base) : res;
}

async function loadAttendanceRows(supabase: SupabaseClient, from: string, to: string) {
  const read = (columns: string) =>
    fetchAllRows<AttendanceRow>((lo, hi) =>
      supabase
        .from("attendance_days")
        .select(columns)
        .gte("work_date", from)
        .lte("work_date", to)
        .order("work_date", { ascending: true })
        .order("user_id", { ascending: true })
        .range(lo, hi)
        .returns<AttendanceRow[]>(),
    );
  const base = "user_id, work_date, days, ot_hours, note";
  const res = await read(`${base}, reported, ot_comp`);
  return res.error ? read(base) : res;
}

/** 請整天假、那天又有打卡的(人 → 日期)。只是提醒,讀不到就當沒有。有整天假的人才查打卡 */
async function loadLeavePunches(
  supabase: SupabaseClient,
  leaves: readonly LeaveForm[],
  from: string,
  to: string,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const start = `${from}T00:00:00+08:00`;
  const end = `${addDays(to, 1)}T00:00:00+08:00`;
  const days = new Set(
    leaves
      .filter((l) => l.status === "approved")
      .flatMap((l) => fullDayLeaveDates(l.startAt, l.endAt).map((d) => `${l.applicant_id}|${d}`)),
  );
  if (days.size === 0) return out;
  const { data: punches } = await supabase
    .from("attendance_events")
    .select("user_id, created_at")
    .eq("event_type", "clock_in")
    .in("user_id", [...new Set([...days].map((k) => k.split("|")[0]))])
    .gte("created_at", start)
    .lt("created_at", end)
    .order("created_at")
    .limit(1000);
  for (const p of punches ?? []) {
    const id = p.user_id as string;
    const date = new Date(p.created_at as string).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
    if (!days.has(`${id}|${date}`)) continue;
    const list = out.get(id) ?? out.set(id, []).get(id)!;
    if (!list.includes(date)) list.push(date);
  }
  return out;
}

/** 這個月已經記過扣項的假單 */
async function loadCutLeaves(month: string): Promise<Set<string>> {
  const { data, error } = await createServiceClient().from("leave_cuts").select("leave_id").eq("pay_month", month).limit(1000);
  if (error) console.error("[close] 讀假單扣項失敗:", error.message);
  return new Set((data ?? []).map((c) => c.leave_id as string));
}

/** 誰哪一天起保在哪一家(薪水由那一家付);migration-2.67 沒套 = 沒有紀錄,照員工名冊的公司 */
export async function loadInsuredRows(): Promise<InsuredRow[]> {
  const { data, error } = await createServiceClient().from("insured_companies").select("employee_id, from_on, company").limit(1000);
  if (error) console.error("[close] 讀投保公司失敗:", error.message);
  return (data ?? []) as InsuredRow[];
}

/** 即時試算一個月。today = 台北今天(YYYY-MM-DD) */
export async function loadLiveSlips(supabase: SupabaseClient, month: string, today: string): Promise<LiveMonth> {
  const { from, to } = monthRange(month);
  // 前後各多 6 天:跨月的那一週才判斷得出哪一天是第 6、第 7 天上班
  const aroundFrom = addDays(from, -6);
  const aroundTo = addDays(to, 6);
  // 績效獎金:發放月要上一季,其他月份只要這一季到目前的天數
  const settings = await loadPayrollSettings(createServiceClient());
  const newPay = isNewPayMonth(settings.new_pay, month);
  const payout = newPay ? payoutQuarter(month) : null;
  const current = currentQuarter(month);
  // 留職停薪會停底薪,所以讀不到假單就不能算(丟出去,不要默默多發)
  const leavesPromise = loadLeavesBetween(from, to);

  const [
    employeesRes,
    payRes,
    itemsRes,
    recurringRes,
    monthRes,
    insuranceRes,
    attendanceRes,
    holidaysRes,
    quarterRes,
    leaves,
    leavePunches,
    cutLeaves,
    insured,
    comp,
    scheduleRes,
    noShows,
  ] = await Promise.all([
    // 離職的也撈:這個月有出勤 / 當月加減項的離職員工一樣要結(isOnMonthRoster)
    loadEmployeeRows(supabase),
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
    loadAttendanceRows(supabase, aroundFrom, aroundTo),
    supabase
      .from("holidays")
      .select("holiday_date, is_workday")
      .gte("holiday_date", aroundFrom)
      .lte("holiday_date", aroundTo),
    newPay
      ? fetchAllRows<{ user_id: string; work_date: string; days: number; note: string | null }>((lo, hi) =>
          supabase
            .from("attendance_days")
            .select("user_id, work_date, days, note")
            .gte("work_date", payout?.from ?? current.from)
            .lte("work_date", to)
            .order("work_date", { ascending: true })
            .order("user_id", { ascending: true })
            .range(lo, hi),
        )
      : { data: [], error: null },
    leavesPromise,
    leavesPromise.then((list) => loadLeavePunches(supabase, list, from, to)),
    loadCutLeaves(month),
    loadInsuredRows(),
    // 只是提醒:讀不到不擋結算
    newPay
      ? loadCompPeople(undefined, settings).catch((e: Error) => {
          console.error("[close] 讀補休失敗:", e.message);
          return { people: [] };
        })
      : { people: [] },
    // 國定假日班表沒排的不給假日工資 → 讀不到就不能算
    newPay
      ? loadPlanBook(createServiceClient(), aroundFrom, aroundTo)
      : { book: planBook([], []), error: null },
    // 有排班、沒來也沒請假的日子算曠職,那一季沒有績效獎金 → 讀不到就不能算
    newPay ? loadNoShows({ from: payout?.from ?? current.from, to, today }) : new Map<string, string[]>(),
  ]);

  const missingTables = !!(
    employeesRes.error ||
    payRes.error ||
    itemsRes.error ||
    recurringRes.error ||
    monthRes.error ||
    insuranceRes.error ||
    attendanceRes.error ||
    holidaysRes.error ||
    quarterRes.error ||
    scheduleRes.error
  );
  const shifts = scheduleRes.book;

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
  // 含前後 6 天
  const aroundByUser = new Map<string, AttendanceInput[]>();
  for (const a of attendanceRes.data) {
    const row: AttendanceInput = {
      work_date: a.work_date,
      days: Number(a.days) || 0,
      ot_hours: Number(a.ot_hours) || 0,
      reported: a.reported === true,
      ot_comp: a.ot_comp ?? null,
      note: a.note ?? null,
    };
    (aroundByUser.get(a.user_id) ?? aroundByUser.set(a.user_id, []).get(a.user_id)!).push(row);
  }
  const quarterByUser = new Map<string, { work_date: string; days: number; note: string | null }[]>();
  for (const a of quarterRes.data) {
    const row = { work_date: a.work_date, days: Number(a.days) || 0, note: a.note };
    (quarterByUser.get(a.user_id) ?? quarterByUser.set(a.user_id, []).get(a.user_id)!).push(row);
  }
  const holidayMap = new Map((holidaysRes.data ?? []).map((h) => [h.holiday_date as string, h.is_workday === true]));
  const holidays = [...holidayMap].filter(([, work]) => !work).map(([date]) => date);
  const stopsByUser = new Map<string, StopPeriod[]>();
  for (const l of leaves) {
    if (l.leave_type !== "unpaid" || l.status !== "approved") continue;
    stopsByUser.set(l.applicant_id, [...(stopsByUser.get(l.applicant_id) ?? []), { from: l.from, to: l.to }]);
  }

  const formula = formulaFrom(settings);
  const slips: Slip[] = [];
  const unpaid: UnpaidPerson[] = [];
  const inactiveNames: string[] = [];
  const monthItemUsers = new Set(monthItems.map((i) => i.user_id));
  const people: Parameters<typeof missingDays>[0]["people"][number][] = [];
  const dailyWorked = new Set<string>();
  const unplannedDays: { name: string; dates: string[] }[] = [];

  for (const p of employeesRes.data ?? []) {
    const { id, hired_on, left_on } = p;
    const isActive = p.is_active !== false;
    const around = aroundByUser.get(id) ?? [];
    const attendance = around.filter((a) => a.work_date >= from && a.work_date <= to);
    const hasMonthData = attendance.some((a) => a.days > 0 || a.ot_hours > 0) || monthItemUsers.has(id);
    if (!isOnMonthRoster({ id, role: p.role, isActive }, settings.roster, hasMonthData)) continue;
    if (!isActive) inactiveNames.push(p.full_name);
    const payProfiles = payByUser.get(id) ?? [];
    const stops = stopsByUser.get(id) ?? [];
    const quarterRows = quarterByUser.get(id) ?? [];
    const lines = buildPayLines(id, items, recurring, monthItems);
    const unplanned = holidays.filter((d) => shifts.off(id, d));
    const slip = computeSlip(
      {
        user: {
          id,
          name: p.full_name,
          company: insuredCompanyOn(insured.filter((r) => r.employee_id === id), to, p.company),
          group: rosterGroupOf(p.role),
          hired_on,
          left_on,
          stops,
          perf_bonus: p.perf_bonus !== false,
        },
        payProfiles,
        attendance,
        around,
        holidays,
        unplanned,
        quarter: payout ? quarterInput(payout, quarterRows, settings.new_pay, payout.to, noShows.get(id)) : null,
        progress: newPay ? quarterInput(current, quarterRows, settings.new_pay, to, noShows.get(id)) : null,
        lines,
        insurance: insuranceInMonth(insuranceByUser.get(id) ?? null, { userId: id, leftOn: left_on, monthStart: from }),
      },
      to,
      formula,
      settings.insurance,
    );
    people.push({
      id,
      name: p.full_name,
      employment: { hired_on, left_on, stops },
      payProfiles,
      recorded: new Set(attendance.map((a) => a.work_date)),
    });
    if (slip?.employment_type === "daily") {
      const unpaidOff = offHolidaysOf(payProfiles, { hired_on, left_on, stops }, around, unplanned).filter((d) => d >= from && d <= to);
      if (unpaidOff.length > 0) unplannedDays.push({ name: p.full_name, dates: unpaidOff });
      for (const a of attendance) if (a.days > 0) dailyWorked.add(a.work_date);
    }
    if (slip) {
      slips.push(slip);
    } else {
      unpaid.push({
        id,
        name: p.full_name,
        hasData: attendance.some((a) => a.days > 0 || a.ot_hours > 0) || lines.length > 0,
      });
    }
  }

  // 日薪在前、月薪在後(跟出勤登記、加減項頁同一個順序)
  slips.sort((a, b) => (a.employment_type === b.employment_type ? 0 : a.employment_type === "daily" ? -1 : 1));

  // 上一季系統裡沒有出勤的人(例:上線前的季度):獎金算不出來,講清楚,不要默默變成 0
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const named = (id: string, dates: string[]) => (nameOf.has(id) ? [{ name: nameOf.get(id)!, dates }] : []);
  const namedAll = (m: ReadonlyMap<string, string[]>) => [...m].flatMap(([id, dates]) => named(id, dates));
  const dayRows = newPay
    ? await loadDayCloseRows({
        from,
        to,
        today,
        recorded: new Set(attendanceRes.data.map((a) => `${a.user_id}|${a.work_date}`)),
        worked: attendanceRes.data.filter((a) => Number(a.days) > 0 && a.work_date >= from && a.work_date <= to),
        off: shifts.off,
      }).catch((e: Error) => {
        // 只是提醒:讀不到不擋結算
        console.error("[close] 讀出工核對失敗:", e.message);
        return null;
      })
    : null;
  const check = checkBeforeClose({
    today,
    monthEnd: to,
    slips,
    unpaid,
    inactiveNames,
    newPay,
    // 新制的月份放進「要看過才能鎖」的清單(下面的 missing)
    leavePunches: newPay ? [] : [...leavePunches].flatMap(([id, dates]) => named(id, dates)),
    awol: awolAlerts(
      attendanceRes.data.map((a) => ({ user_id: a.user_id, work_date: a.work_date, days: Number(a.days) || 0, note: a.note ?? null })),
      month,
    ).flatMap((a) => named(a.user_id, a.dates)),
    compLeft: comp.people.flatMap((p) => {
      const hours = p.active ? p.ledger.overdue : p.ledger.left + p.ledger.overdue;
      return hours > 0 ? [{ name: p.name, hours, left: !p.active }] : [];
    }),
    // 舊制的月份沒有照假單扣薪的規則
    leaves: newPay
      ? leaveCloseChecks({
          month,
          leaves,
          cut: cutLeaves,
          people: new Map(people.map((p) => [p.id, { hiredOn: p.employment.hired_on ?? null, payProfiles: p.payProfiles }])),
          recorded: new Map(attendanceRes.data.map((a) => [`${a.user_id}|${a.work_date}`, Number(a.days) || 0])),
          holidays: holidayMap,
          ratios: settings.leave_pay_ratios,
          divisor: settings.work_rules.monthly_divisor_days,
        })
      : undefined,
    days: dayRows
      ? {
          requests: namedAll(dayRows.requests),
          undecided: namedAll(dayRows.undecided),
          todo: namedAll(dayRows.todo),
          fixes: dayRows.fixes,
          unplanned: unplannedDays,
          otLate: namedAll(dayRows.otLate),
          noShows: payout ? slips.flatMap((s) => noShowNote(s, noShows.get(s.user_id) ?? [], payout.to)) : [],
        }
      : undefined,
  });
  const noQuarter = payout ? slips.filter((s) => s.extra?.perf?.status === "ok" && s.extra.perf.days === 0) : [];
  if (payout && noQuarter.length > 0) {
    check.warnings.push(
      `${noQuarter.map((s) => s.name).join("、")} 在${payout.label}沒有出勤紀錄，系統算不出績效獎金；有達標的話，用「加減項」補這一筆`,
    );
  }

  return {
    slips,
    unpaid,
    check,
    // 月份還沒過完不用列:今天以後的本來就還沒登記
    missing:
      today < to
        ? []
        : [
            ...withoutPunched(
              missingDays({ month, monthEnd: to, today, people, holidays: new Set(holidays), dailyWorked, off: newPay ? shifts.off : undefined }),
              dayRows?.unconfirmed,
            ),
            ...(newPay ? daysToCheck(people, dayRows?.unconfirmed ?? new Map(), leavePunches, aroundByUser, from, to) : []),
          ],
    formula,
    settings,
    missingTables,
  };
}

/** 有打卡的那幾天另外列(「還沒確認出工」),不重複 */
function withoutPunched(list: MissingDay[], unconfirmed: ReadonlyMap<string, string[]> | undefined): MissingDay[] {
  return list.flatMap((p) => {
    const dates = p.dates.filter((d) => !unconfirmed?.get(p.id)?.includes(d));
    return dates.length > 0 ? [{ ...p, dates }] : [];
  });
}

/** 有紀錄、但還沒弄清楚的日子:打了卡沒確認、整天假又有打卡、備註寫「請核對」 */
function daysToCheck(
  people: readonly { id: string; name: string }[],
  unconfirmed: ReadonlyMap<string, string[]>,
  leavePunches: ReadonlyMap<string, string[]>,
  rows: ReadonlyMap<string, AttendanceInput[]>,
  from: string,
  to: string,
): MissingDay[] {
  return people.flatMap(({ id, name }) => {
    const punched = unconfirmed.get(id) ?? [];
    const leave = (leavePunches.get(id) ?? []).filter((d) => !punched.includes(d));
    const noted = (rows.get(id) ?? [])
      .filter((r) => r.work_date >= from && r.work_date <= to && (r.note ?? "").includes("請核對"))
      .map((r) => r.work_date)
      .filter((d) => !leave.includes(d));
    return [
      { id, name, dates: punched, why: "有打卡，還沒確認出工" },
      { id, name, dates: leave, why: "請整天假，但有打卡" },
      { id, name, dates: noted, why: "備註寫「請核對」" },
    ].filter((x) => x.dates.length > 0);
  });
}

/** 天數夠、只因為沒來也沒請假的日子而沒有績效獎金的人 */
function noShowNote(s: Slip, days: readonly string[], until: string): { name: string; dates: string[] }[] {
  const p = s.extra?.perf;
  const dates = days.filter((d) => d <= until);
  return p?.absent && p.status === "ok" && p.std > 0 && p.days >= p.std && dates.length > 0 ? [{ name: s.name, dates }] : [];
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
