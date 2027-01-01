import { fetchAllRows } from "@/lib/db/fetch-all";
import { loadPunchEnabled } from "@/lib/attendance/settings";
import { createServiceClient } from "@/lib/supabase/server";
import { rosterGroupOf, summarizeClocks, type ClockDay } from "./attendance-days";
import { lateCut, lateDays, type LateCut } from "./late";
import { payProfileOn, type PayProfile } from "./pay-profiles";
import { addDays } from "./schedule";
import type { PayrollSettings } from "./settings";
import { monthRange } from "./work-hours-data";

/** 遲到扣項在加減項目錄裡的名稱(add_late_cut 用同一個) */
export const LATE_ITEM = "遲到扣薪";

export type LatePerson = LateCut & { id: string; name: string; days: { date: string; minutes: number }[]; done: boolean };

/**
 * 這個月遲到的月薪人員(會計看的)。用 service role,**呼叫前要先驗過「薪資金額」**:
 * 扣多少會反推得出薪水。
 * 不算的日子:那天有核准的假(早上請假、下午才來)、放假的日子、週六日(沒有排定的上班時間)。
 */
export async function loadLateMonth(month: string, settings: PayrollSettings): Promise<LatePerson[]> {
  if (!settings.late.enabled || !(await loadPunchEnabled())) return [];
  const { from, to } = monthRange(month);
  const start = `${from}T00:00:00+08:00`;
  const end = `${addDays(to, 1)}T00:00:00+08:00`;
  const db = createServiceClient();
  const [people, pay, holidays] = await Promise.all([
    db.from("employees").select("id, full_name, role, is_active, left_on").order("full_name"),
    db.from("employee_pay_profiles").select("id, user_id, employment_type, amount, effective_from, note, created_by, created_at"),
    db.from("holidays").select("holiday_date, is_workday").gte("holiday_date", from).lte("holiday_date", to),
  ]);
  const error = people.error ?? pay.error ?? holidays.error;
  if (error) throw new Error("讀取遲到資料失敗：" + error.message);

  const payOf = (id: string) => payProfileOn(((pay.data ?? []) as PayProfile[]).filter((p) => p.user_id === id), to);
  const monthly = (people.data ?? []).flatMap((p) => {
    const now = payOf(p.id as string);
    const here = p.is_active !== false || (p.left_on as string | null ?? "") >= from;
    return here && now?.employment_type === "monthly" ? [{ id: p.id as string, name: p.full_name as string, role: p.role as string, amount: now.amount }] : [];
  });
  if (monthly.length === 0) return [];
  const ids = monthly.map((p) => p.id);

  const [clocks, leaves, done] = await Promise.all([
    fetchAllRows<{ user_id: string | null; event_type: string; created_at: string }>((lo, hi) =>
      db
        .from("attendance_events")
        .select("id, user_id, event_type, created_at")
        .in("user_id", ids)
        .in("event_type", ["clock_in", "clock_out"])
        .gte("created_at", start)
        .lt("created_at", end)
        .order("created_at")
        .order("id")
        .range(lo, hi),
    ),
    db
      .from("leave_requests")
      .select("applicant_id, start_at, end_at")
      .in("applicant_id", ids)
      .eq("status", "approved")
      .lt("start_at", end)
      .gt("end_at", start),
    db.from("pay_month_items").select("user_id, pay_items!inner(name)").eq("pay_month", month).eq("pay_items.name", LATE_ITEM),
  ]);
  const failed = clocks.error ?? leaves.error ?? done.error;
  if (failed) throw new Error("讀取遲到資料失敗：" + failed.message);

  const roleOf = new Map(monthly.map((p) => [p.id, p.role]));
  const days: Record<string, ClockDay> = summarizeClocks(clocks.data, (id) => rosterGroupOf(roleOf.get(id) ?? "office_staff"));
  const tpe = (t: string | number) => new Date(t).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
  const leaveDays = new Set(
    (leaves.data ?? []).flatMap((l) => {
      const out: string[] = [];
      const last = tpe(Date.parse(l.end_at as string) - 1);
      for (let d = tpe(l.start_at as string); d <= last; d = addDays(d, 1)) out.push(`${l.applicant_id as string}|${d}`);
      return out;
    }),
  );
  const special = new Map((holidays.data ?? []).map((h) => [h.holiday_date as string, h.is_workday === true]));
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const weekday = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (special.get(d) ?? (weekday !== 0 && weekday !== 6)) dates.push(d);
  }
  const cut = new Set((done.data ?? []).map((r) => r.user_id as string));
  return monthly.flatMap((p) => {
    const list = lateDays(days, { id: p.id, group: rosterGroupOf(p.role), skip: (d) => leaveDays.has(`${p.id}|${d}`) }, dates);
    if (list.length === 0) return [];
    return [{ id: p.id, name: p.name, days: list, done: cut.has(p.id), ...lateCut(list.map((d) => d.minutes), p.amount, settings.late, settings.work_rules) }];
  });
}
