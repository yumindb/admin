import { fetchAllRows } from "@/lib/db/fetch-all";
import { todayLocalDate } from "@/lib/daily-log";
import { loadStops } from "@/lib/leaves/data";
import { hasPayrollAccess } from "@/lib/payroll/access";
import { rosterGroupOf } from "@/lib/payroll/attendance-days";
import { shiftMonth } from "@/lib/payroll/pay-items";
import type { PayProfile } from "@/lib/payroll/pay-profiles";
import { loadPayrollSettings, type PayrollSettings, type RequestRules } from "@/lib/payroll/settings";
import { createServiceClient } from "@/lib/supabase/server";
import type { UserRole } from "@/lib/types";
import { advanceLimit, earnedThisMonth, type PlanRow } from "./advance";
import {
  parseRank,
  type AllowanceFriend,
  type AllowanceKey,
  type AllowancePerson,
  type Claim,
  type Rank,
} from "./allowance";
import { HR_BUCKET } from "./proof";
import type { RequestKind, RequestStatus, RequestStep } from "./types";

/**
 * 預支、津貼的讀取(migration-2.62),全部 service role — 登入者的連線讀不到這兩張表。
 * **呼叫前頁面 / action 要先驗過這個人能看什麼**(自己的、輪到自己簽的、canHandleRequests)。
 */

type Admin = ReturnType<typeof createServiceClient>;

export function isMissingRequests(e: { message: string; code?: string } | null | undefined): boolean {
  return e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "PGRST202" || e?.code === "42703";
}

/** 改過的一期,或本人還清的一筆 */
export type MoveLog = { month?: string; from: number; to: number; reason: string; on: string; by: string };

export type HrRequest = {
  id: string;
  form_no: string;
  kind: RequestKind;
  applicant_id: string;
  applicant: string;
  applicantActive: boolean;
  amount: number;
  status: RequestStatus;
  step: RequestStep | null;
  reason: string | null;
  per: number | null;
  over_limit: boolean;
  /** 簽名當時看到的扣回方式 */
  plan: PlanRow[] | null;
  signature_path: string | null;
  paid_on: string | null;
  due: number;
  moves: MoveLog[];
  allowance: AllowanceKey | null;
  event_on: string | null;
  receipt: number | null;
  proof_path: string | null;
  friend_id: string | null;
  friend: string | null;
  friend_stage: number | null;
  note: string | null;
  pay_month: string | null;
  submitted_at: string;
  resolved_at: string | null;
};

export type HrApproval = {
  step: RequestStep;
  approver_id: string | null;
  approver: string | null;
  decision: "approved" | "rejected" | "undone";
  comment: string | null;
  created_at: string;
};

/** 排進薪水的一期。locked = 那個月結算鎖定了 = 已經扣了 */
export type Deduction = { month: string; amount: number; locked: boolean };

const COLUMNS =
  "id, form_no, kind, applicant_id, amount, status, step, reason, per, over_limit, plan, signature_path, paid_on, due, moves, allowance, event_on, receipt, proof_path, friend_id, friend_stage, note, pay_month, submitted_at, resolved_at, applicant:employees!hr_requests_applicant_id_fkey(full_name, is_active), friend:employees!hr_requests_friend_id_fkey(full_name)";

type Row = Omit<HrRequest, "applicant" | "applicantActive" | "friend"> & {
  applicant: { full_name: string; is_active: boolean } | null;
  friend: { full_name: string } | null;
};

function toRequest({ applicant, friend, ...r }: Row): HrRequest {
  return {
    ...r,
    applicant: applicant?.full_name ?? "—",
    applicantActive: applicant?.is_active !== false,
    friend: friend?.full_name ?? null,
  };
}

/** 現在等這個人處理的(輪到他簽、或等他匯款)。每一頁的紅色數字也用它,讀不到就當沒有 */
export async function loadWaitingRequestIds(userId: string): Promise<string[]> {
  const { data, error } = await createServiceClient().rpc("hr_requests_waiting", { p_uid: userId });
  if (error) {
    if (!isMissingRequests(error)) console.error("[requests] 讀待處理失敗:", error.message);
    return [];
  }
  return (data ?? []) as string[];
}

