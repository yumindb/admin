import type { SupabaseClient } from "@supabase/supabase-js";
import { todayLocalDate } from "@/lib/daily-log";
import { shiftMonth } from "@/lib/payroll/pay-items";
import { payProfileOn } from "@/lib/payroll/pay-profiles";
import { loadPayrollSettings, type PayrollSettings } from "@/lib/payroll/settings";
import { createServiceClient } from "@/lib/supabase/server";
import { compPayout, overdueRows } from "./comp";
import { loadCompPeople } from "./data";

/** 從上個月往後找第一個還沒鎖定的月份(不早於新制開始的那個月) */
export function firstOpenMonth(today: string, startMonth: string, closed: ReadonlySet<string>): string {
  let month = shiftMonth(today.slice(0, 7), -1);
  if (month < startMonth) month = startMonth;
  while (closed.has(month)) month = shiftMonth(month, 1);
  return month;
}

/** 補休結清的錢算進哪個月的薪水 */
export async function compSettleMonth(
  db: SupabaseClient,
  startMonth: string,
  today = todayLocalDate(),
): Promise<string> {
  const { data, error } = await db.from("pay_runs").select("pay_month").eq("status", "closed").limit(1000);
  if (error) throw new Error("讀取月結紀錄失敗：" + error.message);
  return firstOpenMonth(today, startMonth, new Set((data ?? []).map((r) => r.pay_month as string)));
}

/**
 * 過期沒休完的補休自動改發加班費(業主定的規則,2026-12-27):寫進第一個還沒鎖定的月份。
 *
 * 誰來叫:打開月結、加減項、補休餘額的時候先跑一次,正式站每晚的排程也跑 —
 * 所以會計結算前一定已經算進去了,不用記得按。重複跑不會重複發:結清過的時數不再算過期,
 * 兩個人同時打開時 settle_comp 只讓先到的那個寫進去(p_seen)。
 * 還有補休假單在簽核中的人先不動,簽完那一次再算。離職的人在離職結清時處理。
 *
 * 失敗只記錄、不丟出去:不能因為這一步讓月結打不開,沒發的部分月結頁還會提醒。
 */
export async function settleOverdueComp(given?: PayrollSettings, today = todayLocalDate()): Promise<number> {
  const db = createServiceClient();
  try {
    const settings = given ?? (await loadPayrollSettings(db));
    // 補休到加班那一年的 12/31 才到期:新制開始的那一年還沒有東西會過期
    if (settings.new_pay.start_month.slice(0, 4) >= today.slice(0, 4)) return 0;
    const { people } = await loadCompPeople(undefined, settings, today);
    const due = people.filter((p) => p.active && p.pendingLeaves === 0 && p.ledger.overdue > 0);
    if (due.length === 0) return 0;
    const month = await compSettleMonth(db, settings.new_pay.start_month, today);
    let done = 0;
    for (const p of due) {
      const pay = compPayout(
        overdueRows(p.ledger, today),
        p.payProfiles,
        payProfileOn(p.payProfiles, today)?.amount ?? 0,
        settings.work_rules.monthly_divisor_days,
        settings.work_rules.daily_hours,
      );
      if (pay.amount <= 0) continue;
      const { error } = await db.rpc("settle_comp", {
        p_user: p.id,
        p_month: month,
        p_amount: pay.amount,
        p_note: `補休 ${pay.hours} 小時過期沒休完，自動改發加班費`,
        p_lines: pay.lines,
        p_hours: pay.hours,
        p_actor: null,
        p_seen: p.payouts,
      });
      if (error) console.error("[overtime] 過期補休自動改發失敗:", error.message);
      else done += 1;
    }
    return done;
  } catch (e) {
    console.error("[overtime] 過期補休自動改發失敗:", (e as Error).message);
    return 0;
  }
}
