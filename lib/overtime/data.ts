import { loadPlannedDays } from "@/lib/shift-plan/rows";
import { createServiceClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { todayLocalDate } from "@/lib/daily-log";
import { loadPunchEnabled } from "@/lib/attendance/settings";
import { CLOCK_DAY, pairClocks, rosterGroupOf, type OtForm } from "@/lib/payroll/attendance-days";
import { isComp } from "@/lib/payroll/new-pay";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { addDays } from "@/lib/payroll/schedule";
import { loadPayrollSettings, type PayrollSettings } from "@/lib/payroll/settings";
import { compLedger, type CompEntry, type CompLedger } from "./comp";
import {
  MAX_DAYS_AHEAD,
  type ExistingRow,
  type OvertimeContext,
  type OvertimeKind,
  type OvertimeStatus,
  type OvertimeStep,
  type PayType,
  type Span,
} from "./form";

/**
 * 加班單與補休的讀取(migration-2.61),全部 service role:
 * 簽核的人、看全部的人在 RLS 上讀不到別人的單。**呼叫前頁面 / action 要先驗過這個人能看什麼。**
 */

type Admin = ReturnType<typeof createServiceClient>;

/** 表還沒建(migration-2.61 沒跑) */
export function isMissingOvertime(e: { message: string; code?: string } | null | undefined): boolean {
  return e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "PGRST202";
}

export type OvertimeItem = {
  id: string;
  date: string;
  start: number;
  end: number;
  kind: OvertimeKind;
  hours: number;
  reason: string;
  late: boolean;
};
export type OvertimeForm = {
  id: string;
  form_no: string;
  applicant_id: string;
  applicant_role: string;
  applicant: string;
  pay_type: PayType;
  note: string | null;
  status: OvertimeStatus;
  step: OvertimeStep | null;
  submitted_at: string;
  resolved_at: string | null;
  items: OvertimeItem[];
};
export type OvertimeApproval = {
  step: OvertimeStep;
  approver_id: string | null;
  approver: string | null;
  decision: "approved" | "rejected";
  comment: string | null;
  created_at: string;
};

const FORM_COLUMNS =
  "id, form_no, applicant_id, applicant_role, pay_type, note, status, step, submitted_at, resolved_at, employees(full_name), overtime_items(id, work_date, start_min, end_min, kind, hours, reason, late)";

type FormRow = Omit<OvertimeForm, "applicant" | "items"> & {
  employees: { full_name: string } | null;
  overtime_items: {
    id: string;
    work_date: string;
    start_min: number;
    end_min: number;
    kind: OvertimeKind;
    hours: number;
    reason: string;
    late: boolean;
  }[];
};

function toForm({ employees, overtime_items, ...r }: FormRow): OvertimeForm {
  return {
    ...r,
    applicant: employees?.full_name ?? "—",
    items: overtime_items
      .map((i) => ({
        id: i.id,
        date: i.work_date,
        start: i.start_min,
        end: i.end_min,
        kind: i.kind,
        hours: Number(i.hours) || 0,
        reason: i.reason,
        late: i.late,
      }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start),
  };
}

export function formHours(f: Pick<OvertimeForm, "items">): number {
  return f.items.reduce((t, i) => t + i.hours, 0);
}

/** 現在輪到這個人簽的單的 id。每一頁的紅色數字也用它,讀不到就當沒有 */
export async function loadWaitingIds(userId: string): Promise<string[]> {
  const { data, error } = await createServiceClient().rpc("overtime_waiting", { p_uid: userId });
  if (error) {
    if (!isMissingOvertime(error)) console.error("[overtime] 讀待簽失敗:", error.message);
    return [];
  }
  return (data ?? []) as string[];
}

/** 一批單,舊的在前 */
export async function loadForms(ids: readonly string[]): Promise<OvertimeForm[]> {
  if (ids.length === 0) return [];
  const { data, error } = await createServiceClient()
    .from("overtime_requests")
    .select(FORM_COLUMNS)
    .in("id", [...ids])
    .order("submitted_at")
    .returns<FormRow[]>();
  if (error) throw new Error("讀取加班單失敗：" + error.message);
  return (data ?? []).map(toForm);
}

/** 本人送過的,新的在前 */
export async function loadMyForms(userId: string, limit = 50): Promise<{ forms: OvertimeForm[]; missing: boolean }> {
  const { data, error } = await createServiceClient()
    .from("overtime_requests")
    .select(FORM_COLUMNS)
    .eq("applicant_id", userId)
    .order("submitted_at", { ascending: false })
    .limit(limit)
    .returns<FormRow[]>();
  if (error) {
    if (isMissingOvertime(error)) return { forms: [], missing: true };
    throw new Error("讀取加班單失敗：" + error.message);
  }
  return { forms: (data ?? []).map(toForm), missing: false };
}

/** 全部人、加班日期落在這段時間的單(有一列在裡面就算) */
export async function loadFormsBetween(from: string, to: string): Promise<OvertimeForm[]> {
  const db = createServiceClient();
  const { data: items, error } = await fetchAllRows<{ request_id: string }>((lo, hi) =>
    db
      .from("overtime_items")
      .select("id, request_id")
      .gte("work_date", from)
      .lte("work_date", to)
      .order("id")
      .range(lo, hi),
  );
  if (error) {
    if (isMissingOvertime(error)) return [];
    throw new Error("讀取加班單失敗：" + error.message);
  }
  const ids = [...new Set(items.map((i) => i.request_id))];
  const out: OvertimeForm[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...(await loadForms(ids.slice(i, i + 100))));
  return out.sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
}

export type OvertimeDetail = {
  form: OvertimeForm;
  approvals: OvertimeApproval[];
  /** 現在這一關可以簽的人 */
  signers: { id: string; name: string }[];
};

export async function loadFormDetail(id: string): Promise<OvertimeDetail | null> {
  const db = createServiceClient();
  const [form] = await loadForms([id]);
  if (!form) return null;
  const [approvalsRes, signersRes] = await Promise.all([
    db
      .from("overtime_approvals")
      .select("step, approver_id, decision, comment, created_at, profiles(full_name)")
      .eq("request_id", id)
      .order("created_at")
      .returns<(Omit<OvertimeApproval, "approver"> & { profiles: { full_name: string } | null })[]>(),
    form.step ? db.rpc("overtime_signers", { p_applicant: form.applicant_id, p_step: form.step }) : null,
  ]);
  if (approvalsRes.error) throw new Error("讀取簽核紀錄失敗：" + approvalsRes.error.message);
  const ids = (signersRes?.data ?? []) as string[];
  const { data: people } = ids.length
    ? await db.from("profiles").select("id, full_name").in("id", ids)
    : { data: [] };
  return {
    form,
    approvals: (approvalsRes.data ?? []).map(({ profiles, ...a }) => ({ ...a, approver: profiles?.full_name ?? null })),
    signers: (people ?? []).map((p) => ({ id: p.id as string, name: p.full_name as string })),
  };
}

const PAY_COLUMNS = "id, user_id, employment_type, amount, effective_from, note, created_by, created_at";

/** 送單要用的全部資料。null = 不在員工名冊(或已離職) */
export async function loadOvertimeContext(
  userId: string,
): Promise<{ context: OvertimeContext; settings: PayrollSettings } | null> {
  const db = createServiceClient();
  const today = todayLocalDate();
  const settings = await loadPayrollSettings(db);
  const lateDays = settings.new_pay.ot_late_days;
  // 往前多抓一週:判斷是那一週的第幾天;月初也要看得到整個月加了幾小時
  const back = addDays(today, -lateDays);
  const monthStart = `${back.slice(0, 7)}-01`;
  const from = addDays(back, -6);
  const to = addDays(today, MAX_DAYS_AHEAD);
  const [emp, pay, holidays, attendance, items, punchOn, punches, planned] = await Promise.all([
    db.from("employees").select("id, role, is_active").eq("id", userId).maybeSingle(),
    db.from("employee_pay_profiles").select(PAY_COLUMNS).eq("user_id", userId).returns<PayProfile[]>(),
    db.from("holidays").select("holiday_date, is_workday").gte("holiday_date", from).lte("holiday_date", to),
    db.from("attendance_days").select("work_date, days").eq("user_id", userId).gte("work_date", from).lte("work_date", today),
    db
      .from("overtime_items")
      .select("work_date, start_min, end_min, kind, hours, overtime_requests!inner(applicant_id, status)")
      .eq("overtime_requests.applicant_id", userId)
      .in("overtime_requests.status", ["pending", "approved"])
      .gte("work_date", monthStart)
      .lte("work_date", addDays(to, 31))
      .limit(1000),
    loadPunchEnabled(),
    db
      .from("attendance_events")
      .select("user_id, event_type, created_at")
      .eq("user_id", userId)
      .in("event_type", ["clock_in", "clock_out"])
      .gte("created_at", `${back}T00:00:00+08:00`)
      .order("created_at")
      .limit(1000),
    loadPlannedDays(db, userId, from),
  ]);
  const error = emp.error ?? pay.error ?? holidays.error ?? attendance.error ?? items.error ?? punches.error ?? planned.error;
  if (error) throw new Error("讀取加班資料失敗：" + error.message);
  if (!emp.data || emp.data.is_active === false) return null;
  const group = rosterGroupOf(emp.data.role as string);
  const spans = new Map<string, readonly Span[]>();
  for (const [k, d] of pairClocks((punches.data ?? []) as { user_id: string; event_type: string; created_at: string }[])) {
    if (d.complete) spans.set(k.slice(k.indexOf("|") + 1), d.spans);
  }
  return {
    settings,
    context: {
      today,
      // 還沒設定薪制的人:現場先當日薪、辦公室當月薪
      payType: payProfileOn(pay.data ?? [], today)?.employment_type ?? (group === "office" ? "monthly" : "daily"),
      workDay: { start: CLOCK_DAY[group].start, end: CLOCK_DAY[group].end },
      holidays: new Map((holidays.data ?? []).map((h) => [h.holiday_date as string, h.is_workday === true])),
      recorded: new Map((attendance.data ?? []).map((a) => [a.work_date as string, Number(a.days) || 0])),
      planned: planned.days,
      existing: (items.data ?? []).map(
        (i): ExistingRow => ({
          date: i.work_date as string,
          start: i.start_min as number,
          end: i.end_min as number,
          kind: i.kind as OvertimeKind,
          hours: Number(i.hours) || 0,
        }),
      ),
      rules: {
        lateDays,
        weekdayCap: settings.new_pay.ot_weekday_cap,
        offDayCap: settings.new_pay.ot_offday_cap,
        monthCap: settings.work_rules.monthly_ot_cap_hours,
      },
      punches: punchOn ? spans : null,
    },
  };
}

/* ---------------- 出勤登記用 ---------------- */

export type DayForm = OtForm & {
  /** 單子上幾小時 */
  hours: number;
  /** 還在簽核中的(不算,只是提醒) */
  pending: boolean;
  id: string;
};

/** 「人|日期」→ 那天的加班單;有核准的就只看核准的 */
export function indexDayForms(forms: readonly OvertimeForm[]): Record<string, DayForm> {
  const out: Record<string, DayForm> = {};
  for (const status of ["approved", "pending"] as const) {
    for (const f of forms.filter((x) => x.status === status)) {
      for (const i of f.items) {
        const k = `${f.applicant_id}|${i.date}`;
        const cur = out[k];
        if (cur && !cur.pending && status === "pending") continue;
        out[k] = {
          id: cur?.id ?? f.id,
          pending: status === "pending",
          hours: (cur?.hours ?? 0) + i.hours,
          windows: [...(cur?.windows ?? []), [i.start, i.end]],
          ...(f.pay_type === "monthly" && i.kind !== "weekday" ? { off: true } : {}),
        };
      }
    }
  }
  return out;
}

/* ---------------- 補休 ---------------- */

export type CompPerson = {
  id: string;
  name: string;
  active: boolean;
  payProfiles: PayProfile[];
  ledger: CompLedger;
  /** 還在簽核中的補休假單有幾張(有的話先不能結清) */
  pendingLeaves: number;
  /** 結清過幾次 */
  payouts: number;
};

/**
 * 補休餘額。沒給 ids = 全部月薪人員。
 * 只算新制開始之後、那一天是月薪的加班;選了「給加班費」的那幾天不算。
 * until = 離職結清:只算那天以前、已經核准的補休假單(還在簽核的不算休過)。
 * except = 正在看的那張假單,不算進已用。
 */
export async function loadCompPeople(
  ids?: readonly string[],
  given?: PayrollSettings,
  today = todayLocalDate(),
  { until, except }: { until?: string; except?: string } = {},
): Promise<{ people: CompPerson[]; missing: boolean }> {
  const db = createServiceClient();
  const settings = given ?? (await loadPayrollSettings(db));
  const start = `${settings.new_pay.start_month}-01`;
  let employeesQ = db.from("employees").select("id, full_name, is_active");
  let payQ = db.from("employee_pay_profiles").select(PAY_COLUMNS);
  let leavesQ = db
    .from("leave_requests")
    .select("applicant_id, start_at, total_hours, status")
    .eq("leave_type", "comp")
    .in("status", ["pending", "approved"]);
  if (except) leavesQ = leavesQ.neq("id", except);
  let payoutsQ = db.from("comp_payouts").select("user_id, lines");
  if (ids) {
    const list = [...ids];
    employeesQ = employeesQ.in("id", list);
    payQ = payQ.in("user_id", list);
    leavesQ = leavesQ.in("applicant_id", list);
    payoutsQ = payoutsQ.in("user_id", list);
  }
  const [employees, pay, ot, leaves, payouts] = await Promise.all([
    employeesQ.order("full_name"),
    payQ.returns<PayProfile[]>(),
    loadOtDays(db, start, ids),
    leavesQ.limit(1000),
    payoutsQ.limit(1000),
  ]);
  // enum 還沒有 comp(22P02)、表還沒建 = migration-2.61 沒跑
  if (isMissingOvertime(payouts.error) || leaves.error?.code === "22P02") return { people: [], missing: true };
  const error = employees.error ?? pay.error ?? ot.error ?? leaves.error ?? payouts.error;
  if (error) throw new Error("讀取補休資料失敗：" + error.message);

  const by = <T,>(rows: readonly T[], id: (r: T) => string) => {
    const m = new Map<string, T[]>();
    for (const r of rows) (m.get(id(r)) ?? m.set(id(r), []).get(id(r))!).push(r);
    return m;
  };
  const payBy = by(pay.data ?? [], (p) => p.user_id);
  const otBy = by(ot.data, (r) => r.user_id);
  const leaveBy = by(leaves.data ?? [], (l) => l.applicant_id as string);
  const payoutBy = by(payouts.data ?? [], (p) => p.user_id as string);

  const people = (employees.data ?? []).flatMap((e): CompPerson[] => {
    const id = e.id as string;
    const payProfiles = payBy.get(id) ?? [];
    const entries: CompEntry[] = (otBy.get(id) ?? [])
      .filter((r) => payProfileOn(payProfiles, r.work_date)?.employment_type === "monthly" && isComp(r, settings.new_pay))
      .map((r) => ({ date: r.work_date, hours: Number(r.ot_hours) || 0 }));
    const mine = (leaveBy.get(id) ?? []).filter(
      (l) => !until || (l.status === "approved" && new Date(l.start_at as string).getTime() < Date.parse(`${until}T24:00:00+08:00`)),
    );
    const paid = payoutBy.get(id) ?? [];
    const monthlyNow = payProfileOn(payProfiles, today)?.employment_type === "monthly";
    if (!monthlyNow && entries.length === 0) return [];
    return [
      {
        id,
        name: e.full_name as string,
        active: e.is_active !== false,
        payProfiles,
        ledger: compLedger({
          entries,
          leaves: mine.map((l) => ({
            date: new Date(l.start_at as string).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" }),
            hours: Number(l.total_hours) || 0,
          })),
          payouts: paid.map((p) => ({ lines: p.lines as CompEntry[] })),
          today,
        }),
        pendingLeaves: mine.filter((l) => l.status === "pending").length,
        payouts: paid.length,
      },
    ];
  });
  return { people, missing: false };
}

type OtDay = { user_id: string; work_date: string; ot_hours: number; ot_comp: boolean | null };

function loadOtDays(db: Admin, start: string, ids?: readonly string[]) {
  return fetchAllRows<OtDay>((lo, hi) => {
    let q = db.from("attendance_days").select("user_id, work_date, ot_hours, ot_comp").gte("work_date", start).gt("ot_hours", 0);
    if (ids) q = q.in("user_id", [...ids]);
    return q.order("work_date").order("user_id").range(lo, hi).returns<OtDay[]>();
  });
}

/** 本人的補休;不是月薪人員(或資料庫還沒更新)→ null */
export async function loadMyComp(userId: string): Promise<CompLedger | null> {
  try {
    return (await loadCompPeople([userId])).people[0]?.ledger ?? null;
  } catch (e) {
    console.error("[overtime] 讀補休失敗:", (e as Error).message);
    return null;
  }
}
