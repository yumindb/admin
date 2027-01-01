import { todayLocalDate } from "@/lib/daily-log";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { weekDates, weekStartOf } from "@/lib/payroll/schedule";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { monthDates, planBook, type PlanBook } from "@/lib/payroll/shift-plan";
import { createServiceClient } from "@/lib/supabase/server";

/** 班表申請、改班的列(migration-2.70)與兩支共用的讀取:出工核對、月結也會用,所以不依賴它們 */

type Db = ReturnType<typeof createServiceClient>;
type DbError = { code?: string; message: string };

export const isMissingShiftPlan = (e: DbError | null | undefined): boolean =>
  e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "PGRST202";

/* ---------------- 那天有沒有排班 ---------------- */

/** 一段日期的班表;前後補滿整週,跨週才判斷得出來 */
export async function loadPlanBook(db: Db, from: string, to: string): Promise<{ book: PlanBook; error: DbError | null }> {
  const first = weekStartOf(from);
  const last = weekDates(weekStartOf(to))[6];
  const [entries, plans] = await Promise.all([
    fetchAllRows<{ user_id: string; work_date: string }>((a, b) =>
      db.from("schedule_entries").select("id, user_id, work_date").gte("work_date", first).lte("work_date", last).order("work_date").order("id").range(a, b),
    ),
    db
      .from("shift_plans")
      .select("user_id, month, from_date")
      .eq("status", "confirmed")
      .gte("month", first.slice(0, 7))
      .lte("month", last.slice(0, 7))
      .limit(1000),
  ]);
  const planError = isMissingShiftPlan(plans.error) ? null : plans.error;
  return {
    book: planBook(entries.data, (plans.data ?? []) as { user_id: string; month: string; from_date: string }[]),
    error: entries.error ?? planError,
  };
}

/** 這段期間哪些人的班表雙方確認過(辦公室不能直接改上班日)。自己排班關掉時 = 都沒有 */
export async function loadConfirmedPlans(db: Db, from: string, to: string): Promise<{ confirmed: PlanBook["confirmed"]; error: DbError | null }> {
  const [settings, { data, error }] = await Promise.all([
    loadPayrollSettings(db),
    db
      .from("shift_plans")
      .select("user_id, month, from_date")
      .eq("status", "confirmed")
      .gte("month", from.slice(0, 7))
      .lte("month", to.slice(0, 7))
      .limit(1000),
  ]);
  const rows = settings.day_off.self_plan ? ((data ?? []) as { user_id: string; month: string; from_date: string }[]) : [];
  return { confirmed: planBook([], rows).confirmed, error: isMissingShiftPlan(error) ? null : error };
}

/** 一個人雙方確認過的班表:日期 → 有沒有排班;沒有確認過的月份不在裡面 */
export async function loadPlannedDays(db: Db, userId: string, from: string): Promise<{ days: Map<string, boolean>; error: DbError | null }> {
  const first = `${from.slice(0, 7)}-01`;
  const [plans, entries] = await Promise.all([
    db.from("shift_plans").select("month, from_date").eq("user_id", userId).eq("status", "confirmed").gte("month", first.slice(0, 7)),
    db.from("schedule_entries").select("work_date").eq("user_id", userId).gte("work_date", first).order("work_date").limit(1000),
  ]);
  const error = entries.error ?? (isMissingShiftPlan(plans.error) ? null : plans.error);
  const on = new Set((entries.data ?? []).map((e) => e.work_date as string));
  const days = new Map<string, boolean>();
  for (const p of plans.data ?? []) for (const d of monthDates(p.month as string)) if (d >= (p.from_date as string)) days.set(d, on.has(d));
  return { days, error };
}

/* ---------------- 班表申請、改班 ---------------- */

export type ChangeView = {
  id: string;
  date: string;
  toWork: boolean;
  side: "employee" | "company";
  reason: string;
  status: "pending" | "done" | "declined" | "cancelled";
  note: string | null;
};
export type ChangeRow = {
  id: string;
  user_id: string;
  work_date: string;
  to_work: boolean;
  side: ChangeView["side"];
  reason: string;
  status: ChangeView["status"];
  decided_note: string | null;
};
export const CHANGE_COLUMNS = "id, user_id, work_date, to_work, side, reason, status, decided_note";
export const toChange = (c: ChangeRow): ChangeView => ({
  id: c.id,
  date: c.work_date,
  toWork: c.to_work,
  side: c.side,
  reason: c.reason,
  status: c.status,
  note: c.decided_note,
});

export type PlanRow = {
  id: string;
  user_id: string;
  month: string;
  from_date: string;
  days: string[];
  holiday_ok: string[];
  status: "draft" | "sent" | "confirmed";
  decided_by: string | null;
  note: string | null;
};
export const PLAN_COLUMNS = "id, user_id, month, from_date, days, holiday_ok, status, decided_by, note";

export type PlanTodo = { id: string; userId: string; name: string; month: string; days: number };
export type ChangeTodo = ChangeView & { userId: string; name: string };

/** 出工核對「要處理的」:等我確認的班表、員工提出的改班 */
export async function loadPlanTodos(people: readonly { id: string; name: string }[]): Promise<{ plans: PlanTodo[]; changes: ChangeTodo[] }> {
  const db = createServiceClient();
  const today = todayLocalDate();
  const names = new Map(people.map((p) => [p.id, p.name]));
  const [plans, changes] = await Promise.all([
    db.from("shift_plans").select(PLAN_COLUMNS).eq("status", "sent").gte("month", today.slice(0, 7)).order("sent_at").limit(300).returns<PlanRow[]>(),
    db.from("shift_changes").select(CHANGE_COLUMNS).eq("status", "pending").eq("side", "employee").gte("work_date", today).order("work_date").limit(300).returns<ChangeRow[]>(),
  ]);
  const error = plans.error ?? changes.error;
  if (error) {
    if (!isMissingShiftPlan(error)) console.error("[shift-plan] 讀等確認的班表失敗:", error.message);
    return { plans: [], changes: [] };
  }
  return {
    plans: (plans.data ?? []).filter((p) => names.has(p.user_id)).map((p) => ({ id: p.id, userId: p.user_id, name: names.get(p.user_id)!, month: p.month, days: p.days.length })),
    changes: (changes.data ?? []).filter((c) => names.has(c.user_id)).map((c) => ({ ...toChange(c), userId: c.user_id, name: names.get(c.user_id)! })),
  };
}
