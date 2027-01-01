import { fetchAllRows } from "@/lib/db/fetch-all";
import { todayLocalDate } from "@/lib/daily-log";
import { leaveDayOf } from "@/lib/leave";
import { annualBalance, type AnnualBalance } from "@/lib/leaving/annual";
import { loadCompPeople } from "@/lib/overtime/data";
import { rosterGroupOf } from "@/lib/payroll/attendance-days";
import type { StopPeriod } from "@/lib/payroll/new-pay";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { addDays } from "@/lib/payroll/schedule";
import { loadPayrollSettings, type PayrollSettings } from "@/lib/payroll/settings";
import { loadPlannedDays } from "@/lib/shift-plan/rows";
import { createServiceClient } from "@/lib/supabase/server";
import type { LeaveDecision, LeaveStatus, LeaveType, UserRole } from "@/lib/types";
import {
  spreadLeave,
  type AnnualSource,
  type DayContext,
  type LeavePart,
  type LeaveRules,
  type LeaveStep,
  type PastLeave,
  type PayType,
  type Relative,
  type StopReason,
} from "./rules";

/**
 * 假單的讀取(migration-2.65),全部 service role:主管、會計在 RLS 上讀不到別人的假單。
 * **呼叫前頁面 / action 要先驗過這個人能看什麼**(自己的、輪到自己、簽過、有「全部人的假單」)。
 */

type Admin = ReturnType<typeof createServiceClient>;

export function isMissingLeaves(e: { message: string; code?: string } | null | undefined): boolean {
  return e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "PGRST202" || e?.code === "42703";
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });

export type LeaveForm = {
  id: string;
  form_no: string | null;
  applicant_id: string;
  applicant_role: UserRole;
  applicant: string;
  leave_type: LeaveType;
  /** null = 2.65 以前的舊假單 */
  pay_type: PayType | null;
  other_name: string | null;
  kind_at: string | null;
  over_limit: boolean;
  from: string;
  to: string;
  part: LeavePart;
  startAt: string;
  endAt: string;
  days: number;
  relative: Relative | null;
  stop_reason: StopReason | null;
  reason: string;
  phone: string | null;
  note: string | null;
  agent: string | null;
  agent_phone: string | null;
  attachment_path: string | null;
  proxy_id: string | null;
  back_on: string | null;
  status: LeaveStatus;
  step: LeaveStep | null;
  submitted_at: string;
  resolved_at: string | null;
  cancelled_at: string | null;
};

const COLUMNS =
  "id, form_no, applicant_id, applicant_role, leave_type, pay_type, other_name, kind_at, over_limit, date_from, date_to, part, start_at, end_at, total_hours, relative, stop_reason, reason, phone, note, agent_phone, attachment_path, proxy_id, back_on, status, step, submitted_at, resolved_at, cancelled_at, applicant:profiles!leave_requests_applicant_id_fkey(full_name), agent:employees!leave_requests_agent_id_fkey(full_name)";

type Row = Omit<LeaveForm, "applicant" | "agent" | "from" | "to" | "part" | "startAt" | "endAt" | "days"> & {
  date_from: string | null;
  date_to: string | null;
  part: LeavePart | null;
  start_at: string;
  end_at: string;
  total_hours: number;
  applicant: { full_name: string | null } | null;
  agent: { full_name: string } | null;
};

/** 日期欄是 2.65 才有的;舊假單從起訖時間推 */
function period(r: { date_from: string | null; date_to: string | null; part?: LeavePart | null; start_at: string; end_at: string }) {
  return {
    from: r.date_from ?? day(r.start_at),
    to: r.date_to ?? day(new Date(Date.parse(r.end_at) - 1).toISOString()),
    part: r.part ?? ("time" as const),
    startAt: r.start_at,
    endAt: r.end_at,
  };
}

function toForm(row: Row): LeaveForm {
  const { applicant, agent, date_from, date_to, part, start_at, end_at, total_hours, ...r } = row;
  return {
    ...r,
    ...period({ date_from, date_to, part, start_at, end_at }),
    days: (Number(total_hours) || 0) / 8,
    applicant: applicant?.full_name ?? "—",
    agent: agent?.full_name ?? null,
  };
}

