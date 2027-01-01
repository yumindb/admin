import Link from "next/link";
import { ChevronLeft, ChevronRight, HeartPulse } from "lucide-react";
import { NextStepHint } from "@/components/next-step-hint";
import { loadPunchEnabled } from "@/lib/attendance/settings";
import { todayLocalDate } from "@/lib/daily-log";
import { loadDayCheck, loadSiteWork, type DayCheckView } from "@/lib/day-check/data";
import type { Checker } from "@/lib/day-check/rules";
import { dayLabel } from "@/lib/leaves/rules";
import { links } from "@/lib/links";
import { canSeeFirstAid } from "@/lib/onboarding/access";
import { shiftMonth } from "@/lib/payroll/pay-items";
import { addDays, isIsoDate } from "@/lib/payroll/schedule";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { PLAN_MONTHS_AHEAD, nextMonth } from "@/lib/payroll/shift-plan";
import { isMonthKey, monthRange } from "@/lib/payroll/work-hours-data";
import { requirePage } from "@/lib/perms/page";
import { loadPlanList } from "@/lib/shift-plan/data";
import { createServiceClient } from "@/lib/supabase/server";
import { DayBoard } from "./day-board";
import { DatePick } from "./date-pick";
import { PlanListView } from "./plan-list";
import { TodoList } from "./todo-list";

export const dynamic = "force-dynamic";

const step =
  "inline-flex size-11 items-center justify-center rounded-md border border-border bg-white text-muted-foreground hover:border-copper hover:text-foreground";

