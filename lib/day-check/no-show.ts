import { PUNCH_SETTING_KEY, parsePunchEnabled } from "@/lib/attendance/settings";
import { taipeiDay } from "@/lib/attendance/punch";
import { todayLocalDate } from "@/lib/daily-log";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { isOnRoster } from "@/lib/payroll/attendance-days";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { isoWeekday } from "@/lib/payroll/holidays";
import { addDays } from "@/lib/payroll/schedule";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { readSetting } from "@/lib/settings";
import { loadPlanBook } from "@/lib/shift-plan/rows";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 該來沒來、也沒請假、出勤登記也還沒寫的日子(只看今天以前)。
 * 離職頁的「曠職」從第 1 天就列出來;發績效獎金的那個月也看這個。
 */
export function noShowDays(i: {
  from: string;
  to: string;
  hired?: string | null;
  left?: string | null;
  planned: (date: string) => boolean;
  /** 那天有交代:打卡、假單、等主管的補打卡,或出勤已經記過 */
  accounted: (date: string) => boolean;
}): string[] {
  const out: string[] = [];
  for (let d = i.from; d <= i.to; d = addDays(d, 1)) {
    if ((i.hired && d < i.hired) || (i.left && d > i.left)) continue;
    if (i.planned(d) && !i.accounted(d)) out.push(d);
  }
  return out;
}

/**
 * 人 → 日期。打卡沒開、或新制以前的日子一律不算(沒有打卡可以對)。
 *   日薪:班表有排的日子。月薪(monthly = true 才看):沒有班表就看平日,而且這段期間有在打卡的人才算。
 * 呼叫前先確認權限。
 */
export async function loadNoShows(input: {
  from: string;
  to: string;
  employeeId?: string;
  monthly?: boolean;
  today?: string;
}): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const db = createServiceClient();
  const yesterday = addDays(input.today ?? todayLocalDate(), -1);
  const [settings, punchSetting] = await Promise.all([loadPayrollSettings(db), readSetting(db, PUNCH_SETTING_KEY)]);
  const from = [input.from, `${settings.new_pay.start_month}-01`].sort().at(-1)!;
  const to = input.to < yesterday ? input.to : yesterday;
  if (from > to || !parsePunchEnabled(punchSetting)) return out;

  let who = db.from("employees").select("id, role, hired_on, left_on").eq("is_active", true);
  if (input.employeeId) who = who.eq("id", input.employeeId);
  const [people, plan, pays, holidays] = await Promise.all([
    who.returns<{ id: string; role: string; hired_on: string | null; left_on: string | null }[]>(),
    loadPlanBook(db, from, to),
    db.from("employee_pay_profiles").select("user_id, employment_type, effective_from, created_at").limit(1000),
    db.from("holidays").select("holiday_date, is_workday").gte("holiday_date", from).lte("holiday_date", to),
  ]);
  const error = people.error ?? plan.error ?? pays.error ?? holidays.error;
  if (error) throw new Error("讀取班表失敗：" + error.message);

  const workday = new Map((holidays.data ?? []).map((h) => [h.holiday_date as string, h.is_workday === true]));
  const isOff = (d: string) => (workday.has(d) ? !workday.get(d) : isoWeekday(d) >= 6);
  const pay = (pays.data ?? []) as Pick<PayProfile, "user_id" | "employment_type" | "effective_from" | "created_at">[];
  /** 看平日的月薪人員,要確定有在打卡才算 */
  const byWeekday = new Set<string>();
  const planned = (id: string, d: string) => {
    if (plan.book.has(id, d)) return true;
    if (!input.monthly || plan.book.off(id, d) || isOff(d)) return false;
    if (payProfileOn(pay.filter((r) => r.user_id === id), d)?.employment_type !== "monthly") return false;
    byWeekday.add(id);
    return true;
  };

  // 先找「該上班、沒登記」的人,沒有就不用再撈打卡與假單
  const list = (people.data ?? []).filter((p) => isOnRoster(p, settings.roster));
  const recorded = await fetchAllRows<{ user_id: string; work_date: string }>((a, b) =>
    db.from("attendance_days").select("id, user_id, work_date").gte("work_date", from).lte("work_date", to).order("work_date").order("id").range(a, b),
  );
  if (recorded.error) throw new Error("讀取出勤失敗：" + recorded.error.message);
  const done = new Set(recorded.data.map((r) => `${r.user_id}|${r.work_date}`));
  const daysOf = (p: (typeof list)[number], accounted: (d: string) => boolean) =>
    noShowDays({ from, to, hired: p.hired_on, left: p.left_on, planned: (d) => planned(p.id, d), accounted });
  const open = list.filter((p) => daysOf(p, (d) => done.has(`${p.id}|${d}`)).length > 0);
  if (open.length === 0) return out;

  const ids = open.map((p) => p.id);
  const [punches, leaves, asked] = await Promise.all([
    fetchAllRows<{ user_id: string; created_at: string }>((a, b) =>
      db
        .from("attendance_events")
        .select("id, user_id, created_at")
        .in("user_id", ids)
        .gte("created_at", `${from}T00:00:00+08:00`)
        .lt("created_at", `${addDays(to, 1)}T00:00:00+08:00`)
        .order("created_at")
        .order("id")
        .range(a, b),
    ),
    db
      .from("leave_requests")
      .select("applicant_id, date_from, date_to")
      .in("applicant_id", ids)
      .in("status", ["pending", "approved"])
      .lte("date_from", to)
      .gte("date_to", from)
      .limit(1000),
    db.from("punch_requests").select("user_id, work_date").eq("status", "pending").in("user_id", ids).gte("work_date", from).limit(1000),
  ]);
  const failed = punches.error ?? leaves.error ?? asked.error;
  if (failed) throw new Error("讀取打卡與假單失敗：" + failed.message);
  const punched = new Set<string>();
  const puncher = new Set<string>();
  for (const e of punches.data) {
    punched.add(`${e.user_id}|${taipeiDay(e.created_at)}`);
    puncher.add(e.user_id);
  }
  const waiting = new Set((asked.data ?? []).map((r) => `${r.user_id as string}|${r.work_date as string}`));
  for (const p of open) {
    if (byWeekday.has(p.id) && !puncher.has(p.id)) continue;
    const off = (leaves.data ?? []).filter((l) => l.applicant_id === p.id);
    const days = daysOf(p, (d) => {
      const k = `${p.id}|${d}`;
      return done.has(k) || punched.has(k) || waiting.has(k) || off.some((l) => (l.date_from as string) <= d && d <= (l.date_to as string));
    });
    if (days.length > 0) out.set(p.id, days);
  }
  return out;
}
