import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { tryGetActor } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { NextStepHint } from "@/components/next-step-hint";
import { PrintButton } from "@/components/print-button";
import { todayLocalDate } from "@/lib/daily-log";
import { links } from "@/lib/links";
import { hasPayrollAccess } from "@/lib/payroll/access";
import { PAY_GROUPS, PAY_GROUP_LABEL } from "@/lib/payroll/attendance-days";
import type { Slip } from "@/lib/payroll/month-close";
import { latestClosedMonth, loadClosedSlips, loadLiveSlips, loadPayRun } from "@/lib/payroll/month-close-data";
import { shiftMonth } from "@/lib/payroll/pay-items";
import { formatNTD } from "@/lib/payroll/pay-profiles";
import { loadMyAttendance } from "@/lib/payroll/payslip-data";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { isMonthKey } from "@/lib/payroll/work-hours-data";
import { PayslipView } from "../../payslip/payslip-view";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ month?: string; user?: string }>;

/**
 * 薪資單:一個月、每個人的那一張,可以列印。
 *
 * 跟員工自己在「我的薪資單」看到的是同一張(同一個元件)。
 *   已鎖定 → 讀鎖定時的快照,員工也看得到。
 *   還沒鎖 → 用現在的出勤與加減項試算,標「預覽」;員工看不到(/payslip 只讀快照)。
 */
export default async function PayrollSlipsPage({ searchParams }: { searchParams: SearchParams }) {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  if (actor.role !== "office_staff" && actor.role !== "owner") redirect("/");

  const title = <h1 className="text-2xl font-semibold tracking-wide text-primary md:text-3xl">薪資單</h1>;

  if (!(await hasPayrollAccess(actor))) {
    return (
      <div className="mx-auto max-w-7xl">
        <header className="mb-5">{title}</header>
        <NextStepHint tone="muted">
          這一頁都是薪資金額。要由核定人在帳號管理頁把你的帳號勾成「可處理薪資」才看得到。
        </NextStepHint>
      </div>
    );
  }

  const sp = await searchParams;
  const supabase = await createClient();
  const today = todayLocalDate();
  const thisMonth = today.slice(0, 7);
  const month =
    isMonthKey(sp.month) && sp.month <= thisMonth
      ? sp.month
      : ((await latestClosedMonth(supabase)) ?? shiftMonth(thisMonth, -1));

  const [{ run }, settings] = await Promise.all([loadPayRun(supabase, month), loadPayrollSettings(supabase)]);
  const closed = run?.status === "closed";
  const slips = closed ? await loadClosedSlips(supabase, run.id) : (await loadLiveSlips(supabase, month, today)).slips;
  const slip = slips.find((s) => s.user_id === sp.user) ?? slips[0];
  const attendance = slip ? await loadMyAttendance(supabase, slip.user_id, month) : [];

  return (
    <div className="mx-auto max-w-7xl">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3 print:hidden">
        {title}
        <div className="flex flex-wrap items-center gap-2">
          <MonthStepper month={month} thisMonth={thisMonth} userId={slip?.user_id} />
          {slip && <PrintButton />}
        </div>
      </header>

      {!closed && slip && (
        <p className="mb-5 rounded-md border border-border border-l-4 border-l-copper bg-card px-4 py-2.5 text-sm print:hidden">
          這是預覽。{Number(month.slice(5))} 月鎖定之後，員工才看得到自己的這一張。
        </p>
      )}

      {!slip ? (
        <NextStepHint title="這個月沒有薪資單">
          還沒有人設定薪制，或這個月沒有要算薪水的人。薪制在「人員管理」設定。
        </NextStepHint>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[17rem_minmax(0,1fr)] print:block">
          <PeopleList month={month} slips={slips} current={slip.user_id} />
          <PayslipView
            month={month}
            slip={slip}
            closedAt={closed ? run.closed_at : null}
            payday={settings.payday.day_of_month}
            attendance={attendance}
          />
        </div>
      )}
    </div>
  );
}

/** ‹ 2026 年 10 月 ›;換月份時停在同一個人 */
function MonthStepper({ month, thisMonth, userId }: { month: string; thisMonth: string; userId?: string }) {
  const [y, m] = month.split("-").map(Number);
  const arrow = "flex h-full w-11 items-center justify-center text-muted-foreground";
  return (
    <nav aria-label="選月份" className="inline-flex h-11 items-center rounded-md border border-border bg-card">
      <Link href={links.payrollSlips(shiftMonth(month, -1), userId)} aria-label="上個月" className={`${arrow} hover:text-accent`}>
        <ChevronLeft className="size-4" />
      </Link>
      <span className="min-w-[6.5rem] px-1 text-center text-sm font-medium text-primary">
        {y} 年 {m} 月
      </span>
      {month < thisMonth ? (
        <Link href={links.payrollSlips(shiftMonth(month, 1), userId)} aria-label="下個月" className={`${arrow} hover:text-accent`}>
          <ChevronRight className="size-4" />
        </Link>
      ) : (
        <span aria-hidden className={`${arrow} opacity-30`}>
          <ChevronRight className="size-4" />
        </span>
      )}
    </nav>
  );
}

/** 左邊的名單:電腦直排,手機橫滑(一次看一個人,不用捲過整份名單才看得到薪資單) */
function PeopleList({ month, slips, current }: { month: string; slips: Slip[]; current: string }) {
  return (
    <nav aria-label="選員工" className="-mx-4 overflow-x-auto px-4 lg:mx-0 lg:overflow-visible lg:px-0 print:hidden">
      <div className="flex w-max gap-2 lg:block lg:w-auto lg:overflow-hidden lg:rounded-md lg:border lg:border-border lg:bg-card">
        {PAY_GROUPS.map((g) => {
          const list = slips.filter((s) => s.employment_type === g);
          if (list.length === 0) return null;
          return (
            <div key={g} className="contents lg:block">
              <p className="hidden border-b border-divider bg-surface px-4 py-1.5 text-xs font-semibold tracking-wider text-primary lg:block">
                {PAY_GROUP_LABEL[g]}
                <span className="ml-2 font-normal text-muted-foreground">{list.length} 人</span>
              </p>
              <ul className="contents lg:block lg:divide-y lg:divide-divider">
                {list.map((s) => {
                  const active = s.user_id === current;
                  return (
                    <li key={s.user_id}>
                      <Link
                        href={links.payrollSlips(month, s.user_id)}
                        scroll={false}
                        aria-current={active ? "true" : undefined}
                        className={`flex min-h-11 items-center justify-between gap-3 whitespace-nowrap rounded-md border px-3 text-sm transition-colors lg:rounded-none lg:border-0 lg:border-l-2 lg:px-4 ${
                          active
                            ? "border-copper bg-surface font-medium text-primary"
                            : "border-border bg-card text-foreground hover:bg-surface lg:border-l-transparent"
                        }`}
                      >
                        <span className="truncate">{s.name}</span>
                        <span className={`tabular-nums ${s.net_pay < 0 ? "text-destructive" : "text-muted-foreground"}`}>
                          {s.net_pay < 0 ? `−${formatNTD(-s.net_pay)}` : formatNTD(s.net_pay)}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </nav>
  );
}