/** 現在等這個人處理的假單(輪到他簽,或等他判定假別)。每一頁的紅色數字也用它,讀不到就當沒有 */
export async function loadWaitingLeaveIds(userId: string): Promise<string[]> {
  const { data, error } = await createServiceClient().rpc("leaves_waiting", { p_uid: userId });
  if (error) {
    if (!isMissingLeaves(error)) console.error("[leaves] 讀待簽失敗:", error.message);
    return [];
  }
  return (data ?? []) as string[];
}

/** 一批假單,舊的在前 */
export async function loadLeaves(ids: readonly string[]): Promise<LeaveForm[]> {
  if (ids.length === 0) return [];
  const { data, error } = await createServiceClient()
    .from("leave_requests")
    .select(COLUMNS)
    .in("id", [...ids])
    .order("submitted_at")
    .returns<Row[]>();
  if (error) throw new Error("讀取假單失敗：" + error.message);
  return (data ?? []).map(toForm);
}

/** 本人送過的,新的在前 */
export async function loadMyLeaves(userId: string, limit = 50): Promise<{ forms: LeaveForm[]; missing: boolean }> {
  const { data, error } = await createServiceClient()
    .from("leave_requests")
    .select(COLUMNS)
    .eq("applicant_id", userId)
    .order("submitted_at", { ascending: false })
    .limit(limit)
    .returns<Row[]>();
  if (error) {
    if (isMissingLeaves(error)) return { forms: [], missing: true };
    throw new Error("讀取假單失敗：" + error.message);
  }
  return { forms: (data ?? []).map(toForm), missing: false };
}

/** 全部人、請假期間碰到這段日期的 */
export async function loadLeavesBetween(from: string, to: string): Promise<LeaveForm[]> {
  const db = createServiceClient();
  const { data, error } = await fetchAllRows<Row>((lo, hi) =>
    db
      .from("leave_requests")
      .select(COLUMNS)
      .lt("start_at", `${addDays(to, 1)}T00:00:00+08:00`)
      .gt("end_at", `${from}T00:00:00+08:00`)
      .order("start_at", { ascending: false })
      .order("id")
      .range(lo, hi)
      .returns<Row[]>(),
  );
  if (error) {
    if (isMissingLeaves(error)) return [];
    throw new Error("讀取假單失敗：" + error.message);
  }
  return data.map(toForm);
}

export type LeaveApproval = {
  step: "accountant" | LeaveStep | null;
  approver_id: string | null;
  approver: string | null;
  decision: LeaveDecision;
  comment: string | null;
  created_at: string;
};
export type LeaveDetail = {
  form: LeaveForm;
  approvals: LeaveApproval[];
  /** 現在可以處理的人 */
  signers: { id: string; name: string }[];
};

export async function loadLeaveDetail(id: string): Promise<LeaveDetail | null> {
  const db = createServiceClient();
  const [form] = await loadLeaves([id]);
  if (!form) return null;
  const [approvalsRes, signersRes] = await Promise.all([
    db
      .from("leave_approvals")
      .select("step, approver_id, decision, comment, created_at, profiles(full_name)")
      .eq("request_id", id)
      .order("created_at")
      .returns<(Omit<LeaveApproval, "approver"> & { profiles: { full_name: string } | null })[]>(),
    form.status === "pending" ? db.rpc("leave_signers", { p_id: id }) : null,
  ]);
  if (approvalsRes.error) throw new Error("讀取簽核紀錄失敗：" + approvalsRes.error.message);
  const ids = (signersRes?.data ?? []) as string[];
  const { data: people } = ids.length ? await db.from("profiles").select("id, full_name").in("id", ids) : { data: [] };
  return {
    form,
    approvals: (approvalsRes.data ?? []).map(({ profiles, ...a }) => ({ ...a, approver: profiles?.full_name ?? null })),
    signers: (people ?? []).map((p) => ({ id: p.id as string, name: p.full_name as string })),
  };
}

/** 送出之後會經過誰(表單下面那一行)。讀不到就不顯示 */
export async function loadLeaveRoute(userId: string): Promise<{ step: LeaveStep; names: string[] }[]> {
  const db = createServiceClient();
  const steps = ["lead", "deputy", "owner"] as const;
  const res = await Promise.all(steps.map((s) => db.rpc("overtime_signers", { p_applicant: userId, p_step: s })));
  const ids = res.map((r) => (r.data ?? []) as string[]);
  const all = [...new Set(ids.flat())];
  const { data } = all.length ? await db.from("profiles").select("id, full_name").in("id", all) : { data: [] };
  const names = new Map((data ?? []).map((p) => [p.id as string, p.full_name as string]));
  return steps.flatMap((step, i) =>
    ids[i].length ? [{ step, names: ids[i].map((id) => names.get(id)).filter((n): n is string => !!n) }] : [],
  );
}

