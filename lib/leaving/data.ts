import { todayLocalDate } from "@/lib/daily-log";
import { loadNoShows } from "@/lib/day-check/no-show";
import { awolAlerts, AWOL_ALERT, NOTE_AWOL } from "@/lib/payroll/attendance-days";
import { isoWeekday } from "@/lib/payroll/holidays";
import { shiftMonth } from "@/lib/payroll/pay-items";
import { addDays } from "@/lib/payroll/schedule";
import type { RequestStep } from "@/lib/requests/types";
import { createServiceClient } from "@/lib/supabase/server";
import { FIRE_WITHIN_DAYS, type Leaving } from "./types";

/**
 * 離職的讀取(migration-2.63),全部 service role — 登入者的連線讀不到這兩張表。
 * **呼叫前頁面 / action 要先驗過這個人能看什麼**(自己的、輪到自己簽收的、canHandleRequests)。
 */

export function isMissingLeavings(e: { message: string; code?: string } | null | undefined): boolean {
  return e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "PGRST202" || e?.code === "42703";
}

const COLUMNS =
  "id, form_no, kind, employee_id, status, step, applied_on, plan_on, last_on, job, reason, note, signature_path, need_days, entered_by, hand, tasks, debt_ok_on, debt_item_id, fire, settled, train_waived, created_at, employee:employees(full_name)";
type Row = Omit<Leaving, "name"> & { employee: { full_name: string } | null };
const toLeaving = ({ employee, ...r }: Row): Leaving => ({ ...r, name: employee?.full_name ?? "—" });

/** 等這個人簽收的。導覽列的紅色數字也用它,讀不到就當沒有 */
export async function loadWaitingLeavingIds(userId: string): Promise<string[]> {
  const { data, error } = await createServiceClient().rpc("leavings_waiting", { p_uid: userId });
  if (error) {
    if (!isMissingLeavings(error)) console.error("[leaving] 讀待簽收失敗:", error.message);
    return [];
  }
  return (data ?? []) as string[];
}

/** 本人最近的一張。null = 沒有;missing = 資料庫還沒更新 */
export async function loadMyLeaving(employeeId: string): Promise<{ leaving: Leaving | null; listed: boolean; missing: boolean }> {
  const db = createServiceClient();
  const [res, emp] = await Promise.all([
    db
      .from("leavings")
      .select(COLUMNS)
      .eq("employee_id", employeeId)
      .order("created_at", { ascending: false })
      .limit(1)
      .returns<Row[]>(),
    db.from("employees").select("is_active").eq("id", employeeId).maybeSingle(),
  ]);
  if (isMissingLeavings(res.error)) return { leaving: null, listed: false, missing: true };
  const error = res.error ?? emp.error;
  if (error) throw new Error("讀取離職申請失敗：" + error.message);
  return { leaving: res.data?.[0] ? toLeaving(res.data[0]) : null, listed: emp.data?.is_active === true, missing: false };
}

export async function loadLeavingsByIds(ids: readonly string[]): Promise<Leaving[]> {
  if (ids.length === 0) return [];
  const { data, error } = await createServiceClient()
    .from("leavings")
    .select(COLUMNS)
    .in("id", [...ids])
    .order("last_on")
    .returns<Row[]>();
  if (error) throw new Error("讀取離職單失敗：" + error.message);
  return (data ?? []).map(toLeaving);
}

/** 全部人的:交接中的一定都在,結束的只列最近 */
export async function loadAllLeavings(endedLimit = 60): Promise<{ list: Leaving[]; missing: boolean }> {
  const db = createServiceClient();
  const [open, ended] = await Promise.all([
    db.from("leavings").select(COLUMNS).eq("status", "open").order("last_on").limit(500).returns<Row[]>(),
    db
      .from("leavings")
      .select(COLUMNS)
      .neq("status", "open")
      .order("last_on", { ascending: false })
      .limit(endedLimit)
      .returns<Row[]>(),
  ]);
  const error = open.error ?? ended.error;
  if (isMissingLeavings(error)) return { list: [], missing: true };
  if (error) throw new Error("讀取離職單失敗：" + error.message);
  return { list: [...(open.data ?? []), ...(ended.data ?? [])].map(toLeaving), missing: false };
}

export type LeavingSign = { step: RequestStep; signer_id: string | null; signer: string | null; created_at: string };

export type LeavingDetail = {
  leaving: Leaving;
  signs: LeavingSign[];
  /** 現在可以簽收的人 */
  signers: { id: string; name: string }[];
  enteredBy: string | null;
  person: {
    name: string;
    company: string | null;
    role: string;
    phone: string | null;
    hiredOn: string | null;
    active: boolean;
    /** 有沒有登入帳號 */
    account: boolean;
  };
  /** 未清物那筆扣項;被人從加減項刪掉 → null */
  debtItem: { month: string; amount: number } | null;
};

