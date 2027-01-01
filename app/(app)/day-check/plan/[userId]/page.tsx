import Link from "next/link";
import { notFound } from "next/navigation";
import { MonthSteps } from "@/components/shift-plan/month-steps";
import { PlanBoard } from "@/components/shift-plan/plan-board";
import { todayLocalDate } from "@/lib/daily-log";
import { loadCheckPeople } from "@/lib/day-check/data";
import { canConfirm, type Checker } from "@/lib/day-check/rules";
import { links } from "@/lib/links";
import { PLAN_MONTHS_AHEAD, nextMonth } from "@/lib/payroll/shift-plan";
import { isMonthKey } from "@/lib/payroll/work-hours-data";
import { requirePage } from "@/lib/perms/page";
import { loadPlanDetail } from "@/lib/shift-plan/data";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** 主管看一個人一個月的班表:確認、退回、提出改班 */
export default async function PersonPlanPage({
  params,
  searchParams,
}: {
  params: Promise<{ userId: string }>;
  searchParams: Promise<{ month?: string }>;
}) {
  const { actor, perms } = await requirePage("/day-check/plan/[userId]");
  const [{ userId }, q] = await Promise.all([params, searchParams]);
  if (!UUID.test(userId)) notFound();
  const me: Checker = { id: actor.id, role: actor.role, rollCall: perms.has("mod.payroll-attendance") };
  const [person] = await loadCheckPeople([userId]);
  const mine = !!person && canConfirm(me, person);
  if (!person || person.id === me.id || !(mine || me.rollCall)) notFound();

  const first = todayLocalDate().slice(0, 7);
  const last = nextMonth(first, PLAN_MONTHS_AHEAD);
  const month = isMonthKey(q.month) && q.month >= first && q.month <= last ? q.month : nextMonth(first);
  const plan = await loadPlanDetail(userId, month);
  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href={links.planList(month)} className="hover:text-accent">
          出工核對
        </Link>
        <span className="mx-1.5">／</span>
        <span>每月班表</span>
      </nav>
      <h1 className="mb-4 text-2xl font-semibold text-primary md:text-3xl">{person.name} 的班表</h1>
      <MonthSteps month={month} first={first} last={last} href={(m) => links.shiftPlan(userId, m)} />
      {plan.status === "open" ? (
        <p className="rounded-md border border-border bg-card px-5 py-10 text-center text-foreground">
          {plan.returned ? `已經退回，等本人改好再送。原因：${plan.returned}` : "本人還沒送出這個月的班表。"}
        </p>
      ) : (
        <PlanBoard key={`${month}|${plan.status}`} plan={plan} boss={person.name} canAct={mine} />
      )}
    </div>
  );
}