/* ---------------- 特休 ---------------- */

const PAY_COLUMNS = "id, user_id, employment_type, amount, effective_from, note, created_by, created_at";

type Person = {
  id: string;
  name: string;
  role: UserRole;
  company: string | null;
  phone: string | null;
  active: boolean;
  payProfiles: PayProfile[];
  annual: AnnualSource;
};

async function loadHolidayMap(db: Admin, from: string, to: string): Promise<Map<string, boolean>> {
  const { data, error } = await db
    .from("holidays")
    .select("holiday_date, is_workday")
    .gte("holiday_date", from)
    .lte("holiday_date", to)
    .limit(1000);
  if (error) throw new Error("讀取假日失敗：" + error.message);
  return new Map((data ?? []).map((h) => [h.holiday_date as string, h.is_workday === true]));
}

/**
 * 員工、薪制、特休用掉幾天。沒給 ids = 全部人。
 * onlyApproved = 離職結清(還在簽核的不算休過);except = 正在看的那一張,不算進已用。
 */
async function loadPeople(
  db: Admin,
  on: string,
  holidays: ReadonlyMap<string, boolean>,
  { ids, onlyApproved = false, except }: { ids?: readonly string[]; onlyApproved?: boolean; except?: string } = {},
): Promise<Person[]> {
  let employeesQ = db
    .from("employees")
    .select("id, full_name, role, company, phone, is_active, hired_on, annual_used, annual_used_from");
  let payQ = db.from("employee_pay_profiles").select(PAY_COLUMNS);
  if (ids) {
    employeesQ = employeesQ.in("id", [...ids]);
    payQ = payQ.in("user_id", [...ids]);
  }
  type AnnualRow = {
    id: string;
    applicant_id: string;
    date_from: string | null;
    date_to: string | null;
    start_at: string;
    end_at: string;
    total_hours: number;
  };
  type NotedRow = { user_id: string; work_date: string; days: number };
  const [employees, pay, leaves, noted] = await Promise.all([
    employeesQ.order("full_name"),
    payQ.returns<PayProfile[]>(),
    fetchAllRows<AnnualRow>((lo, hi) => {
      let q = db
        .from("leave_requests")
        .select("id, applicant_id, date_from, date_to, start_at, end_at, total_hours")
        .eq("leave_type", "annual")
        .in("status", onlyApproved ? ["approved"] : ["approved", "pending"])
        .gte("end_at", `${addDays(on, -800)}T00:00:00+08:00`);
      if (ids) q = q.in("applicant_id", [...ids]);
      return q.order("id").range(lo, hi).returns<AnnualRow[]>();
    }),
    fetchAllRows<NotedRow>((lo, hi) => {
      let q = db.from("attendance_days").select("user_id, work_date, days").ilike("note", "%特休%").gte("work_date", addDays(on, -400));
      if (ids) q = q.in("user_id", [...ids]);
      return q.order("work_date").order("user_id").range(lo, hi).returns<NotedRow[]>();
    }),
  ]);
  const error = employees.error ?? pay.error ?? leaves.error ?? noted.error;
  if (error) throw new Error("讀取特休資料失敗：" + error.message);
  const ctx: DayContext = { payType: "monthly", holidays, dayOffs: new Set() };
  const keep = (date: string) => !onlyApproved || date <= on;
  return (employees.data ?? []).map((e) => {
    const id = e.id as string;
    return {
      id,
      name: e.full_name as string,
      role: e.role as UserRole,
      company: (e.company as string | null) ?? null,
      phone: (e.phone as string | null) ?? null,
      active: e.is_active !== false,
      payProfiles: (pay.data ?? []).filter((p) => p.user_id === id),
      annual: {
        hiredOn: (e.hired_on as string | null) ?? null,
        leaves: leaves.data
          .filter((l) => l.applicant_id === id && l.id !== except)
          .flatMap((l) => spreadLeave({ type: "annual", ...period(l), days: (Number(l.total_hours) || 0) / 8 }, ctx))
          .filter((d) => keep(d.date)),
        noted: noted.data
          .filter((n) => n.user_id === id && keep(n.work_date))
          .map((n) => ({ date: n.work_date, days: 1 - (Number(n.days) || 0) })),
        before:
          e.annual_used !== null && e.annual_used_from
            ? { days: Number(e.annual_used), from: e.annual_used_from as string }
            : null,
      },
    };
  });
}

