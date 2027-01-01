import Link from "next/link";
import { requirePage } from "@/lib/perms/page";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { todayLocalDate } from "@/lib/daily-log";
import { isMonthKey, monthRange } from "@/lib/payroll/work-hours-data";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { isOnMonthRoster } from "@/lib/payroll/attendance-days";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { isInsuranceMode, type EmployeeInsurance } from "@/lib/payroll/insurance";
import { isPayItemKind, type MonthPayItem, type PayItem, type RecurringPayItem } from "@/lib/payroll/pay-items";
import { isMonthClosed, loadInsuredRows } from "@/lib/payroll/month-close-data";
import { insuredCompanyOn } from "@/lib/payroll/insured";
import { loadLateMonth } from "@/lib/payroll/late-data";
import { settleOverdueComp } from "@/lib/overtime/settle";
import { closeDueLeavings } from "@/lib/leaving/settle";
import { NextStepHint } from "@/components/next-step-hint";
import { ItemsBoard, type ItemsPerson } from "./items-board";
import { LateCard } from "./late-card";
import { links } from "@/lib/links";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ month?: string }>;

/**
 * 加減項與勞健保(每月三步驟的第 2 步):每個人這個月除了本薪以外要加什麼、扣什麼。
 * 都是金額 → 要有「薪資金額」(payroll.money)。
 * 名單沿用出勤登記的名單(payroll.roster)。
 */