export async function loadLeavingDetail(id: string): Promise<LeavingDetail | null> {
  const db = createServiceClient();
  const [leaving] = await loadLeavingsByIds([id]);
  if (!leaving) return null;
  const [emp, account, signs, signersRes, debt] = await Promise.all([
    db.from("employees").select("full_name, company, role, phone, hired_on, is_active").eq("id", leaving.employee_id).single(),
    db.from("profiles").select("id").eq("id", leaving.employee_id).maybeSingle(),
    db
      .from("leaving_signs")
      .select("step, signer_id, created_at, profiles(full_name)")
      .eq("leaving_id", id)
      .order("created_at")
      .returns<(Omit<LeavingSign, "signer"> & { profiles: { full_name: string } | null })[]>(),
    leaving.step ? db.rpc("hr_signers", { p_applicant: leaving.employee_id, p_step: leaving.step }) : null,
    leaving.debt_item_id
      ? db.from("pay_month_items").select("pay_month, amount").eq("id", leaving.debt_item_id).maybeSingle()
      : null,
  ]);
  const error = emp.error ?? signs.error;
  if (error) throw new Error("讀取離職單失敗：" + error.message);
  let ids = (signersRes?.data ?? []) as string[];
  // 那一關的人都不在了 → 核定人(跟 leavings_waiting 同一條)
  if (leaving.step && ids.length === 0) {
    ids = ((await db.rpc("hr_signers", { p_applicant: leaving.employee_id, p_step: "owner" })).data ?? []) as string[];
  }
  const names = [...ids, ...(leaving.entered_by ? [leaving.entered_by] : [])];
  const { data: people } = names.length ? await db.from("profiles").select("id, full_name").in("id", names) : { data: [] };
  const nameOf = new Map((people ?? []).map((p) => [p.id as string, p.full_name as string]));
  const e = emp.data!;
  return {
    leaving,
    signs: (signs.data ?? []).map(({ profiles, ...s }) => ({ ...s, signer: profiles?.full_name ?? null })),
    signers: ids.flatMap((i) => (nameOf.has(i) ? [{ id: i, name: nameOf.get(i)! }] : [])),
    enteredBy: leaving.entered_by ? (nameOf.get(leaving.entered_by) ?? null) : null,
    person: {
      name: e.full_name as string,
      company: e.company as string | null,
      role: e.role as string,
      phone: e.phone as string | null,
      hiredOn: e.hired_on as string | null,
      active: e.is_active !== false,
      account: Boolean(account.data),
    },
    debtItem: debt?.data ? { month: debt.data.pay_month as string, amount: Number(debt.data.amount) } : null,
  };
}

export type PersonOption = { id: string; name: string };

/** 在職的人(移交的接收人、主管;代登離職單時選誰) */
export async function loadActivePeople(): Promise<PersonOption[]> {
  const { data, error } = await createServiceClient()
    .from("employees")
    .select("id, full_name")
    .eq("is_active", true)
    .order("full_name");
  if (error) throw new Error("讀取員工失敗：" + error.message);
  return (data ?? []).map((e) => ({ id: e.id as string, name: e.full_name as string }));
}

/* ------------------------------------------------------------------ */
/* 曠職                                                                 */
/* ------------------------------------------------------------------ */

export type AwolPerson = {
  id: string;
  name: string;
  company: string | null;
  phone: string | null;
  /** null = 沒有帳號;false = 帳號停用中 */
  accountActive: boolean | null;
  /** 出勤登記寫「曠職」的日子(近 30 天) */
  dates: string[];
  /** 到了可以列為離職的天數:哪一種、哪幾天、最晚哪天前要處理 */
  hit: { reason: "streak" | "month"; dates: string[]; before: string } | null;
  /** 最後一次曠職之後、到今天還沒登記出勤的上班日 */
  blank: string[];
};

export type NoShowPerson = { id: string; name: string; phone: string | null; dates: string[] };

/** 近 30 天該來沒來、沒請假,會計還沒登記成曠職的人(在職、沒有在辦離職) */
export async function loadNoShowPeople(only?: string, today = todayLocalDate()): Promise<NoShowPerson[]> {
  const days = await loadNoShows({ from: addDays(today, -FIRE_WITHIN_DAYS), to: today, today, monthly: true, employeeId: only });
  if (days.size === 0) return [];
  const db = createServiceClient();
  const ids = [...days.keys()];
  const [emps, open] = await Promise.all([
    db.from("employees").select("id, full_name, phone").in("id", ids).order("full_name"),
    db.from("leavings").select("employee_id").eq("status", "open").in("employee_id", ids),
  ]);
  if (emps.error) throw new Error("讀取員工失敗：" + emps.error.message);
  const busy = new Set((open.data ?? []).map((l) => l.employee_id as string));
  return (emps.data ?? [])
    .filter((e) => !busy.has(e.id as string))
    .map((e) => ({ id: e.id as string, name: e.full_name as string, phone: (e.phone as string | null) ?? null, dates: days.get(e.id as string)! }));
}

