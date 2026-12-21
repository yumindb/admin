import Link from "next/link";
import { redirect } from "next/navigation";
import { tryGetActor } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { NextStepHint } from "@/components/next-step-hint";
import { links } from "@/lib/links";
import { hasPayrollAccess } from "@/lib/payroll/access";
import { ROSTER_GROUP_LABEL, type RosterGroup } from "@/lib/payroll/attendance-days";
import type { Slip } from "@/lib/payroll/month-close";
import { listClosedMonths, loadClosedSlips } from "@/lib/payroll/month-close-data";
import { formatNTD } from "@/lib/payroll/pay-profiles";
import { loadMyAttendance } from "@/lib/payroll/payslip-data";
import { isMonthKey } from "@/lib/payroll/work-hours-data";
import { PayslipView } from "../../payslip/payslip-view";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ month?: string; user?: string }>;

const GROUPS: RosterGroup[] = ["site", "office"];

/**
 * 薪資單(每月薪資的第 3 步):已結算的月份,每個人的薪資單。
 *
 * 跟員工自己在「我的薪資單」看到的是同一張(同一個元件、同一份鎖定時的快照),
 * 所以會計在這裡看到什麼,員工就看到什麼。還沒鎖定的月份不列 — 試算中的數字在月結頁看。
 */
export default async function PayrollSlipsPage({ searchParams }: { searchParams: SearchParams }) {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  if (actor.role !== "office_staff" && actor.role !== "owner") redirect("/");

  const heading = (
    <header className="mb-5">
      <h1 className="text-2xl font-semibold tracking-wide text-primary md:text-3xl">薪資單</h1>
      <p className="mt-1.5 text-sm text-muted-foreground">月結鎖定後才會出現，員工登入看到的也是這一張。</p>
    </header>
  );

  if (!(await hasPayrollAccess(actor))) {
    return (
      <div className="mx-auto max-w-7xl">
        {heading}
        <NextStepHint tone="muted">
          這一頁都是薪資金額。要由核定人在帳號管理頁把你的帳號勾成「可處理薪資」才看得到。
        </NextStepHint>
      </div>
    );
  }

  const sp = await searchParams;
  const supabase = await createClient();
  const months = await listClosedMonths(supabase);

  if (months.length === 0) {
    return (
      <div className="mx-auto max-w-7xl">
        {heading}
        <NextStepHint title="還沒有已結算的月份">
          先到
          <Link href="/payroll/close" className="mx-0.5 text-primary underline underline-offset-4 hover:text-accent">
            月結
          </Link>
          確認數字、按「確認鎖定」，每個人的薪資單就會出現在這裡。
        </NextStepHint>
      </div>
    );
  }

  const wanted = isMonthKey(sp.month) ? months.find((m) => m.pay_month === sp.month) : undefined;
  const run = wanted ?? months[0];
  const month = run.pay_month;
  const slips = await loadClosedSlips(supabase, run.id);
  const slip = slips.find((s) => s.user_id === sp.user) ?? slips[0];
  const attendance = slip ? await loadMyAttendance(supabase, slip.user_id, month) : [];

  return (
    <div className="mx-auto max-w-7xl">
      {heading}

      {/* 指定的月份還沒結算 → 講清楚,不要默默換成別的月份 */}
      {isMonthKey(sp.month) && !wanted && (
        <NextStepHint tone="muted" className="mb-5">
          {monthLabel(sp.month)}還沒結算，先列出最近結算的{monthLabel(month)}。
        </NextStepHint>
      )}

      <nav aria-label="選月份" className="-mx-4 mb-5 overflow-x-auto px-4 md:mx-0 md:px-0">
        <ul className="flex w-max gap-2">
          {months.map((m) => (
            <li key={m.pay_month}>
              <Link
                href={links.payrollSlips(m.pay_month, slip?.user_id)}
                aria-current={m.pay_month === month ? "true" : undefined}
                className={`inline-flex min-h-11 items-center rounded-full border px-4 text-sm tabular-nums transition-colors ${
                  m.pay_month === month
                    ? "border-primary bg-primary font-medium text-primary-foreground"
                    : "border-border bg-surface text-foreground hover:border-copper"
                }`}
              >
                {monthLabel(m.pay_month)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {!slip ? (
        <NextStepHint tone="warning" title="讀不到這個月的薪資單">
          重新整理一次；還是沒有的話，到月結頁看這個月是不是剛被重新開啟。
        </NextStepHint>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[17rem_minmax(0,1fr)]">
          <PeopleList month={month} slips={slips} current={slip.user_id} />
          <PayslipView month={month} slip={slip} closedAt={run.closed_at ?? ""} attendance={attendance} />
        </div>
      )}
    </div>
  );
}

/** 左邊的名單:電腦直排,手機橫滑(一次看一個人,不用捲過整份名單才看得到薪資單) */
function PeopleList({ month, slips, current }: { month: string; slips: Slip[]; current: string }) {
  return (
    <nav aria-label="選員工" className="-mx-4 overflow-x-auto px-4 lg:mx-0 lg:overflow-visible lg:px-0">
      <div className="flex w-max gap-2 lg:block lg:w-auto lg:overflow-hidden lg:rounded-md lg:border lg:border-border lg:bg-card">
        {GROUPS.map((g) => {
          const list = slips.filter((s) => s.group === g);
          if (list.length === 0) return null;
          return (
            <div key={g} className="contents lg:block">
              <p className="hidden border-b border-divider bg-surface px-4 py-1.5 text-xs font-semibold tracking-wider text-primary lg:block">
                {ROSTER_GROUP_LABEL[g]}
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

/** 2026-11 → 「11 月」;不是今年的帶年份 */
function monthLabel(month: string): string {
  const [y, m] = month.split("-");
  const thisYear = new Date().toLocaleString("en-CA", { timeZone: "Asia/Taipei", year: "numeric" });
  return y === thisYear ? `${Number(m)} 月` : `${y} 年 ${Number(m)} 月`;
}
