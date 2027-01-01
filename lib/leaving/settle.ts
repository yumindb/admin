import { todayLocalDate } from "@/lib/daily-log";
import { leaveHours } from "@/lib/leave";
import { compPayout } from "@/lib/overtime/comp";
import { loadCompPeople } from "@/lib/overtime/data";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { isoWeekday } from "@/lib/payroll/holidays";
import { addDays } from "@/lib/payroll/schedule";
import { loadPayrollSettings, type PayrollSettings } from "@/lib/payroll/settings";
import { advancePlan, planNotes } from "@/lib/requests/advance";
import { leftToDeduct, loadDeductions, type MoveLog } from "@/lib/requests/data";
import { createServiceClient } from "@/lib/supabase/server";
import { annualBalance, type AnnualBalance } from "./annual";
import { isMissingLeavings } from "./data";
import type { Leaving } from "./types";

/**
 * 離職結清(業主定的規則,2026-12):最後上班日過了自動做,不用人按。
 *   月薪人員:沒休完的特休(月薪 ÷ 30 × 天數)、沒休完的補休,改發在最後一個月的薪水
 *   沒扣完的預支:集中到最後一個月一次扣
 * 那個月已經鎖定 → 算進下一個還沒鎖定的月份。日薪人員的特休 2027 年起再導入,先不算。
 */

type Admin = ReturnType<typeof createServiceClient>;

/** 一張特休假單拆成一天一列;週六日、國定假日不算 */
function annualDates(startISO: string, endISO: string, off: ReadonlySet<string>): { date: string; days: number }[] {
  const first = new Date(startISO).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
  const end = Date.parse(endISO);
  const out: { date: string; days: number }[] = [];
  for (let date = first; Date.parse(`${date}T00:00:00+08:00`) < end; date = addDays(date, 1)) {
    if (isoWeekday(date) > 5 || off.has(date)) continue;
    const a = Math.max(Date.parse(startISO), Date.parse(`${date}T00:00:00+08:00`));
    const b = Math.min(end, Date.parse(`${addDays(date, 1)}T00:00:00+08:00`));
    const hours = leaveHours(new Date(a).toISOString(), new Date(b).toISOString());
    if (hours > 0) out.push({ date, days: Math.min(1, Math.max(0.5, Math.round(hours / 4) / 2)) });
  }
  return out;
}

/** 這個人到 on 那天的特休。strict = 離職結清:只算核准的、on 以前的;平常簽核中的先保留 */
export async function loadAnnual(
  employeeId: string,
  on: string,
  { strict = false }: { strict?: boolean } = {},
): Promise<AnnualBalance | null> {
  const db = createServiceClient();
  const [emp, leaves, noted] = await Promise.all([
    db.from("employees").select("hired_on, annual_used, annual_used_from").eq("id", employeeId).maybeSingle(),
    db
      .from("leave_requests")
      .select("start_at, end_at")
      .eq("applicant_id", employeeId)
      .eq("leave_type", "annual")
      .in("status", strict ? ["approved"] : ["approved", "pending"])
      .limit(500),
    db
      .from("attendance_days")
      .select("work_date, days")
      .eq("user_id", employeeId)
      .ilike("note", "%特休%")
      .gte("work_date", addDays(on, -400))
      .limit(500),
  ]);
  const error = emp.error ?? leaves.error ?? noted.error;
  if (error) throw new Error("讀取特休失敗：" + error.message);
  const e = emp.data;
  if (!e?.hired_on) return null;
  const { data: holidays } = await db
    .from("holidays")
    .select("holiday_date")
    .eq("is_workday", false)
    .gte("holiday_date", addDays(on, -400))
    .lte("holiday_date", addDays(on, 400));
  const off = new Set((holidays ?? []).map((h) => h.holiday_date as string));
  const upTo = (d: { date: string }) => !strict || d.date <= on;
  return annualBalance({
    hiredOn: e.hired_on as string,
    on,
    leaves: (leaves.data ?? []).flatMap((l) => annualDates(l.start_at as string, l.end_at as string, off)).filter(upTo),
    noted: (noted.data ?? []).map((n) => ({ date: n.work_date as string, days: 1 - (Number(n.days) || 0) })).filter(upTo),
    before:
      e.annual_used !== null && e.annual_used_from
        ? { days: Number(e.annual_used), from: e.annual_used_from as string }
        : null,
  });
}