/** 出工核對:主管每天看打卡與回報對不對,按確認才記成出勤;另外兩頁是日薪人員的每月班表、各案場的工數 */
export default async function DayCheckPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; date?: string; month?: string }>;
}) {
  const { actor, perms, opens } = await requirePage("/day-check");
  const q = await searchParams;
  const today = todayLocalDate();
  // 領班(登記成直屬主管的現場人員)只看自己帶的人;全公司的工數給主任以上
  const canSites = actor.role !== "field_assistant";
  const sites = canSites && q.view === "sites";
  const selfPlan = (await loadPayrollSettings(createServiceClient())).day_off.self_plan;
  const plans = selfPlan && q.view === "plans";
  const me: Checker = { id: actor.id, role: actor.role, rollCall: perms.has("mod.payroll-attendance") };
  const date = isIsoDate(q.date) && q.date <= today ? q.date : today;
  const month = isMonthKey(q.month) ? q.month : date.slice(0, 7);
  const thisMonth = today.slice(0, 7);
  const lastPlan = nextMonth(thisMonth, PLAN_MONTHS_AHEAD);
  // 班表看的是接下來的月份,沒指定 = 下個月
  const planMonth = isMonthKey(q.month) && q.month >= thisMonth && q.month <= lastPlan ? q.month : nextMonth(thisMonth);
  const tabs = [
    { label: "每天核對", href: links.dayCheck(), on: !sites && !plans, show: true },
    { label: "每月班表", href: links.planList(nextMonth(thisMonth)), on: plans, show: selfPlan },
    { label: "各案場工數", href: links.siteWork(plans ? thisMonth : month), on: sites, show: canSites },
  ].filter((t) => t.show);

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">出工核對</h1>
        {(await canSeeFirstAid(actor)) && (
          <Link
            href="/day-check/first-aid"
            className="inline-flex h-11 items-center gap-2 rounded-md border border-border bg-card px-5 text-sm text-destructive hover:border-destructive"
          >
            <HeartPulse className="size-5" aria-hidden />
            急救資料
          </Link>
        )}
      </div>
      <nav hidden={tabs.length < 2} className="mb-6 flex gap-1 overflow-x-auto border-b border-border [&[hidden]]:hidden" aria-label="出工核對的分頁">
        {tabs.map((t) => (
          <Link
            key={t.label}
            href={t.href}
            aria-current={t.on ? "page" : undefined}
            className={`inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-4 text-sm ${
              t.on ? "border-accent font-semibold text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {sites ? (
        <SiteWork month={month} thisMonth={thisMonth} />
      ) : plans ? (
        <PlanListView list={await loadPlanList(me, planMonth)} />
      ) : (
        <Daily
          view={await loadDayCheck(me, date)}
          punchOn={await loadPunchEnabled()}
          openReports={opens("/field-reports/[id]")}
        />
      )}
    </div>
  );
}

function Daily({ view, punchOn, openReports }: { view: DayCheckView; punchOn: boolean; openReports: boolean }) {
  const { date, today } = view;
  return (
    <div>
      {!punchOn && (
        <NextStepHint tone="muted" title="打卡功能現在是關的" className="mb-5">
          沒有打卡可以核對，出勤請會計在「出勤登記」點名。
        </NextStepHint>
      )}
      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex items-center gap-2">
          <Link href={links.dayCheck(addDays(date, -1))} className={step} aria-label="前一天">
            <ChevronLeft className="size-5" aria-hidden />
          </Link>
          <DatePick key={date} date={date} max={today} label={date === today ? `今天 ${dayLabel(date)}` : dayLabel(date)} />
          {date < today ? (
            <Link href={links.dayCheck(addDays(date, 1))} className={step} aria-label="後一天">
              <ChevronRight className="size-5" aria-hidden />
            </Link>
          ) : (
            <span className={`${step} pointer-events-none opacity-40`} aria-hidden>
              <ChevronRight className="size-5" />
            </span>
          )}
        </div>
        {view.waiting.some((w) => w.date !== date) && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">還沒確認</span>
            {view.waiting
              .filter((w) => w.date !== date)
              .map((w) => (
                <Link
                  key={w.date}
                  href={links.dayCheck(w.date)}
                  className="inline-flex min-h-11 items-center rounded-full border border-warning-line bg-warning-soft px-3 tabular-nums text-warning hover:border-copper"
                >
                  {dayLabel(w.date)} {w.count} 人
                </Link>
              ))}
          </div>
        )}
      </div>

      {view.locked && (
        <NextStepHint tone="muted" title={`${Number(date.slice(5, 7))} 月的薪資已經結算鎖定`} className="mb-5">
          這天只能看，不能再確認。
        </NextStepHint>
      )}

      <div className="space-y-8">
        <TodoList alerts={view.alerts} requests={view.requests} plans={view.plans} changes={view.changes} date={date} />
        <DayBoard key={date} date={date} rows={view.rows} locked={view.locked} openReports={openReports} />
        {view.away.length > 0 && (
          <section>
            <h2 className="mb-3 text-lg font-semibold text-primary">這天的請假、加班</h2>
            <ul className="divide-y divide-divider rounded-md border border-border bg-card">
              {view.away.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                  <span className="min-w-24 font-medium text-foreground">{a.name}</span>
                  <span className="text-foreground">{a.text}</span>
                  {a.pending && <span className="text-sm text-warning">簽核中</span>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

const num = (n: number) => (Math.round(n * 10) / 10).toLocaleString("zh-TW");

async function SiteWork({ month, thisMonth }: { month: string; thisMonth: string }) {
  const { from, to } = monthRange(month);
  const work = await loadSiteWork(from, to);
  const next = shiftMonth(month, 1);
  return (
    <div>
      <div className="mb-5 flex items-center gap-3">
        <Link href={links.siteWork(shiftMonth(month, -1))} className={step} aria-label="上個月">
          <ChevronLeft className="size-5" aria-hidden />
        </Link>
        <p className="min-w-32 text-center text-lg font-semibold text-primary">
          {month.slice(0, 4)} 年 {Number(month.slice(5))} 月
        </p>
        {month < thisMonth ? (
          <Link href={links.siteWork(next)} className={step} aria-label="下個月">
            <ChevronRight className="size-5" aria-hidden />
          </Link>
        ) : (
          <span className={`${step} pointer-events-none opacity-40`} aria-hidden>
            <ChevronRight className="size-5" />
          </span>
        )}
      </div>
      {work.sites.length === 0 ? (
        <p className="rounded-md border border-border bg-card px-4 py-10 text-center text-muted-foreground">這個月還沒有出勤紀錄</p>
      ) : (
        <div className="overflow-hidden rounded-md border border-border bg-card">
          <div className="hidden grid-cols-[minmax(0,1.2fr)_6rem_7rem_minmax(0,2fr)] gap-4 border-b border-border bg-surface px-4 py-2.5 text-sm text-muted-foreground md:grid">
            <span>案場</span>
            <span className="text-right">工數</span>
            <span className="text-right">加班小時</span>
            <span>誰去了幾天</span>
          </div>
          <ul className="divide-y divide-divider">
            {work.sites.map((s) => (
              <li key={s.key} className="grid gap-x-4 gap-y-1 px-4 py-3 md:grid-cols-[minmax(0,1.2fr)_6rem_7rem_minmax(0,2fr)]">
                <span className="break-words font-medium text-primary">{s.label}</span>
                <span className="tabular-nums md:text-right">
                  <span className="text-lg font-semibold">{num(s.days)}</span>
                  <span className="ml-1 text-sm text-muted-foreground md:hidden">工</span>
                </span>
                <span className="tabular-nums text-foreground md:text-right">
                  <span className="mr-1 text-sm text-muted-foreground md:hidden">加班</span>
                  {s.ot > 0 ? num(s.ot) : "—"}
                  {s.ot > 0 && <span className="ml-1 text-sm text-muted-foreground md:hidden">小時</span>}
                </span>
                <span className="text-sm leading-relaxed text-muted-foreground">
                  {s.people.map((p) => `${p.name} ${num(p.days)}`).join("、")}
                </span>
              </li>
            ))}
          </ul>
          <div className="grid gap-x-4 border-t border-border bg-surface px-4 py-3 font-semibold text-primary md:grid-cols-[minmax(0,1.2fr)_6rem_7rem_minmax(0,2fr)]">
            <span>合計</span>
            <span className="tabular-nums md:text-right">{num(work.days)}<span className="ml-1 text-sm font-normal md:hidden">工</span></span>
            <span className="tabular-nums md:text-right">{num(work.ot)}<span className="ml-1 text-sm font-normal md:hidden">小時加班</span></span>
          </div>
        </div>
      )}
      <p className="mt-3 text-sm text-muted-foreground">一天跑好幾個地方的，照打卡時間分。</p>
    </div>
  );
}