const payTypeOf = (p: Person, today: string): PayType =>
  // 還沒設定薪制的人:現場先當日薪、辦公室當月薪(跟加班單同一條)
  payProfileOn(p.payProfiles, today)?.employment_type ?? (rosterGroupOf(p.role) === "office" ? "monthly" : "daily");

/** 這個人到 on 那天的特休;沒有到職日 → null。strict = 離職結清:只算核准的、on 以前的 */
export async function loadAnnual(
  employeeId: string,
  on: string,
  { strict = false }: { strict?: boolean } = {},
): Promise<AnnualBalance | null> {
  const db = createServiceClient();
  const holidays = await loadHolidayMap(db, addDays(on, -800), addDays(on, 400));
  const [p] = await loadPeople(db, on, holidays, { ids: [employeeId], onlyApproved: strict });
  return p ? annualBalance({ ...p.annual, on }) : null;
}

export type AnnualPerson = { id: string; name: string; balance: AnnualBalance | null };

/** 在職月薪人員今天的特休;沒有到職日的 balance 是 null。日薪人員的特休還沒導入 */
export async function loadAnnualPeople(today = todayLocalDate()): Promise<AnnualPerson[]> {
  const db = createServiceClient();
  const holidays = await loadHolidayMap(db, addDays(today, -800), addDays(today, 400));
  return (await loadPeople(db, today, holidays))
    .filter((p) => p.active && p.role !== "owner" && payTypeOf(p, today) === "monthly")
    .map((p) => ({ id: p.id, name: p.name, balance: annualBalance({ ...p.annual, on: today }) }));
}

/* ---------------- 送單、簽核要用的全部資料 ---------------- */

export type LeaveContext = {
  person: { id: string; name: string; role: UserRole; company: string | null; phone: string | null; payProfiles: PayProfile[] };
  rules: LeaveRules;
  settings: PayrollSettings;
};

/** null = 不在員工名冊(或已離職)。except = 正在看的那一張;payType = 那張假單當時的薪制 */
export async function loadLeaveContext(
  userId: string,
  { except, payType: given }: { except?: string; payType?: PayType | null } = {},
): Promise<LeaveContext | null> {
  const db = createServiceClient();
  const today = todayLocalDate();
  const settings = await loadPayrollSettings(db);
  const holidays = await loadHolidayMap(db, addDays(today, -800), addDays(today, 1100));
  let pastQ = db
    .from("leave_requests")
    .select("leave_type, date_from, date_to, start_at, end_at, total_hours")
    .eq("applicant_id", userId)
    .in("status", ["pending", "approved"])
    .gte("end_at", `${addDays(today, -800)}T00:00:00+08:00`);
  if (except) pastQ = pastQ.neq("id", except);
  const [[person], offs, past, planned] = await Promise.all([
    loadPeople(db, today, holidays, { ids: [userId], except }),
    db.from("day_off_requests").select("off_date").eq("user_id", userId).gte("off_date", addDays(today, -400)).limit(1000),
    pastQ.limit(1000),
    loadPlannedDays(db, userId, addDays(today, -400)),
  ]);
  const error = offs.error ?? past.error ?? planned.error;
  if (error) throw new Error("讀取請假資料失敗：" + error.message);
  if (!person || !person.active) return null;
  const payType = given ?? payTypeOf(person, today);
  const comp = payType === "monthly" ? (await loadCompPeople([userId], settings, today, { except })).people[0] : null;
  return {
    person,
    settings,
    rules: {
      payType,
      today,
      work: leaveDayOf(person.role),
      holidays,
      // 標過排休的,加上班表雙方確認過、本來就沒有排班的
      dayOffs: new Set([
        ...(offs.data ?? []).map((o) => o.off_date as string),
        ...[...planned.days].filter(([, on]) => !on).map(([d]) => d),
      ]),
      limits: settings.leave_limits,
      past: (past.data ?? []).map(
        (l): PastLeave => ({
          type: l.leave_type as LeaveType,
          from: (l.date_from as string | null) ?? day(l.start_at as string),
          days: (Number(l.total_hours) || 0) / 8,
          startAt: l.start_at as string,
          endAt: l.end_at as string,
        }),
      ),
      annual: person.annual,
      comp: comp?.ledger ?? null,
    },
  };
}

