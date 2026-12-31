import type { SupabaseClient } from "@supabase/supabase-js";
import { parseSlip, type Slip } from "./month-close";

/**
 * 員工自己的薪資單(D4,migration-2.50)。
 *
 * 一律用**登入者自己的** client(RLS 生效)讀,並且永遠帶 `user_id = 本人`:
 *   - 一般員工:pay_slips_self_read 只放行本人、已鎖定的月份
 *   - 核定人、可處理薪資的助理:pay_slips_read 讓他們讀得到全部 → 這裡的 user_id 條件才是把範圍收回本人的那一道
 * 不用 service role:這一頁沒有任何理由看到別人的。
 *
 * 讀到的是月結鎖定時存的快照(pay_slips.detail),不重算 — 跟會計月結頁的「已鎖定」畫面是同一份資料。
 */

export type MySlipMonth = {
  pay_month: string;
  net_pay: number;
  /** 鎖定(存快照)的時間 */
  created_at: string;
};

/** 這個人所有已結算的月份,新的在前 */
export async function listMySlipMonths(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ months: MySlipMonth[]; missing: boolean }> {
  const { data, error } = await supabase
    .from("pay_slips")
    .select("pay_month, net_pay, created_at")
    .eq("user_id", userId)
    .order("pay_month", { ascending: false })
    .limit(120);
  if (error) return { months: [], missing: true };
  return { months: (data ?? []) as MySlipMonth[], missing: false };
}

/** 某個月的整張薪資單;沒有(還沒結算、不是本人)→ null */
export async function loadMySlip(
  supabase: SupabaseClient,
  userId: string,
  month: string,
): Promise<{ slip: Slip; closedAt: string } | null> {
  const { data, error } = await supabase
    .from("pay_slips")
    .select("detail, created_at")
    .eq("user_id", userId)
    .eq("pay_month", month)
    .maybeSingle();
  if (error || !data) return null;
  const slip = parseSlip(data.detail);
  if (!slip || slip.user_id !== userId) return null;
  return { slip, closedAt: data.created_at as string };
}

export type MyAttendanceDay = {
  work_date: string;
  days: number;
  ot_hours: number;
  sites: string[];
  note: string | null;
  /** 回報合格(migration-2.57;沒有這一欄的環境是 false) */
  reported: boolean;
};

/**
 * 這個月自己的出勤登記(attendance_days 本人讀得到,migration-2.44)。
 * 已鎖定的月份這張表不能再改(guard_closed_pay_month),所以跟薪資單上的天數對得起來。
 */
export async function loadMyAttendance(
  supabase: SupabaseClient,
  userId: string,
  month: string,
): Promise<MyAttendanceDay[]> {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  type Row = { work_date: string; days: number; ot_hours: number; sites: unknown; note: string | null; reported?: boolean };
  const read = (columns: string) =>
    supabase
      .from("attendance_days")
      .select(columns)
      .eq("user_id", userId)
      .gte("work_date", `${month}-01`)
      .lte("work_date", `${month}-${String(last).padStart(2, "0")}`)
      .order("work_date", { ascending: true })
      .returns<Row[]>();
  const base = "work_date, days, ot_hours, sites, note";
  let { data, error } = await read(`${base}, reported`);
  if (error) ({ data, error } = await read(base));
  if (error) return [];
  return (data ?? []).map((r) => ({
    work_date: r.work_date,
    days: Number(r.days) || 0,
    ot_hours: Number(r.ot_hours) || 0,
    sites: Array.isArray(r.sites)
      ? (r.sites as { label?: unknown }[])
          .map((s) => (typeof s?.label === "string" ? s.label : ""))
          .filter(Boolean)
      : [],
    note: r.note ?? null,
    reported: r.reported === true,
  }));
}
