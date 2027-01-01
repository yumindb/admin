import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { CompCard } from "@/app/(app)/overtime/ui";
import { todayLocalDate } from "@/lib/daily-log";
import {
  loadAnnualPeople,
  loadLeaveContext,
  loadLeaves,
  loadLeavesBetween,
  loadMyLeaves,
  loadWaitingLeaveIds,
  type AnnualPerson,
} from "@/lib/leaves/data";
import { leaveTitle, lengthText, num, periodText } from "@/lib/leaves/rules";
import { annualBalance } from "@/lib/leaving/annual";
import { links } from "@/lib/links";
import { monthRange } from "@/lib/payroll/work-hours-data";
import { shiftMonth } from "@/lib/payroll/pay-items";
import { requirePage } from "@/lib/perms/page";
import { AnnualCard, Empty, LATE_LABEL, LeaveCard, LeavePill, isLate } from "./ui";

export const dynamic = "force-dynamic";

type View = "mine" | "all" | "annual";

export default async function LeavesPage({ searchParams }: { searchParams: Promise<{ view?: string; month?: string }> }) {
  const { actor, perms, opens } = await requirePage("/leaves");
  const q = await searchParams;
  const seesAll = perms.has("leaves.all");
  const view: View = q.view === "all" || q.view === "annual" ? q.view : "mine";
  if (view !== "mine" && !seesAll) redirect("/leaves");
  const canApply = opens("/leaves/new");

  const tabs: { view: View; label: string; href: string }[] = [
    { view: "mine", label: canApply ? "我的" : "待我簽核", href: "/leaves" },
    { view: "all", label: "全部假單", href: "/leaves?view=all" },
    { view: "annual", label: "特休餘額", href: links.annualBalances() },
  ];

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">請假</h1>
        {canApply && (
          <Link
            href="/leaves/new"
            className="inline-flex h-12 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-accent-hover bg-accent px-5 text-base font-medium tracking-wider text-white shadow-sm transition-all duration-150 hover:bg-accent-hover active:scale-[0.97]"
          >
            <Plus className="size-5" strokeWidth={2.25} aria-hidden />
            <span>我要請假</span>
          </Link>
        )}
      </div>

      {seesAll && (
        <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-border" aria-label="請假的分頁">
          {tabs.map((t) => (
            <Link
              key={t.view}
              href={t.href}
              aria-current={view === t.view ? "page" : undefined}
              className={`inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-4 text-sm ${
                view === t.view
                  ? "border-accent font-semibold text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.label}
            </Link>
          ))}
        </nav>
      )}

      {view === "mine" && <MineView userId={actor.id} canApply={canApply} />}
      {view === "all" && <AllView month={q.month} />}
      {view === "annual" && <AnnualView />}
    </div>
  );
}

async function MineView({ userId, canApply }: { userId: string; canApply: boolean }) {
  const [waiting, mine, ctx] = await Promise.all([
    loadWaitingLeaveIds(userId).then(loadLeaves),
    canApply ? loadMyLeaves(userId) : { forms: [], missing: false },
    canApply ? loadLeaveContext(userId) : null,
  ]);
  if (mine.missing) return <Empty title="請假的資料表還沒更新" text="資料庫更新後就可以用" />;

  const waitingSection = (waiting.length > 0 || !canApply) && (
    <section className="mb-9">
      <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold text-primary">
        待我簽核
        {waiting.length > 0 && (
          <span
            aria-label={`待簽 ${waiting.length} 張`}
            className="inline-flex min-w-[2rem] items-center justify-center rounded-full bg-destructive px-2 py-0.5 text-sm font-semibold tabular-nums text-white"
          >
            {waiting.length}
          </span>
        )}
      </h2>
      {waiting.length === 0 ? (
        <Empty title="目前沒有等你簽的假單" />
      ) : (
        <ul className={`grid grid-cols-1 gap-3 ${canApply ? "" : "lg:grid-cols-2"}`}>
          {waiting.map((f) => (
            <li key={f.id}>
              <LeaveCard form={f} showName highlight />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
  if (!canApply) return waitingSection;

  const today = todayLocalDate();
  const annual = ctx?.rules.payType === "monthly" ? annualBalance({ ...ctx.rules.annual, on: today }) : null;
  const side = waiting.length > 0;
  return (
    <div className={side ? "lg:grid lg:grid-cols-2 lg:items-start lg:gap-10" : ""}>
      {waitingSection}
      <div className="space-y-6">
        {/* 日薪人員沒有補休,特休還沒導入 */}
        {ctx?.rules.payType === "monthly" && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <AnnualCard balance={annual} link={annual && annual.left > 0 ? <ApplyLink type="annual" label="請特休" /> : undefined} />
            {ctx.rules.comp && (
              <CompCard
                ledger={ctx.rules.comp}
                today={today}
                link={ctx.rules.comp.left >= 4 ? <ApplyLink type="comp" label="請補休" /> : undefined}
              />
            )}
          </div>
        )}
        <section>
          <h2 className="mb-3 text-lg font-semibold text-primary">我的假單</h2>
          {mine.forms.length === 0 ? (
            <Empty title="還沒有假單" text="要請假按「我要請假」" />
          ) : (
            <ul className={`grid grid-cols-1 gap-3 ${side ? "" : "lg:grid-cols-2"}`}>
              {mine.forms.map((f) => (
                <li key={f.id}>
                  <LeaveCard form={f} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function ApplyLink({ type, label }: { type: string; label: string }) {
  return (
    <Link
      href={`/leaves/new?type=${type}`}
      className="inline-flex h-11 items-center rounded-md border border-border bg-white px-5 text-sm text-foreground hover:border-accent"
    >
      {label}
    </Link>
  );
}

async function AllView({ month: raw }: { month?: string }) {
  const month = raw && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : todayLocalDate().slice(0, 7);
  const { from, to } = monthRange(month);
  const forms = await loadLeavesBetween(from, to);
  const live = forms.filter((f) => f.status === "pending" || f.status === "approved");
  const ended = forms.filter((f) => f.status === "rejected" || f.status === "cancelled");
  const navCls = "inline-flex size-11 items-center justify-center rounded-md border border-border bg-white hover:border-accent";
  return (
    <>
      <div className="mb-4 flex items-center gap-2">
        <Link href={links.leavesMonth(shiftMonth(month, -1))} aria-label="上個月" className={navCls}>
          <ChevronLeft className="size-5" aria-hidden />
        </Link>
        <span className="min-w-28 text-center text-base font-semibold tabular-nums text-primary">
          {month.slice(0, 4)} 年 {Number(month.slice(5))} 月
        </span>
        <Link href={links.leavesMonth(shiftMonth(month, 1))} aria-label="下個月" className={navCls}>
          <ChevronRight className="size-5" aria-hidden />
        </Link>
      </div>
      {live.length === 0 ? (
        <Empty title="這個月沒有人請假" />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {live.map((f) => (
            <li key={f.id}>
              <Link
                href={links.leave(f.id)}
                className="grid gap-x-6 gap-y-1 px-4 py-3 text-sm hover:bg-surface md:grid-cols-[10rem_minmax(0,14rem)_minmax(0,1fr)_auto] md:items-baseline"
              >
                <span className="text-base font-semibold text-primary">{f.applicant}</span>
                <span className="break-words text-foreground">{leaveTitle(f)}</span>
                <span className="tabular-nums text-foreground">
                  {periodText(f)}
                  <span className="ml-2 whitespace-nowrap text-muted-foreground">{lengthText({ ...f, type: f.leave_type })}</span>
                  {isLate(f) && <span className="ml-2 whitespace-nowrap text-xs font-medium text-warning-strong">{LATE_LABEL}</span>}
                </span>
                <span>
                  <LeavePill form={f} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {ended.length > 0 && (
        <details className="mt-5">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm text-muted-foreground hover:text-foreground">
            退回、取消的 {ended.length} 張
          </summary>
          <ul className="mt-2 grid grid-cols-1 gap-3 lg:grid-cols-2">
            {ended.map((f) => (
              <li key={f.id}>
                <LeaveCard form={f} showName />
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

const ymd = (d: string) => d.split("-").map(Number).join("/");

async function AnnualView() {
  const people = await loadAnnualPeople();
  if (people.length === 0) return <Empty title="沒有月薪人員" text="日薪人員的特休還沒導入" />;
  const known = people.filter((p): p is AnnualPerson & { balance: NonNullable<AnnualPerson["balance"]> } => p.balance !== null);
  const unknown = people.filter((p) => p.balance === null);
  const th = "px-4 py-2.5 text-right font-medium";
  const td = "px-4 py-3 text-right tabular-nums";
  return (
    <>
      {known.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-sm">
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 text-left font-medium">姓名</th>
                <th className={th}>還剩</th>
                <th className={th}>已休</th>
                <th className={th}>一年</th>
                <th className={`${th} whitespace-nowrap`}>這一年度到</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {known.map((p) => (
                <tr key={p.id}>
                  <td className="whitespace-nowrap px-4 py-3 text-base font-semibold text-primary">{p.name}</td>
                  <td className={`${td} whitespace-nowrap text-base font-semibold text-primary`}>{num(p.balance.left)} 天</td>
                  <td className={td}>{num(p.balance.used)}</td>
                  <td className={td}>{p.balance.days}</td>
                  <td className={`${td} whitespace-nowrap`}>{p.balance.days > 0 ? ymd(p.balance.to) : "還沒滿半年"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {unknown.length > 0 && (
        <p className="mt-4 text-sm text-foreground">
          沒有到職日，算不出特休：{unknown.map((p) => p.name).join("、")}。到
          <Link href="/staff" className="mx-1 text-accent underline underline-offset-4">
            人員管理
          </Link>
          補上。
        </p>
      )}
    </>
  );
}
