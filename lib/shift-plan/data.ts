import { todayLocalDate } from "@/lib/daily-log";
import { loadCheckPeople } from "@/lib/day-check/data";
import { canConfirm, type Checker, type CheckPerson } from "@/lib/day-check/rules";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { isOnRoster } from "@/lib/payroll/attendance-days";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { addDays } from "@/lib/payroll/schedule";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import {
  PLAN_MONTHS_AHEAD,
  defaultPlan,
  monthDates,
  nextMonth,
} from "@/lib/payroll/shift-plan";
import { createServiceClient } from "@/lib/supabase/server";
import {
  CHANGE_COLUMNS,
  PLAN_COLUMNS,
  isMissingShiftPlan,
  toChange,
  type ChangeRow,
  type ChangeView,
  type PlanRow,
} from "./rows";

/**
 * 日薪人員自己排班的讀取(migration-2.70),全部 service role。
 * **呼叫前頁面 / action 要先驗過是本人,或是可以確認這個人的主管。**
 */

/* ---------------- 一個人一個月 ---------------- */

export type PlanStatus = "open" | "sent" | "confirmed";
export type PlanDetail = {
  id: string | null;
  userId: string;
  month: string;
  today: string;
  status: PlanStatus;
  /** 可以排、可以送(這個月到後兩個月) */
  inRange: boolean;
  /** 從哪一天開始排 */
  from: string;
  /** from 起要上班的日子;還沒排過就是預設 */
  days: string[];
  /** 這個月 from 之前排過班的 */
  past: string[];
  /** 判斷連續上班、一週第幾天要一起看的:前後月份與這個月 from 之前 */
  around: string[];
  /** 前後一週內放假的國定假日 */
  holidays: { date: string; name: string }[];
  /** 被退回的原因 */
  returned: string | null;
  changes: ChangeView[];
};

const clampFrom = (month: string, today: string) => (`${month}-01` > today ? `${month}-01` : today);

export async function loadPlanDetail(userId: string, month: string): Promise<PlanDetail> {
  const db = createServiceClient();
  const today = todayLocalDate();
  const dates = monthDates(month);
  const first = addDays(dates[0], -7);
  const last = addDays(dates.at(-1)!, 7);
  const [plans, entries, holidayRes, changeRes, offRes] = await Promise.all([
    db.from("shift_plans").select(PLAN_COLUMNS).eq("user_id", userId).in("month", [nextMonth(month, -1), month, nextMonth(month)]).returns<PlanRow[]>(),
    db.from("schedule_entries").select("work_date").eq("user_id", userId).gte("work_date", first).lte("work_date", last).limit(1000),
    db.from("holidays").select("holiday_date, name").eq("is_workday", false).gte("holiday_date", first).lte("holiday_date", last).order("holiday_date"),
    db
      .from("shift_changes")
      .select(CHANGE_COLUMNS)
      .eq("user_id", userId)
      .gte("work_date", first)
      .lte("work_date", last)
      .order("asked_at", { ascending: false })
      .limit(200)
      .returns<ChangeRow[]>(),
    db.from("day_off_requests").select("off_date").eq("user_id", userId).gte("off_date", dates[0]).lte("off_date", dates.at(-1)!),
  ]);
  const error = plans.error ?? entries.error ?? holidayRes.error ?? changeRes.error ?? offRes.error;
  if (error) throw new Error(isMissingShiftPlan(error) ? "自己排班的資料表還沒建立，請先跟系統管理員說" : "讀取班表失敗：" + error.message);

  const row = plans.data?.find((p) => p.month === month) ?? null;
  const status: PlanStatus = !row || row.status === "draft" ? "open" : row.status;
  const from = status === "open" ? clampFrom(month, today) : row!.from_date;
  const on = [...new Set((entries.data ?? []).map((e) => e.work_date as string))].sort();
  const inMonth = (d: string) => d.startsWith(month);
  const holidays = (holidayRes.data ?? []).map((h) => ({ date: h.holiday_date as string, name: h.name as string }));
  const scheduled = on.filter((d) => inMonth(d) && d >= from);
  const days =
    status === "confirmed"
      ? scheduled
      : row
        ? row.days.filter((d) => d >= from)
        : scheduled.length > 0
          ? scheduled
          : defaultPlan(month, from, new Set(holidays.map((h) => h.date)), new Set((offRes.data ?? []).map((o) => o.off_date as string)));

  const past = on.filter((d) => inMonth(d) && d < from);
  const near = new Set([...past, ...on.filter((d) => !inMonth(d))]);
  for (const p of plans.data ?? []) {
    if (p.month === month || p.status !== "sent") continue;
    // 前後月份送出、還沒確認的,當作會通過
    for (const d of on.filter((x) => x.startsWith(p.month) && x >= p.from_date)) near.delete(d);
    for (const d of p.days) if (d >= first && d <= last) near.add(d);
  }
  const rows = changeRes.data ?? [];
  for (const c of rows) if (c.status === "pending" && c.to_work && !inMonth(c.work_date) && c.work_date >= today) near.add(c.work_date);

  const thisMonth = today.slice(0, 7);
  return {
    id: row?.id ?? null,
    userId,
    month,
    today,
    status,
    inRange: month >= thisMonth && month <= nextMonth(thisMonth, PLAN_MONTHS_AHEAD),
    from,
    days: [...days].sort(),
    past,
    around: [...near].sort(),
    holidays,
    returned: row?.status === "draft" ? row.note : null,
    changes: rows.filter((c) => inMonth(c.work_date)).map(toChange),
  };
}

/* ---------------- 誰是日薪 ---------------- */

