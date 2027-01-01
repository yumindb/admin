import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { requirePage } from "@/lib/perms/page";
import { createServiceClient } from "@/lib/supabase/server";
import { NextStepHint } from "@/components/next-step-hint";
import { PrintButton } from "@/components/print-button";
import { todayLocalDate } from "@/lib/daily-log";
import { links } from "@/lib/links";
import { PAY_GROUPS, PAY_GROUP_LABEL } from "@/lib/payroll/attendance-days";
import { groupByCompany, runTotals, type Slip } from "@/lib/payroll/month-close";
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
 * 每月薪資總表:一個月所有人一張表;點名字(?user=)看那個人的薪資單。都可以列印。
 * 看得到的人:薪資金額權限,或登記的會計、協理(payroll.totals)。資料用 service role 讀,權限先由 requirePage 擋。
 *
 * 薪資單跟員工自己在「我的薪資單」看到的是同一張(同一個元件)。
 *   已鎖定 → 讀鎖定時的快照,員工也看得到。
 *   還沒鎖 → 用現在的出勤與加減項試算,標「預覽」;員工看不到(/payslip 只讀快照)。
 */
export default async function PayrollSlipsPage({ searchParams }: { searchParams: SearchParams }) {
  await requirePage("/payroll/slips");

  const sp = await searchParams;
  const db = createServiceClient();
  const today = todayLocalDate();
  const thisMonth = today.slice(0, 7);
  const month =
    isMonthKey(sp.month) && sp.month <= thisMonth
      ? sp.month
      : ((await latestClosedMonth(db)) ?? shiftMonth(thisMonth, -1));

  const [{ run }, settings] = await Promise.all([loadPayRun(db, month), loadPayrollSettings(db)]);
  const closed = run?.status === "closed";
  const slips = closed ? await loadClosedSlips(db, run.id) : (await loadLiveSlips(db, month, today)).slips;
  const slip = slips.find((s) => s.user_id === sp.user);
  const attendance = slip ? await loadMyAttendance(db, slip.user_id, month) : [];

  return (
    <div className="mx-auto max-w-7xl">
      {slip && (
        <Link
          href={links.payrollSlips(month)}
          className="inline-flex min-h-11 items-center gap-1 text-sm text-accent underline-offset-4 hover:underline print:hidden"
        >
          <ChevronLeft className="size-4" /> 每月薪資總表
        </Link>
      )}
      <header className={`mb-5 flex flex-wrap items-center justify-between gap-3 ${slip ? "print:hidden" : ""}`}>
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">
          {slip ? "薪資單" : "每月薪資總表"}
          <span className="hidden text-lg print:ml-3 print:inline">
            {Number(month.slice(0, 4))} 年 {Number(month.slice(5))} 月{closed ? "" : "（試算）"}
          </span>
        </h1>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <MonthStepper month={month} thisMonth={thisMonth} userId={slip?.user_id} />
          {slips.length > 0 && <PrintButton />}
        </div>
      </header>

      {!closed && slips.length > 0 && (
        <p className="mb-5 rounded-md border border-border border-l-4 border-l-copper bg-card px-4 py-2.5 text-sm print:hidden">
          這是預覽。{Number(month.slice(5))} 月鎖定之後，員工才看得到自己的薪資單。
        </p>
      )}

      {slips.length === 0 ? (
        <NextStepHint title="這個月沒有薪資資料">
          還沒有人設定薪制，或這個月沒有要算薪水的人。薪制在「人員管理」設定。
        </NextStepHint>
      ) : !slip ? (
        <MonthTable month={month} slips={slips} />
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

const money = (n: number) => (n < 0 ? `−${formatNTD(-n)}` : formatNTD(n));

/** 一個月所有人:各公司要發多少,下面日薪、月薪各一段 */
function MonthTable({ month, slips }: { month: string; slips: Slip[] }) {
  const all = runTotals(slips);
  const companies = groupByCompany(slips);
  const hasExtra = all.extra !== 0;
  const cell = "whitespace-nowrap px-3 py-2.5 text-right tabular-nums";
  const sums = (t: typeof all) => [t.base, t.ot, ...(hasExtra ? [t.extra] : []), t.add, -t.deduct, -t.insurance];
  // 手機只留姓名、本薪、實領,其餘點名字進薪資單看
  const wide = "hidden sm:table-cell print:table-cell";
  const heads = ["本薪", "加班費", ...(hasExtra ? ["獎金與假日補給"] : []), "加項", "扣項", "勞健保"];
  const numbers = (t: typeof all, cls = "") => (
    <>
      {sums(t).map((n, i) => (
        <td key={heads[i]} className={`${cell} ${cls} ${i > 0 ? wide : ""}`}>
          {n === 0 ? "—" : money(n)}
        </td>
      ))}
      <td className={`${cell} text-base font-semibold ${t.net < 0 ? "text-destructive" : cls || "text-primary"}`}>{money(t.net)}</td>
    </>
  );
  return (
    <div className="space-y-6">
      <section aria-label="各公司要發多少" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {companies.map((c) => (
          <div key={c.company ?? "none"} className="rounded-lg border border-border bg-card px-4 py-3">
            <p className="text-sm text-muted-foreground">
              {c.company ?? "沒填公司"}・{c.slips.length} 人
            </p>
            <p className="mt-0.5 text-xl font-semibold tabular-nums text-primary">{money(runTotals(c.slips).net)}</p>
          </div>
        ))}
      </section>
      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full text-sm sm:min-w-[820px] print:min-w-0 print:text-xs">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="sticky left-0 bg-card px-4 py-2.5 text-left font-medium">姓名</th>
              {companies.length > 1 && <th className={`px-3 py-2.5 text-left font-medium ${wide}`}>公司</th>}
              {heads.map((h, i) => (
                <th key={h} className={`whitespace-nowrap px-3 py-2.5 text-right font-medium ${i > 0 ? wide : ""}`}>
                  {h}
                </th>
              ))}
              <th className="px-3 py-2.5 text-right font-medium">實領</th>
            </tr>
          </thead>
          {PAY_GROUPS.map((g) => {
            const list = slips.filter((s) => s.employment_type === g);
            if (list.length === 0) return null;
            return (
              <tbody key={g}>
                {list.map((s) => (
                  <tr key={s.user_id} className="border-t border-divider">
                    <th scope="row" className="sticky left-0 whitespace-nowrap bg-card px-4 text-left font-medium">
                      <Link
                        href={links.payrollSlips(month, s.user_id)}
                        className="inline-flex min-h-11 items-center text-primary underline-offset-4 hover:text-accent hover:underline"
                      >
                        {s.name}
                      </Link>
                    </th>
                    {companies.length > 1 && <td className={`whitespace-nowrap px-3 text-muted-foreground ${wide}`}>{s.company ?? "沒填"}</td>}
                    {numbers(runTotals([s]))}
                  </tr>
                ))}
                <tr className="border-t border-border bg-surface">
                  <th scope="row" className="sticky left-0 whitespace-nowrap bg-surface px-4 py-2.5 text-left font-semibold text-primary">
                    {PAY_GROUP_LABEL[g]}小計
                    <span className="ml-2 font-normal text-muted-foreground">{list.length} 人</span>
                  </th>
                  {companies.length > 1 && <td className={wide} />}
                  {numbers(runTotals(list))}
                </tr>
              </tbody>
            );
          })}
          <tfoot>
            <tr className="bg-primary text-primary-foreground print:border-t-2 print:border-primary print:text-primary">
              <th scope="row" className="sticky left-0 whitespace-nowrap bg-primary px-4 py-3 text-left font-semibold">
                總計<span className="ml-2 font-normal">{slips.length} 人</span>
              </th>
              {companies.length > 1 && <td className={wide} />}
              {numbers(all, "text-primary-foreground print:text-primary")}
            </tr>
          </tfoot>
        </table>
      </div>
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