export type SettlePlan = {
  /** 算進哪個月的薪水 */
  month: string;
  monthly: boolean;
  /** 沒有到職日 → null */
  annualDays: number | null;
  annual: number;
  compHours: number;
  comp: number;
  /** 還沒扣的預支(匯過款的) */
  advance: number;
};

async function planParts(db: Admin, employeeId: string, lastOn: string, settings: PayrollSettings) {
  const [pay, comp, annual, month, advances] = await Promise.all([
    db
      .from("employee_pay_profiles")
      .select("id, user_id, employment_type, amount, effective_from, note, created_by, created_at")
      .eq("user_id", employeeId)
      .returns<PayProfile[]>(),
    loadCompPeople([employeeId], settings, lastOn, { until: lastOn }),
    loadAnnual(employeeId, lastOn, { strict: true }),
    db.rpc("first_open_pay_month", { p_from: lastOn.slice(0, 7) }),
    db.from("hr_requests").select("id").eq("applicant_id", employeeId).eq("kind", "advance").eq("status", "paid"),
  ]);
  const error = pay.error ?? month.error ?? advances.error;
  if (error) throw new Error("讀取離職結清資料失敗：" + error.message);
  const now = payProfileOn(pay.data ?? [], lastOn);
  const monthly = now?.employment_type === "monthly";
  const divisor = settings.work_rules.monthly_divisor_days;
  const annualDays = monthly ? (annual?.left ?? null) : 0;
  const person = comp.people[0];
  const payout = person
    ? compPayout(person.ledger.rows, person.payProfiles, now?.amount ?? 0, divisor, settings.work_rules.daily_hours)
    : { amount: 0, hours: 0, lines: [] };
  const deductions = await loadDeductions((advances.data ?? []).map((a) => a.id as string));
  const plan: SettlePlan = {
    month: month.data as string,
    monthly,
    annualDays,
    annual: monthly && annualDays ? Math.round((now.amount / divisor) * annualDays) : 0,
    compHours: payout.hours,
    comp: payout.amount,
    advance: [...deductions.values()].reduce((t, rows) => t + leftToDeduct(rows), 0),
  };
  return { plan, payout, payouts: person?.payouts ?? 0, rate: monthly ? now.amount / divisor : 0 };
}

/** 照現在的資料,離職那天會結清什麼。⚠ 都是金額,只能給處理的人看 */
export async function previewSettlement(employeeId: string, lastOn: string): Promise<SettlePlan> {
  const db = createServiceClient();
  return (await planParts(db, employeeId, lastOn, await loadPayrollSettings(db))).plan;
}

/** close_leaving / fire_employee 要的 p_pay */
export async function settlePay(employeeId: string, lastOn: string, cutDays: readonly string[] = []) {
  const db = createServiceClient();
  const settings = await loadPayrollSettings(db);
  const { plan, payout, payouts, rate } = await planParts(db, employeeId, lastOn, settings);
  return {
    annual_days: plan.annualDays,
    annual: plan.annual,
    comp_hours: plan.compHours,
    comp: plan.comp,
    comp_lines: payout.lines,
    comp_seen: payouts,
    cuts: rate > 0 ? await awolCuts(db, cutDays, rate) : [],
  };
}

