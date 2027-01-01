import Link from "next/link";
import { MonthSteps } from "@/components/shift-plan/month-steps";
import { PlanBoard } from "@/components/shift-plan/plan-board";
import { todayLocalDate } from "@/lib/daily-log";
import { links } from "@/lib/links";
import { PLAN_MONTHS_AHEAD, nextMonth } from "@/lib/payroll/shift-plan";
import { isMonthKey } from "@/lib/payroll/work-hours-data";
import { requirePage } from "@/lib/perms/page";
import { loadPlanDetail, plansOwnShifts } from "@/lib/shift-plan/data";

export const dynamic = "force-dynamic";

/** 日薪人員自己排一個月的班;送出後主管確認才算數,確認後在這裡提出改班 */
export default async function MyPlanPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const { actor } = await requirePage("/attendance/plan");
  const q = await searchParams;
  const first = todayLocalDate().slice(0, 7);
  const last = nextMonth(first, PLAN_MONTHS_AHEAD);
  // 沒指定 = 下個月:這個月的早就該排好了
  const month = isMonthKey(q.month) && q.month >= first && q.month <= last ? q.month : nextMonth(first);
  const mine = await plansOwnShifts(actor.id, month);
  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href="/attendance" className="hover:text-accent">
          打卡
        </Link>
        <span className="mx-1.5">／</span>
        <span>每月班表</span>
      </nav>
      <h1 className="mb-4 text-2xl font-semibold text-primary md:text-3xl">每月班表</h1>
      {mine ? (
        <>
          <MonthSteps month={month} first={first} last={last} href={links.myPlan} />
          <Board userId={actor.id} month={month} />
        </>
      ) : (
        <p className="rounded-md border border-border bg-card px-5 py-10 text-center text-foreground">你不用自己排班。月薪人員照公司行事曆上班，其他人由辦公室排。</p>
      )}
    </div>
  );
}

async function Board({ userId, month }: { userId: string; month: string }) {
  const plan = await loadPlanDetail(userId, month);
  // 狀態變了(送出、退回、確認)要重新開始,不留畫面上選到一半的
  return <PlanBoard key={`${month}|${plan.status}|${plan.returned ?? ""}`} plan={plan} />;
}
