import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { todayLocalDate } from "@/lib/daily-log";
import { compPayout } from "@/lib/overtime/comp";
import {
  formHours,
  loadCompPeople,
  loadForms,
  loadFormsBetween,
  loadMyComp,
  loadMyForms,
  loadWaitingIds,
} from "@/lib/overtime/data";
import { OVERTIME_STEP_LABEL } from "@/lib/overtime/form";
import { compSettleMonth, settleOverdueComp } from "@/lib/overtime/settle";
import { PAYROLL_MONEY_PERM } from "@/lib/payroll/access";
import { shiftMonth } from "@/lib/payroll/pay-items";
import { payProfileOn } from "@/lib/payroll/pay-profiles";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { requirePage } from "@/lib/perms/page";
import { createServiceClient } from "@/lib/supabase/server";
import { links } from "@/lib/links";
import { SettleButton } from "./settle-button";
import { CompCard, FormCard, ItemLine, LATE_LABEL, StatusPill, dueSoon } from "./ui";

export const dynamic = "force-dynamic";

type View = "mine" | "all" | "comp";

export default async function OvertimePage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; month?: string }>;
}) {
  const { actor, perms, opens } = await requirePage("/overtime");
  const q = await searchParams;
  const seesAll = perms.has("overtime.all");
  const view: View = q.view === "all" || q.view === "comp" ? q.view : "mine";
  if (view !== "mine" && !seesAll) redirect("/overtime");
  const canApply = opens("/overtime/new");

  const tabs: { view: View; label: string; href: string }[] = [
    { view: "mine", label: canApply ? "我的" : "待我簽核", href: "/overtime" },
    { view: "all", label: "全部加班單", href: "/overtime?view=all" },
    { view: "comp", label: "補休餘額", href: links.compBalances() },
  ];

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">加班</h1>
        {canApply && (
          <Link
            href="/overtime/new"
            className="inline-flex h-12 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-accent-hover bg-accent px-5 text-base font-medium tracking-wider text-white shadow-sm transition-all duration-150 hover:bg-accent-hover active:scale-[0.97]"
          >
            <Plus className="size-5" strokeWidth={2.25} aria-hidden />
            <span>申請加班</span>
          </Link>
        )}
      </div>

      {seesAll && (
        <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-border" aria-label="加班的分頁">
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

      {view === "mine" && <MineView userId={actor.id} canApply={canApply} canLeave={opens("/leaves/new")} />}
      {view === "all" && <AllView month={q.month} />}
      {view === "comp" && <CompView canSettle={perms.has(PAYROLL_MONEY_PERM)} />}
    </div>
  );
}

async function MineView({ userId, canApply, canLeave }: { userId: string; canApply: boolean; canLeave: boolean }) {
  const [waiting, mine, comp] = await Promise.all([
    loadWaitingIds(userId).then(loadForms),
    canApply ? loadMyForms(userId) : { forms: [], missing: false },
    canApply ? loadMyComp(userId) : null,
  ]);
  if (mine.missing) return <Empty title="加班單還沒啟用" text="資料庫更新後就可以用" />;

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
        <Empty title="目前沒有等你簽的加班單" />
      ) : (
        <ul className={`grid grid-cols-1 gap-3 ${canApply ? "" : "lg:grid-cols-2"}`}>
          {waiting.map((f) => (
            <li key={f.id}>
              <FormCard form={f} showName highlight />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
  if (!canApply) return waitingSection;

  return (
    <div className={waiting.length > 0 ? "lg:grid lg:grid-cols-2 lg:items-start lg:gap-10" : ""}>
      {waitingSection}
      <div className="space-y-6">
        {comp && (
          <CompCard
            ledger={comp}
            today={todayLocalDate()}
            link={
              canLeave && comp.left >= 4 ? (
                <Link
                  href="/leaves/new?type=comp"
                  className="inline-flex h-11 items-center rounded-md border border-border bg-white px-5 text-sm text-foreground hover:border-accent"
                >
                  請補休
                </Link>
              ) : undefined
            }
          />
        )}
        <section>
          <h2 className="mb-3 text-lg font-semibold text-primary">我的加班單</h2>
          {mine.forms.length === 0 ? (
            <Empty title="還沒有加班單" text="要加班先按「申請加班」，簽過才算" />
          ) : (
            <ul className={`grid grid-cols-1 gap-3 ${waiting.length > 0 ? "" : "lg:grid-cols-2"}`}>
              {mine.forms.map((f) => (
                <li key={f.id}>
                  <FormCard form={f} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

async function AllView({ month: raw }: { month?: string }) {
  const month = raw && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : todayLocalDate().slice(0, 7);
  const forms = await loadFormsBetween(`${month}-01`, `${month}-${lastDay(month)}`);
  const live = forms.filter((f) => f.status === "pending" || f.status === "approved");
  const ended = forms.filter((f) => f.status === "rejected" || f.status === "cancelled");
  const navCls = "inline-flex size-11 items-center justify-center rounded-md border border-border bg-white hover:border-accent";
  return (
    <>
      <div className="mb-4 flex items-center gap-2">
        <Link href={links.overtimeMonth(shiftMonth(month, -1))} aria-label="上個月" className={navCls}>
          <ChevronLeft className="size-5" aria-hidden />
        </Link>
        <span className="min-w-28 text-center text-base font-semibold tabular-nums text-primary">
          {month.slice(0, 4)} 年 {Number(month.slice(5))} 月
        </span>
        <Link href={links.overtimeMonth(shiftMonth(month, 1))} aria-label="下個月" className={navCls}>
          <ChevronRight className="size-5" aria-hidden />
        </Link>
      </div>
      {live.length === 0 ? (
        <Empty title="這個月沒有加班單" />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {live.map((f) => (
            <li key={f.id}>
              <Link
                href={links.overtime(f.id)}
                className="grid gap-x-6 gap-y-1 px-4 py-3 text-sm hover:bg-surface md:grid-cols-[12rem_minmax(0,1fr)_auto] md:items-start"
              >
                <span>
                  <span className="text-base font-semibold text-primary">{f.applicant}</span>
                  <span className="block whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                    {f.form_no} · {formHours(f)} 小時
                  </span>
                </span>
                <span className="min-w-0 space-y-1">
                  {f.items.map((i) => (
                    <span key={i.id} className="block break-words">
                      <ItemLine item={i} />
                      <span className="text-muted-foreground max-md:block md:ml-2">{i.reason}</span>
                      {i.late && <span className="text-xs md:ml-2 font-medium text-warning-strong">{LATE_LABEL}</span>}
                    </span>
                  ))}
                </span>
                <span className="flex items-center gap-2 md:flex-col md:items-end">
                  <StatusPill status={f.status} />
                  {f.step && <span className="text-xs text-muted-foreground">等{OVERTIME_STEP_LABEL[f.step]}</span>}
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
                <FormCard form={f} showName />
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function lastDay(month: string): string {
  return String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate());
}

async function CompView({ canSettle }: { canSettle: boolean }) {
  const db = createServiceClient();
  const settings = await loadPayrollSettings(db);
  const today = todayLocalDate();
  await settleOverdueComp(settings, today);
  const [{ people, missing }, settleMonth] = await Promise.all([
    loadCompPeople(undefined, settings),
    canSettle ? compSettleMonth(db, settings.new_pay.start_month) : null,
  ]);
  if (missing) return <Empty title="補休還沒啟用" text="資料庫更新後就可以用" />;
  const open = (p: (typeof people)[number]) => p.ledger.left + p.ledger.overdue;
  const withLeft = people.filter((p) => open(p) > 0 || p.ledger.short > 0);
  const none = people.filter((p) => p.active && !withLeft.includes(p));
  if (people.length === 0) return <Empty title="沒有月薪人員" text="月薪人員的加班才會換成補休" />;
  return (
    <>
      {withLeft.length === 0 ? (
        <Empty title="沒有人有還沒休完的補休" />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {withLeft.map((p) => {
            const pay = settleMonth
              ? compPayout(
                  p.ledger.rows,
                  p.payProfiles,
                  payProfileOn(p.payProfiles, today)?.amount ?? 0,
                  settings.work_rules.monthly_divisor_days,
                  settings.work_rules.daily_hours,
                )
              : null;
            return (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3.5">
                <div className="min-w-0">
                  <span className="text-base font-semibold text-primary">{p.name}</span>
                  {!p.active && <span className="ml-2 text-xs font-medium text-warning-strong">已離職</span>}
                  <div className="mt-0.5 text-sm tabular-nums text-foreground">
                    還可以休 {p.ledger.left} 小時
                    {p.ledger.next && (
                      <span
                        className={`ml-2 ${dueSoon(p.ledger.next.due, today) ? "text-destructive" : "text-muted-foreground"}`}
                      >
                        {p.ledger.next.due.replaceAll("-", "/")} 到期
                      </span>
                    )}
                  </div>
                  {p.ledger.overdue > 0 && (
                    <div className="mt-0.5 text-sm text-destructive">
                      過期沒休完 {p.ledger.overdue} 小時，{p.pendingLeaves > 0 ? "補休假單簽完後自動改發加班費" : "還沒改發加班費"}
                    </div>
                  )}
                  {p.ledger.short > 0 && (
                    <div className="mt-0.5 text-sm text-warning-strong">
                      休掉或結清的比加班多 {p.ledger.short} 小時，請核對出勤登記
                    </div>
                  )}
                </div>
                {pay && settleMonth && pay.amount > 0 && (
                  <SettleButton
                    userId={p.id}
                    name={p.name}
                    hours={pay.hours}
                    amount={pay.amount}
                    month={settleMonth}
                    blocked={p.pendingLeaves > 0}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {none.length > 0 && (
        <p className="mt-4 text-sm text-muted-foreground">沒有補休的月薪人員：{none.map((p) => p.name).join("、")}</p>
      )}
    </>
  );
}

function Empty({ title, text }: { title: string; text?: string }) {
  return (
    <div className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center">
      <p className="text-base text-foreground">{title}</p>
      {text && <p className="mt-1.5 text-sm text-muted-foreground">{text}</p>}
    </div>
  );
}