/** 一批單,舊的在前 */
export async function loadRequests(ids: readonly string[]): Promise<HrRequest[]> {
  if (ids.length === 0) return [];
  const { data, error } = await createServiceClient()
    .from("hr_requests")
    .select(COLUMNS)
    .in("id", [...ids])
    .order("submitted_at")
    .returns<Row[]>();
  if (error) throw new Error("讀取申請單失敗：" + error.message);
  return (data ?? []).map(toRequest);
}

/** 本人送過的,新的在前 */
export async function loadMyRequests(userId: string, limit = 50): Promise<{ list: HrRequest[]; missing: boolean }> {
  const { data, error } = await createServiceClient()
    .from("hr_requests")
    .select(COLUMNS)
    .eq("applicant_id", userId)
    .order("submitted_at", { ascending: false })
    .limit(limit)
    .returns<Row[]>();
  if (error) {
    if (isMissingRequests(error)) return { list: [], missing: true };
    throw new Error("讀取申請單失敗：" + error.message);
  }
  return { list: (data ?? []).map(toRequest), missing: false };
}

/** 全部人的:還在簽核、等匯款、扣回中的一定都在;結束的只列最近 */
export async function loadAllRequests(endedLimit = 60): Promise<HrRequest[]> {
  const db = createServiceClient();
  const [open, ended] = await Promise.all([
    db
      .from("hr_requests")
      .select(COLUMNS)
      .or("status.in.(pending,paid),and(status.eq.approved,kind.eq.advance)")
      .order("submitted_at", { ascending: false })
      .limit(1000)
      .returns<Row[]>(),
    db
      .from("hr_requests")
      .select(COLUMNS)
      .or("status.in.(rejected,cancelled),and(status.eq.approved,kind.eq.allowance)")
      .order("submitted_at", { ascending: false })
      .limit(endedLimit)
      .returns<Row[]>(),
  ]);
  const error = open.error ?? ended.error;
  if (error) {
    if (isMissingRequests(error)) return [];
    throw new Error("讀取申請單失敗：" + error.message);
  }
  return [...(open.data ?? []), ...(ended.data ?? [])].map(toRequest);
}

async function closedMonths(db: Admin, months: readonly string[]): Promise<Set<string>> {
  if (months.length === 0) return new Set();
  const { data, error } = await db
    .from("pay_runs")
    .select("pay_month")
    .eq("status", "closed")
    .gte("pay_month", months.reduce((a, b) => (a < b ? a : b)))
    .lte("pay_month", months.reduce((a, b) => (a > b ? a : b)));
  if (error) throw new Error("讀取月結狀態失敗：" + error.message);
  return new Set((data ?? []).map((r) => r.pay_month as string));
}

/** 預支排進薪水的每一期,舊的在前 */
export async function loadDeductions(requestIds: readonly string[]): Promise<Map<string, Deduction[]>> {
  const out = new Map<string, Deduction[]>();
  if (requestIds.length === 0) return out;
  const db = createServiceClient();
  const { data, error } = await fetchAllRows<{ request_id: string; pay_month: string; amount: number }>((lo, hi) =>
    db
      .from("pay_month_items")
      .select("id, request_id, pay_month, amount")
      .in("request_id", [...requestIds])
      .order("pay_month")
      .order("id")
      .range(lo, hi),
  );
  if (error) throw new Error("讀取扣款失敗：" + error.message);
  const closed = await closedMonths(db, data.map((d) => d.pay_month));
  for (const d of data) {
    const list = out.get(d.request_id) ?? [];
    list.push({ month: d.pay_month, amount: Number(d.amount) || 0, locked: closed.has(d.pay_month) });
    out.set(d.request_id, list);
  }
  return out;
}

/** 還沒扣的(不含要本人另外還的) */
export function leftToDeduct(rows: readonly Deduction[]): number {
  return rows.reduce((t, r) => t + (r.locked ? 0 : r.amount), 0);
}

export type RequestDetail = {
  request: HrRequest;
  approvals: HrApproval[];
  /** 現在可以處理的人 */
  signers: { id: string; name: string }[];
  deductions: Deduction[];
};