/** 月薪人員曠職那幾天不給薪:月薪 ÷ 30 × 天數,分月;鎖定的月份扣不到 */
async function awolCuts(db: Admin, days: readonly string[], rate: number) {
  const byMonth = new Map<string, number>();
  for (const d of days) byMonth.set(d.slice(0, 7), (byMonth.get(d.slice(0, 7)) ?? 0) + 1);
  if (byMonth.size === 0) return [];
  const { data, error } = await db.from("pay_runs").select("pay_month").eq("status", "closed").in("pay_month", [...byMonth.keys()]);
  if (error) throw new Error("讀取月結紀錄失敗：" + error.message);
  const closed = new Set((data ?? []).map((r) => r.pay_month as string));
  return [...byMonth]
    .filter(([month]) => !closed.has(month))
    .map(([month, n]) => ({ month, days: n, amount: Math.round(rate * n) }));
}

/** 資料庫那邊已經把帳號標成停用;這裡再把登入擋掉(開著的頁面也會失效) */
export async function banAccount(db: Admin, employeeId: string, off: boolean): Promise<void> {
  const { data } = await db.from("profiles").select("role").eq("id", employeeId).maybeSingle();
  if (!data || data.role === "owner") return;
  const { error } = await db.auth.admin.updateUserById(employeeId, { ban_duration: off ? "876000h" : "none" });
  if (error) console.error("[leaving] 更新登入狀態失敗:", error.message);
}

/**
 * 最後上班日過了 → 自動離職、結清、關帳號。
 * 誰來叫:打開離職、月結、加減項時先跑一次,正式站每晚的排程也跑。重複跑不會重做(資料庫只認還在交接中的)。
 * 失敗只記錄,不讓頁面打不開。
 */
export async function closeDueLeavings(today = todayLocalDate()): Promise<number> {
  const db = createServiceClient();
  const { data, error } = await db.from("leavings").select("id, employee_id, last_on").eq("status", "open").lt("last_on", today);
  if (error) {
    if (!isMissingLeavings(error)) console.error("[leaving] 讀到期的離職單失敗:", error.message);
    return 0;
  }
  let done = 0;
  for (const l of data ?? []) {
    try {
      const pay = await settlePay(l.employee_id as string, l.last_on as string);
      const res = await db.rpc("close_leaving", { p_id: l.id, p_actor: null, p_pay: pay });
      if (res.error) throw new Error(res.error.message);
      await banAccount(db, l.employee_id as string, true);
      done += 1;
    } catch (e) {
      console.error("[leaving] 自動結清失敗:", (e as Error).message);
    }
  }
  return done;
}

/** 撤銷離職之後:集中扣的預支照原本每月的金額排回去 */
export async function respreadAdvances(l: Leaving, actor: { id: string; fullName: string | null }): Promise<void> {
  const ids = (l.settled?.advances ?? []).map((a) => a.id);
  if (ids.length === 0) return;
  const db = createServiceClient();
  const [{ data: requests }, deductions] = await Promise.all([
    db.from("hr_requests").select("id, per, amount").in("id", ids),
    loadDeductions(ids),
  ]);
  for (const r of requests ?? []) {
    const rows = deductions.get(r.id as string) ?? [];
    const open = rows.filter((d) => !d.locked);
    const left = leftToDeduct(rows);
    if (left === 0) continue;
    const plan = advancePlan(left, Number(r.per ?? r.amount), open[0].month);
    const notes = planNotes(plan, rows.length - open.length);
    const log: MoveLog = {
      month: open[0].month,
      from: open[0].amount,
      to: plan[0].amount,
      reason: "撤銷離職，照原本每月的金額扣",
      on: todayLocalDate(),
      by: actor.fullName ?? "",
    };
    const { error } = await db.rpc("move_hr_deduction", {
      p_id: r.id,
      p_actor: actor.id,
      p_left: left,
      p_rows: plan.map((p, i) => ({ ...p, note: notes[i] })),
      p_due: 0,
      p_log: [log],
    });
    if (error) console.error("[leaving] 預支重排失敗:", error.message);
  }
}