type PayRow = Pick<PayProfile, "user_id" | "employment_type" | "effective_from" | "created_at">;
/** 還沒設定薪制的人:現場先當日薪、辦公室當月薪 */
const isDaily = (pay: readonly PayRow[], person: Pick<CheckPerson, "id" | "group">, date: string): boolean =>
  (payProfileOn(pay.filter((p) => p.user_id === person.id), date)?.employment_type ?? (person.group === "office" ? "monthly" : "daily")) === "daily";

/** 這個人那個月要不要自己排班:功能開著、在職、日薪 */
export async function plansOwnShifts(userId: string, month = todayLocalDate().slice(0, 7)): Promise<boolean> {
  const db = createServiceClient();
  const [settings, [person], pay] = await Promise.all([
    loadPayrollSettings(db),
    loadCheckPeople([userId]),
    db.from("employee_pay_profiles").select("user_id, employment_type, effective_from, created_at").eq("user_id", userId),
  ]);
  if (!settings.day_off.self_plan || !person || pay.error) return false;
  return isDaily((pay.data ?? []) as PayRow[], person, monthDates(month).at(-1)!);
}

/* ---------------- 打卡頁的卡片 ---------------- */

export type MyPlanCard = {
  months: { month: string; status: PlanStatus; days: number; returned: string | null }[];
  /** 公司提出、等我同意的 */
  asked: ChangeView[];
  /** 我提出、還在等的 */
  waiting: ChangeView[];
};

/** 不是自己排班的人 = null */
export async function loadMyPlanCard(userId: string): Promise<MyPlanCard | null> {
  const today = todayLocalDate();
  const months = [today.slice(0, 7), nextMonth(today.slice(0, 7))];
  const db = createServiceClient();
  const [mine, plans, entries, changes] = await Promise.all([
    plansOwnShifts(userId),
    db.from("shift_plans").select(PLAN_COLUMNS).eq("user_id", userId).in("month", months).returns<PlanRow[]>(),
    db.from("schedule_entries").select("work_date").eq("user_id", userId).gte("work_date", `${months[0]}-01`).lte("work_date", monthDates(months[1]).at(-1)!).limit(200),
    db.from("shift_changes").select(CHANGE_COLUMNS).eq("user_id", userId).eq("status", "pending").gte("work_date", today).order("work_date").returns<ChangeRow[]>(),
  ]);
  const error = plans.error ?? entries.error ?? changes.error;
  if (error) {
    if (!isMissingShiftPlan(error)) console.error("[shift-plan] 讀自己的班表失敗:", error.message);
    return null;
  }
  if (!mine) return null;
  const on = new Set((entries.data ?? []).map((e) => e.work_date as string));
  const open = (changes.data ?? []).map(toChange);
  return {
    months: months.map((month) => {
      const p = plans.data?.find((x) => x.month === month);
      return {
        month,
        status: !p || p.status === "draft" ? ("open" as const) : p.status,
        days: p?.status === "sent" ? p.days.length : [...on].filter((d) => d.startsWith(month)).length,
        returned: p?.status === "draft" ? p.note : null,
      };
    }),
    asked: open.filter((c) => c.side === "company"),
    waiting: open.filter((c) => c.side === "employee"),
  };
}

/* ---------------- 主管 ---------------- */

export type PlanListRow = { id: string; name: string; status: PlanStatus; days: number; mine: boolean };
export type PlanList = { month: string; thisMonth: string; lastMonth: string; rows: PlanListRow[] };

/** 我看得到的日薪人員,這個月各排到哪裡 */
export async function loadPlanList(actor: Checker, month: string): Promise<PlanList> {
  const db = createServiceClient();
  const dates = monthDates(month);
  const [settings, all, pay, plans, entries] = await Promise.all([
    loadPayrollSettings(db),
    loadCheckPeople(),
    db.from("employee_pay_profiles").select("user_id, employment_type, effective_from, created_at").limit(1000),
    db.from("shift_plans").select(PLAN_COLUMNS).eq("month", month).limit(1000).returns<PlanRow[]>(),
    fetchAllRows<{ user_id: string; work_date: string }>((a, b) =>
      db.from("schedule_entries").select("id, user_id, work_date").gte("work_date", dates[0]).lte("work_date", dates.at(-1)!).order("work_date").order("id").range(a, b),
    ),
  ]);
  const error = pay.error ?? plans.error ?? entries.error;
  if (error) throw new Error(isMissingShiftPlan(error) ? "自己排班的資料表還沒建立，請先跟系統管理員說" : "讀取班表失敗：" + error.message);
  const on = new Map<string, Set<string>>();
  for (const e of entries.data) (on.get(e.user_id) ?? on.set(e.user_id, new Set()).get(e.user_id)!).add(e.work_date);
  const thisMonth = todayLocalDate().slice(0, 7);
  const order: Record<PlanStatus, number> = { sent: 0, open: 1, confirmed: 2 };
  return {
    month,
    thisMonth,
    lastMonth: nextMonth(thisMonth, PLAN_MONTHS_AHEAD),
    rows: all
      .filter((p) => isOnRoster(p, settings.roster) && p.id !== actor.id && (actor.rollCall || canConfirm(actor, p)))
      .filter((p) => isDaily((pay.data ?? []) as PayRow[], p, dates.at(-1)!))
      .map((p) => {
        const plan = plans.data?.find((x) => x.user_id === p.id);
        const status: PlanStatus = !plan || plan.status === "draft" ? "open" : plan.status;
        return {
          id: p.id,
          name: p.name,
          status,
          days: status === "sent" ? plan!.days.length : (on.get(p.id)?.size ?? 0),
          mine: canConfirm(actor, p),
        };
      })
      .sort((a, b) => order[a.status] - order[b.status]),
  };
}