export async function loadRequestDetail(id: string): Promise<RequestDetail | null> {
  const db = createServiceClient();
  const [request] = await loadRequests([id]);
  if (!request) return null;
  const waitingStep = request.status === "approved" && request.kind === "advance" ? "accountant" : request.step;
  const [approvalsRes, signersRes, deductions] = await Promise.all([
    db
      .from("hr_request_approvals")
      .select("step, approver_id, decision, comment, created_at, profiles(full_name)")
      .eq("request_id", id)
      .order("created_at")
      .returns<(Omit<HrApproval, "approver"> & { profiles: { full_name: string } | null })[]>(),
    waitingStep ? db.rpc("hr_signers", { p_applicant: request.applicant_id, p_step: waitingStep }) : null,
    loadDeductions([id]),
  ]);
  if (approvalsRes.error) throw new Error("讀取簽核紀錄失敗：" + approvalsRes.error.message);
  let ids = (signersRes?.data ?? []) as string[];
  // 那一關的人都不在了 → 核定人(跟 hr_requests_waiting 同一條)
  if (waitingStep && ids.length === 0) {
    ids = ((await db.rpc("hr_signers", { p_applicant: request.applicant_id, p_step: "owner" })).data ?? []) as string[];
  }
  const { data: people } = ids.length
    ? await db.from("profiles").select("id, full_name").in("id", ids)
    : { data: [] };
  return {
    request,
    approvals: (approvalsRes.data ?? []).map(({ profiles, ...a }) => ({ ...a, approver: profiles?.full_name ?? null })),
    signers: (people ?? []).map((p) => ({ id: p.id as string, name: p.full_name as string })),
    deductions: deductions.get(id) ?? [],
  };
}

/**
 * 看得到全部、可以按已匯款 / 改扣款 / 取消核准的人:登記的會計,或有「薪資金額」的人。
 * 工地主任的帳號一律不行(業主定的規則),就算另外開了薪資金額也一樣。
 */
export async function canHandleRequests(actor: { id: string; role: UserRole }): Promise<boolean> {
  if (actor.role === "site_supervisor") return false;
  if (await hasPayrollAccess(actor)) return true;
  const { data } = await createServiceClient().from("employees").select("duties, is_active").eq("id", actor.id).maybeSingle();
  return data?.is_active === true && ((data.duties as string[] | null) ?? []).includes("accountant");
}

/** 證明檔、簽名的暫時連結(5 分鐘)。**誰能看由頁面決定** */
export async function hrFileUrl(path: string | null): Promise<string | null> {
  if (!path) return null;
  const { data, error } = await createServiceClient().storage.from(HR_BUCKET).createSignedUrl(path, 300);
  if (error) console.error("[requests] 讀檔案失敗:", error.message);
  return data?.signedUrl ?? null;
}

export async function firstOpenMonth(from: string): Promise<string> {
  const { data, error } = await createServiceClient().rpc("first_open_pay_month", { p_from: from });
  if (error) throw new Error("讀取月結狀態失敗：" + error.message);
  return data as string;
}

/* ------------------------------------------------------------------ */
/* 預支                                                                 */
/* ------------------------------------------------------------------ */

const PAY_COLUMNS = "id, user_id, employment_type, amount, effective_from, note, created_by, created_at";

export type AdvanceStatus = {
  settings: PayrollSettings;
  active: boolean;
  daily: boolean;
  /** 這個月已出工 / 在職幾天、薪水多少 */
  days: number;
  earned: number;
  limit: number;
  /** 之前還沒扣回的(不含 except 那張) */
  owed: number;
  /** 已經有一張在簽核或等匯款 */
  busy: boolean;
  /** 從哪個月的薪水開始扣 */
  startMonth: string;
};

