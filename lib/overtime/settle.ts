import type { SupabaseClient } from "@supabase/supabase-js";
import { todayLocalDate } from "@/lib/daily-log";
import { shiftMonth } from "@/lib/payroll/pay-items";

/** 從上個月往後找第一個還沒鎖定的月份(不早於新制開始的那個月) */
export function firstOpenMonth(today: string, startMonth: string, closed: ReadonlySet<string>): string {
  let month = shiftMonth(today.slice(0, 7), -1);
  if (month < startMonth) month = startMonth;
  while (closed.has(month)) month = shiftMonth(month, 1);
  return month;
}

/** 補休結清的錢算進哪個月的薪水 */
export async function compSettleMonth(db: SupabaseClient, startMonth: string): Promise<string> {
  const { data, error } = await db.from("pay_runs").select("pay_month").eq("status", "closed").limit(1000);
  if (error) throw new Error("讀取月結紀錄失敗：" + error.message);
  return firstOpenMonth(todayLocalDate(), startMonth, new Set((data ?? []).map((r) => r.pay_month as string)));
}