/** 可以選的職務代理人:在職的同事(不含本人與核定人),帶電話好自動填 */
export async function loadAgents(userId: string): Promise<{ id: string; name: string; phone: string | null }[]> {
  const { data, error } = await createServiceClient()
    .from("employees")
    .select("id, full_name, phone")
    .eq("is_active", true)
    .neq("id", userId)
    .neq("role", "owner")
    .order("full_name");
  if (error) throw new Error("讀取代理人名單失敗：" + error.message);
  return (data ?? []).map((e) => ({ id: e.id as string, name: e.full_name as string, phone: (e.phone as string | null) ?? null }));
}

/** 上次請假填的聯絡電話 */
export async function loadLastPhone(userId: string): Promise<string | null> {
  const { data } = await createServiceClient()
    .from("leave_requests")
    .select("phone")
    .eq("applicant_id", userId)
    .not("phone", "is", null)
    .order("submitted_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data?.phone as string | null) ?? null;
}

/** 同一天已核准的其他半天假(兩張半天湊滿一天才寫進出勤) */
export async function loadSameDay(form: LeaveForm): Promise<{ type: LeaveType; days: number }[]> {
  const { data, error } = await createServiceClient()
    .from("leave_requests")
    .select("leave_type, total_hours")
    .eq("applicant_id", form.applicant_id)
    .eq("status", "approved")
    .eq("date_from", form.from)
    .eq("date_to", form.from)
    .neq("id", form.id);
  if (error) throw new Error("讀取同一天的假單失敗：" + error.message);
  return (data ?? []).map((l) => ({ type: l.leave_type as LeaveType, days: (Number(l.total_hours) || 0) / 8 }));
}

/* ---------------- 核准之後 ---------------- */

export type LeaveCut = { month: string; amount: number; note: string | null };

/** 記過的扣項。⚠ 是金額,只能給會計與可處理薪資的人 */
export async function loadCuts(leaveId: string): Promise<LeaveCut[]> {
  const { data, error } = await createServiceClient()
    .from("leave_cuts")
    .select("pay_month, pay_month_items(amount, note)")
    .eq("leave_id", leaveId)
    .order("pay_month")
    .returns<{ pay_month: string; pay_month_items: { amount: number; note: string | null } | null }[]>();
  if (error) throw new Error("讀取扣項失敗：" + error.message);
  return (data ?? []).map((c) => ({
    month: c.pay_month,
    amount: Number(c.pay_month_items?.amount) || 0,
    note: c.pay_month_items?.note ?? null,
  }));
}

export async function loadClosedMonths(months: readonly string[]): Promise<Set<string>> {
  if (months.length === 0) return new Set();
  const { data, error } = await createServiceClient()
    .from("pay_runs")
    .select("pay_month")
    .eq("status", "closed")
    .in("pay_month", [...months]);
  if (error) throw new Error("讀取月結狀態失敗：" + error.message);
  return new Set((data ?? []).map((r) => r.pay_month as string));
}

/** 已核准的留職停薪(碰到這段日期的),人 → 期間。算底薪、打卡、漏登提醒用 */
export async function loadStops(from: string, to: string, userId?: string): Promise<Map<string, StopPeriod[]>> {
  let q = createServiceClient()
    .from("leave_requests")
    .select("applicant_id, date_from, date_to")
    .eq("leave_type", "unpaid")
    .eq("status", "approved")
    .lte("date_from", to)
    .gte("date_to", from);
  if (userId) q = q.eq("applicant_id", userId);
  const { data, error } = await q.limit(1000);
  const out = new Map<string, StopPeriod[]>();
  if (error) {
    // 22P02 = 2.64 還沒跑,沒有留職停薪這種假
    if (isMissingLeaves(error) || error.code === "22P02") return out;
    throw new Error("讀取留職停薪失敗：" + error.message);
  }
  for (const l of data ?? []) {
    const id = l.applicant_id as string;
    out.set(id, [...(out.get(id) ?? []), { from: l.date_from as string, to: l.date_to as string }]);
  }
  return out;
}