export default async function PayItemsPage({ searchParams }: { searchParams: SearchParams }) {
  await requirePage("/payroll/items");

  const sp = await searchParams;
  const today = todayLocalDate();
  const month = isMonthKey(sp.month) ? sp.month : today.slice(0, 7);
  const { from, to } = monthRange(month);

  await closeDueLeavings(); // 最後上班日過了的離職先結清
  await settleOverdueComp(); // 過期的補休先改發,這一頁才看得到那一筆
  const supabase = await createClient();
  const [settings, monthLocked, employeesRes, payRes, itemsRes, recurringRes, monthRes, insuranceRes, workedRes, insured] = await Promise.all([
    loadPayrollSettings(createServiceClient()),
    isMonthClosed(supabase, month),
    supabase.from("employees").select("id, full_name, role, is_active, company").order("full_name"),
    supabase
      .from("employee_pay_profiles")
      .select("id, user_id, employment_type, amount, effective_from, note, created_by, created_at"),
    supabase.from("pay_items").select("id, name, kind, sort_order, is_active").order("sort_order"),
    supabase.from("employee_pay_items").select("id, user_id, item_id, amount, note").limit(2000),
    supabase
      .from("pay_month_items")
      .select("id, user_id, item_id, amount, note, pay_month, request_id")
      .eq("pay_month", month)
      .order("created_at")
      .limit(2000),
    supabase.from("employee_insurance").select("user_id, mode, insured_salary, dependents, fixed_amount, note").limit(2000),
    // 離職的員工這個月有出勤才列(月中離職);只看離職的人,資料量很小
    supabase
      .from("attendance_days")
      .select("user_id, employees!attendance_days_user_id_fkey!inner(is_active)")
      .eq("employees.is_active", false)
      .gte("work_date", from)
      .lte("work_date", to)
      .or("days.gt.0,ot_hours.gt.0")
      .limit(1000),
    loadInsuredRows(),
  ]);
  // 遲到讀不到不擋整頁
  const late = await loadLateMonth(month, settings).catch((e: Error) => {
    console.error("[payroll-items] 讀遲到失敗:", e.message);
    return [];
  });

  const tableMissing = !!(employeesRes.error || itemsRes.error || recurringRes.error || monthRes.error || insuranceRes.error);

  const payByUser = new Map<string, PayProfile[]>();
  for (const p of (payRes.data ?? []) as PayProfile[]) {
    (payByUser.get(p.user_id) ?? payByUser.set(p.user_id, []).get(p.user_id)!).push(p);
  }

  const monthDataIds = new Set([...(workedRes.data ?? []), ...(monthRes.data ?? [])].map((r) => r.user_id as string));

  // 那個月最後一天生效的薪制(月中調薪的話,顯示調過的)
  const people: ItemsPerson[] = (employeesRes.data ?? [])
    .filter((p) =>
      isOnMonthRoster(
        { id: p.id as string, role: p.role as string, isActive: p.is_active !== false },
        settings.roster,
        monthDataIds.has(p.id as string),
      ),
    )
    .map((p) => {
      const pay = payProfileOn(payByUser.get(p.id as string) ?? [], to);
      const ownInsured = insured.filter((r) => r.employee_id === p.id);
      return {
        id: p.id as string,
        name: p.is_active === false ? `${p.full_name as string}（已離職）` : (p.full_name as string),
        pay: pay ? { type: pay.employment_type, amount: pay.amount } : null,
        insured: {
          now: insuredCompanyOn(ownInsured, to, (p.company as string | null) ?? null),
          history: ownInsured
            .map((r) => ({ from: r.from_on, company: r.company }))
            .sort((a, b) => b.from.localeCompare(a.from)),
        },
      };
    });

  const items: PayItem[] = (itemsRes.data ?? [])
    .filter((i) => isPayItemKind(i.kind))
    .map((i) => ({
      id: i.id as string,
      name: i.name as string,
      kind: i.kind as PayItem["kind"],
      sort_order: Number(i.sort_order) || 0,
      is_active: i.is_active !== false,
    }));

  const recurring: RecurringPayItem[] = (recurringRes.data ?? []).map((r) => ({
    id: r.id as string,
    user_id: r.user_id as string,
    item_id: r.item_id as string,
    amount: Number(r.amount) || 0,
    note: (r.note as string | null) ?? null,
  }));

  const monthItems: MonthPayItem[] = (monthRes.data ?? []).map((r) => ({
    id: r.id as string,
    user_id: r.user_id as string,
    item_id: r.item_id as string,
    amount: Number(r.amount) || 0,
    note: (r.note as string | null) ?? null,
    pay_month: r.pay_month as string,
    request_id: (r.request_id as string | null) ?? null,
  }));

  const insurance: EmployeeInsurance[] = (insuranceRes.data ?? [])
    .filter((r) => isInsuranceMode(r.mode))
    .map((r) => ({
      user_id: r.user_id as string,
      mode: r.mode as EmployeeInsurance["mode"],
      insured_salary: Number(r.insured_salary) || 0,
      dependents: Number(r.dependents) || 0,
      fixed_amount: Number(r.fixed_amount) || 0,
      note: (r.note as string | null) ?? null,
    }));

  return (
    <div className="mx-auto max-w-7xl">
      {tableMissing && (
        <NextStepHint tone="warning" title="薪資項目的資料表還沒建立" className="mb-5">
          資料庫還沒更新，現在看得到畫面但存不進去。先跟系統管理員說一聲。
        </NextStepHint>
      )}

      {monthLocked && (
        <NextStepHint tone="muted" title={`${Number(month.slice(5))} 月的薪資已經結算鎖定`} className="mb-5">
          這個月的單筆項目不能再改；每月固定項目和勞健保還是可以改，但只會影響還沒結算的月份。要改這個月，先到{" "}
          <Link href={links.payrollClose(month)} className="text-primary underline underline-offset-4 hover:text-accent">月結頁</Link>
          {" "}重新開啟。
        </NextStepHint>
      )}

      <ItemsBoard
        key={month}
        month={month}
        thisMonth={today.slice(0, 7)}
        people={people}
        items={items}
        recurring={recurring}
        monthItems={monthItems}
        insurance={insurance}
        rules={settings.insurance}
        readOnly={tableMissing}
        monthLocked={monthLocked}
        late={<LateCard month={month} people={late} rules={settings.late} locked={monthLocked || tableMissing} />}
      />
    </div>
  );
}