/** ⚠ 裡面的金額、上限只能給簽核的人看。null = 不在員工名冊 */
export async function loadAdvanceStatus(employeeId: string, except?: string): Promise<AdvanceStatus | null> {
  const db = createServiceClient();
  const today = todayLocalDate();
  const [settings, emp, pay, attendance, others, startMonth, stops] = await Promise.all([
    loadPayrollSettings(db),
    db.from("employees").select("id, is_active, hired_on").eq("id", employeeId).maybeSingle(),
    db.from("employee_pay_profiles").select(PAY_COLUMNS).eq("user_id", employeeId).returns<PayProfile[]>(),
    db
      .from("attendance_days")
      .select("work_date, days")
      .eq("user_id", employeeId)
      .gte("work_date", `${today.slice(0, 7)}-01`)
      .lte("work_date", today),
    db
      .from("hr_requests")
      .select("id, amount, status, due")
      .eq("applicant_id", employeeId)
      .eq("kind", "advance")
      .in("status", ["pending", "approved", "paid"]),
    firstOpenMonth(today.slice(0, 7)),
    loadStops(`${today.slice(0, 7)}-01`, today, employeeId),
  ]);
  const error = emp.error ?? pay.error ?? attendance.error ?? others.error;
  if (error) throw new Error("讀取預支資料失敗：" + error.message);
  if (!emp.data) return null;

  const rest = (others.data ?? []).filter((r) => r.id !== except);
  const deductions = await loadDeductions(rest.filter((r) => r.status === "paid").map((r) => r.id as string));
  const owed = rest.reduce(
    (t, r) =>
      t + (Number(r.due) || 0) + (r.status === "paid" ? leftToDeduct(deductions.get(r.id as string) ?? []) : Number(r.amount)),
    0,
  );
  const earned = earnedThisMonth({
    today,
    hiredOn: emp.data.hired_on as string | null,
    payProfiles: pay.data ?? [],
    attendance: (attendance.data ?? []).map((a) => ({ work_date: a.work_date as string, days: Number(a.days) || 0 })),
    monthlyDivisor: settings.work_rules.monthly_divisor_days,
    stops: stops.get(employeeId),
  });
  return {
    settings,
    active: emp.data.is_active !== false,
    daily: earned.daily,
    days: earned.days,
    earned: earned.pay,
    limit: advanceLimit(earned.pay, settings.requests.advance_pct),
    owed,
    busy: rest.some((r) => r.status === "pending" || r.status === "approved"),
    startMonth,
  };
}

/* ------------------------------------------------------------------ */
/* 津貼                                                                 */
/* ------------------------------------------------------------------ */

export type PersonOption = { id: string; name: string };

export type AllowanceContext = {
  rules: RequestRules;
  person: AllowancePerson & { name: string; rank: Rank };
  /** 全部還有效的申請:自己的,加上介紹獎金(要看別人是不是介紹過同一個人) */
  claims: (Claim & { id: string })[];
  friends: (AllowanceFriend & { name: string })[];
};

/** 近 12 個月(到上個月底)的出勤天數 */
async function yearAttendance(db: Admin, employeeId: string, date: string): Promise<number> {
  const thisMonth = date.slice(0, 7);
  const { data, error } = await db
    .from("attendance_days")
    .select("days")
    .eq("user_id", employeeId)
    .gte("work_date", `${shiftMonth(thisMonth, -12)}-01`)
    .lt("work_date", `${thisMonth}-01`)
    .limit(400);
  if (error) throw new Error("讀取出勤失敗：" + error.message);
  return (data ?? []).reduce((t, r) => t + (Number(r.days) || 0), 0);
}

/** date = 申請日。null = 不在員工名冊 */
export async function loadAllowanceContext(employeeId: string, date: string): Promise<AllowanceContext | null> {
  const db = createServiceClient();
  const [settings, emp, claims, friends, worked] = await Promise.all([
    loadPayrollSettings(db),
    db.from("employees").select("id, full_name, role, rank, year_days, hired_on, is_active").eq("id", employeeId).maybeSingle(),
    db
      .from("hr_requests")
      .select("id, applicant_id, allowance, event_on, friend_id, friend_stage")
      .eq("kind", "allowance")
      .in("status", ["pending", "approved"])
      .or(`applicant_id.eq.${employeeId},allowance.eq.refer`)
      .limit(1000),
    db.from("employees").select("id, full_name, hired_on, is_active").order("full_name"),
    yearAttendance(db, employeeId, date),
  ]);
  const error = emp.error ?? claims.error ?? friends.error;
  if (error) throw new Error("讀取津貼資料失敗：" + error.message);
  const e = emp.data;
  if (!e) return null;
  return {
    rules: settings.requests,
    person: {
      id: e.id as string,
      name: e.full_name as string,
      office: rosterGroupOf(e.role as string) === "office",
      rank: parseRank(e.rank),
      hiredOn: e.hired_on as string | null,
      active: e.is_active !== false,
      yearDays: e.year_days === null ? worked : Number(e.year_days),
    },
    claims: (claims.data ?? []).map((c) => ({
      id: c.id as string,
      applicantId: c.applicant_id as string,
      key: c.allowance as AllowanceKey,
      eventOn: c.event_on as string,
      friendId: c.friend_id as string | null,
      stage: c.friend_stage as number | null,
    })),
    friends: (friends.data ?? []).map((f) => ({
      id: f.id as string,
      name: f.full_name as string,
      hiredOn: f.hired_on as string | null,
      active: f.is_active !== false,
    })),
  };
}