/** 近 30 天有曠職、還在職、沒有在辦離職的人 */
export async function loadAwolPeople(only?: string, today = todayLocalDate()): Promise<AwolPerson[]> {
  const db = createServiceClient();
  let noted = db
    .from("attendance_days")
    .select("user_id")
    .eq("days", 0)
    .ilike("note", `%${NOTE_AWOL}%`)
    .gte("work_date", addDays(today, -FIRE_WITHIN_DAYS))
    .lte("work_date", today)
    .limit(1000);
  if (only) noted = noted.eq("user_id", only);
  const found = await noted;
  if (found.error) throw new Error("讀取出勤失敗：" + found.error.message);
  const ids = [...new Set((found.data ?? []).map((r) => r.user_id as string))];
  if (ids.length === 0) return [];

  const from = addDays(today, -45); // 連續幾天要往前多看一點
  const [emps, accounts, rows, open, holidays, asked] = await Promise.all([
    db.from("employees").select("id, full_name, company, phone").in("id", ids).eq("is_active", true).order("full_name"),
    db.from("profiles").select("id, is_active").in("id", ids),
    db
      .from("attendance_days")
      .select("user_id, work_date, days, note")
      .in("user_id", ids)
      .gte("work_date", from)
      .lte("work_date", today)
      .order("work_date")
      .limit(1000),
    db.from("leavings").select("employee_id").eq("status", "open").in("employee_id", ids),
    db.from("holidays").select("holiday_date").eq("is_workday", false).gte("holiday_date", from).lte("holiday_date", today),
    // 補打卡還在等主管的那幾天不算沒來(2.68 沒套的環境讀不到 → 當沒有)
    db.from("punch_requests").select("user_id, work_date").eq("status", "pending").in("user_id", ids).gte("work_date", from),
  ]);
  const error = emps.error ?? accounts.error ?? rows.error ?? holidays.error;
  if (error) throw new Error("讀取曠職資料失敗：" + error.message);
  const busy = new Set((open.data ?? []).map((l) => l.employee_id as string));
  const activeOf = new Map((accounts.data ?? []).map((a) => [a.id as string, a.is_active === true]));
  const off = new Set((holidays.data ?? []).map((h) => h.holiday_date as string));
  const waiting = new Set((asked.data ?? []).map((r) => `${r.user_id as string}|${r.work_date as string}`));
  const all = (rows.data ?? []).map((r) => ({
    user_id: r.user_id as string,
    work_date: r.work_date as string,
    days: Number(r.days) || 0,
    note: r.note as string | null,
  }));

  return (emps.data ?? [])
    .filter((e) => !busy.has(e.id as string))
    .map((e) => {
      const id = e.id as string;
      const mine = all.filter((r) => r.user_id === id);
      const dates = mine
        .filter((r) => r.days === 0 && (r.note ?? "").includes(NOTE_AWOL) && r.work_date >= addDays(today, -FIRE_WITHIN_DAYS))
        .map((r) => r.work_date);
      const month = today.slice(0, 7);
      const alert = [month, shiftMonth(month, -1)].flatMap((m) => awolAlerts(mine, m))[0];
      const before = alert ? addDays(alert.dates[AWOL_ALERT[alert.reason] - 1], FIRE_WITHIN_DAYS) : "";
      const recorded = new Set(mine.map((r) => r.work_date));
      const blank: string[] = [];
      for (let d = addDays(dates[dates.length - 1], 1); d <= today; d = addDays(d, 1)) {
        if (isoWeekday(d) <= 5 && !off.has(d) && !recorded.has(d) && !waiting.has(`${id}|${d}`)) blank.push(d);
      }
      return {
        id,
        name: e.full_name as string,
        company: e.company as string | null,
        phone: e.phone as string | null,
        accountActive: activeOf.get(id) ?? null,
        dates,
        hit: alert && before >= today ? { reason: alert.reason, dates: alert.dates, before } : null,
        blank,
      };
    });
}

/** 正在辦離職 → 不能再送預支、津貼 */
export async function hasOpenLeaving(employeeId: string): Promise<boolean> {
  const { data, error } = await createServiceClient()
    .from("leavings")
    .select("id")
    .eq("employee_id", employeeId)
    .eq("status", "open")
    .maybeSingle();
  if (error && !isMissingLeavings(error)) throw new Error("讀取離職單失敗：" + error.message);
  return Boolean(data);
}
