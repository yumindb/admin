import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { PunchList } from "@/components/punch-list";
import { loadMyPunches, requestNow } from "@/lib/attendance/my-punches";
import { groupPunchDays, taipeiClock, taipeiDay } from "@/lib/attendance/punch";
import { loadPunchEnabled } from "@/lib/attendance/settings";
import { tryGetActor } from "@/lib/auth/require-role";
import { loadCertTodo } from "@/lib/certs/data";
import { formatTW } from "@/lib/datetime";
import { todayLocalDate } from "@/lib/daily-log";
import { LEAVE_STATUS_CLS, LEAVE_STATUS_LABEL, LEAVE_TYPE_LABEL, canApplyLeave } from "@/lib/leave";
import { links } from "@/lib/links";
import { loadDetails, loadEdits, loadMyOnboarding } from "@/lib/onboarding/data";
import { DOC_LABEL } from "@/lib/onboarding/rules";
import { loadMyComp } from "@/lib/overtime/data";
import { hasPerm } from "@/lib/perms/server";
import { listMySlipMonths } from "@/lib/payroll/payslip-data";
import { gradeName } from "@/lib/payroll/grades";
import { loadMyGrade } from "@/lib/payroll/grades-data";
import { addDays } from "@/lib/payroll/schedule";
import { isMonthKey, monthRange } from "@/lib/payroll/work-hours-data";
import { createClient } from "@/lib/supabase/server";
import type { LeaveStatus, LeaveType } from "@/lib/types";
import { MyNotices } from "./notices";

export const dynamic = "force-dynamic";

/**
 * 我的資料(2026-12-23)— 自己的打卡紀錄、薪資單、請假。
 *
 * 只有自己的:打卡紀錄全員可讀(RLS)、主管讀得到別人的假單與薪資單,
 * 所以三個查詢都明確帶本人的 id,不靠 RLS 收範圍。
 */
export default async function MyDataPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");

  const sp = await searchParams;
  const thisMonth = todayLocalDate().slice(0, 7);
  const month = isMonthKey(sp.month) && sp.month <= thisMonth ? sp.month : thisMonth;
  const { from, to } = monthRange(month);
  const now = requestNow();

  const supabase = await createClient();
  const [punchOn, events, slips, leavesRes, comp, requestsOn, certsOn, certTodo, grade, details, [edit], joined, noticesRes] = await Promise.all([
    loadPunchEnabled(),
    // 前後各多抓半天:跨日的下班卡要跟上班那一張放在一起
    loadMyPunches(supabase, actor.id, `${addDays(from, -1)}T12:00:00+08:00`, `${addDays(to, 1)}T12:00:00+08:00`),
    listMySlipMonths(supabase, actor.id),
    supabase
      .from("leave_requests")
      .select("id, leave_type, start_at, end_at, status")
      .eq("applicant_id", actor.id)
      .neq("status", "cancelled")
      .order("start_at", { ascending: false })
      .limit(3),
    // 月薪人員才有;沒開「加班」給他就不列(點進去也打不開)
    hasPerm(actor, "mod.overtime").then((ok) => (ok ? loadMyComp(actor.id) : null)),
    hasPerm(actor, "mod.requests"),
    hasPerm(actor, "mod.certs"),
    loadCertTodo(actor.id),
    loadMyGrade(actor.id),
    loadDetails(actor.id),
    loadEdits(actor.id, 1),
    loadMyOnboarding(actor.id),
    // 職等、調薪的通知:還沒按「知道了」的放最上面
    supabase
      .from("app_messages")
      .select("id, title, body, created_at")
      .eq("profile_id", actor.id)
      .in("event_type", ["grade_changed", "pay_changed"])
      .is("read_at", null)
      .order("created_at", { ascending: false })
      .limit(5),
  ]);
  const days = groupPunchDays(events, now).filter((d) => d.day.slice(0, 7) === month);
  const leaves = leavesRes.data ?? [];
  const latestSlip = slips.months[0]?.pay_month;
  const [y, m] = month.split("-").map(Number);
  const shift = (n: number) => new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
  const arrow =
    "inline-flex size-11 items-center justify-center rounded-md border border-border bg-card text-primary hover:border-copper";

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-5 text-2xl font-semibold text-primary md:text-3xl">
        我的資料
        {grade !== null && <span className="mt-1 block text-base font-normal text-muted-foreground">職級：{gradeName(grade)}</span>}
      </h1>

      <MyNotices
        notices={(noticesRes.data ?? []).map((n) => ({
          id: n.id as string,
          title: n.title as string,
          body: (n.body as string | null) ?? null,
          on: formatTW(n.created_at as string, { month: "numeric", day: "numeric" }),
        }))}
      />

      <div className="mb-6 grid gap-3 md:grid-cols-2 md:items-start">
        <Link
          href="/payslip"
          className="flex min-h-16 items-center gap-3 rounded-md border border-border bg-card px-4 py-3 hover:border-copper"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-base font-semibold text-primary">薪資單</span>
            <span className="block text-sm text-muted-foreground">
              {latestSlip ? `最新一張：${Number(latestSlip.slice(0, 4))} 年 ${Number(latestSlip.slice(5))} 月` : "還沒有薪資單"}
            </span>
          </span>
          <ChevronRight className="size-5 shrink-0 text-faint" aria-hidden />
        </Link>

        {comp && (
          <Link
            href="/overtime"
            className="flex min-h-16 items-center gap-3 rounded-md border border-border bg-card px-4 py-3 hover:border-copper"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-base font-semibold text-primary">補休</span>
              <span className="block text-sm tabular-nums text-muted-foreground">
                還有 {comp.left} 小時可以休
                {comp.next && `，${Number(comp.next.due.slice(5, 7))}/${Number(comp.next.due.slice(8))} 到期`}
              </span>
            </span>
            <ChevronRight className="size-5 shrink-0 text-faint" aria-hidden />
          </Link>
        )}

        {!details.missing && canApplyLeave(actor.role) && (
          <section className="rounded-md border border-border bg-card">
            <Link href="/me/profile" className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-surface">
              <span className="min-w-0 flex-1 text-base font-semibold text-primary">基本資料</span>
              {edit?.status === "review" ? (
                <span className="text-sm text-muted-foreground">等會計確認</span>
              ) : edit?.status === "rejected" ? (
                <span className="text-sm text-destructive">更新被退回</span>
              ) : (
                !details.details && <span className="text-sm text-warning-strong">還沒填</span>
              )}
              <ChevronRight className="size-5 shrink-0 text-faint" aria-hidden />
            </Link>
            {joined && joined.docs.length > 0 && (
              <ul className="flex flex-wrap gap-x-4 border-t border-divider px-4">
                {joined.docs.map((d) => (
                  <li key={d.kind}>
                    <Link href={links.myPaper(d.kind)} className="inline-flex min-h-11 items-center text-sm text-accent underline-offset-4 hover:underline">
                      {DOC_LABEL[d.kind]}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {requestsOn && canApplyLeave(actor.role) && (
          <Link
            href="/requests"
            className="flex min-h-16 items-center gap-3 rounded-md border border-border bg-card px-4 py-3 hover:border-copper"
          >
            <span className="min-w-0 flex-1 text-base font-semibold text-primary">預支與津貼</span>
            <ChevronRight className="size-5 shrink-0 text-faint" aria-hidden />
          </Link>
        )}

        {certsOn && canApplyLeave(actor.role) && (
          <Link
            href="/certs"
            className="flex min-h-16 items-center gap-3 rounded-md border border-border bg-card px-4 py-3 hover:border-copper"
          >
            <span className="min-w-0 flex-1 text-base font-semibold text-primary">證照與守則</span>
            {(certTodo.handbook || certTodo.mine > 0) && (
              <span className="text-sm text-warning-strong">{certTodo.handbook ? "守則還沒簽" : "有證照要處理"}</span>
            )}
            <ChevronRight className="size-5 shrink-0 text-faint" aria-hidden />
          </Link>
        )}

        {canApplyLeave(actor.role) && (
          <section className="rounded-md border border-border bg-card">
            <div className="flex min-h-16 items-center gap-3 px-4 py-2">
              <h2 className="min-w-0 flex-1 text-base font-semibold text-primary">
                <Link href="/leaves" className="inline-flex min-h-11 items-center gap-1 hover:text-accent">
                  請假
                  <ChevronRight className="size-5 text-faint" aria-hidden />
                </Link>
              </h2>
              <Link
                href="/leaves/new"
                className="inline-flex h-11 items-center rounded-md border border-border px-4 text-sm text-primary hover:border-copper"
              >
                我要請假
              </Link>
            </div>
            {leaves.length > 0 && (
              <ul className="divide-y divide-divider border-t border-divider">
                {leaves.map((l) => (
                  <li key={l.id as string}>
                    <Link
                      href={links.leave(l.id as string)}
                      className="flex min-h-12 items-center gap-2 px-4 py-2 text-sm hover:bg-surface"
                    >
                      <span className="min-w-0 flex-1 text-foreground">
                        {LEAVE_TYPE_LABEL[l.leave_type as LeaveType]}{" "}
                        {leaveRange(l.start_at as string, l.end_at as string)}
                      </span>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${LEAVE_STATUS_CLS[l.status as LeaveStatus]}`}
                      >
                        {LEAVE_STATUS_LABEL[l.status as LeaveStatus]}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {canApplyLeave(actor.role) && (
          <Link
            href="/me/leaving"
            className="flex min-h-16 items-center gap-3 rounded-md border border-border bg-card px-4 py-3 hover:border-copper"
          >
            <span className="min-w-0 flex-1 text-base font-semibold text-primary">離職申請</span>
            <ChevronRight className="size-5 shrink-0 text-faint" aria-hidden />
          </Link>
        )}
      </div>

      {(punchOn || days.length > 0 || month !== thisMonth) && (
        <section>
          <div className="mb-3 flex items-center gap-2">
            <h2 className="min-w-0 flex-1 text-lg font-semibold text-primary">
              {m} 月打卡
              {days.length > 0 && (
                <span className="ml-2 text-sm font-normal text-muted-foreground">{days.length} 天</span>
              )}
            </h2>
            <Link href={`/me?month=${shift(-1)}`} aria-label="上個月" className={arrow}>
              <ChevronLeft className="size-5" aria-hidden />
            </Link>
            {month < thisMonth && (
              <Link href={`/me?month=${shift(1)}`} aria-label="下個月" className={arrow}>
                <ChevronRight className="size-5" aria-hidden />
              </Link>
            )}
          </div>
          {days.length === 0 ? (
            <p className="rounded-md border border-dashed border-border bg-surface px-4 py-8 text-center text-base text-muted-foreground">
              這個月沒有打卡紀錄
            </p>
          ) : (
            <ul className="divide-y divide-divider rounded-md border border-border bg-card">
              {days.map((d) => {
                const problem = d.missingOut ? "沒有下班卡" : d.missingIn ? "沒有上班卡" : null;
                return (
                  <li key={d.day}>
                    <details className="group">
                      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-2 [&::-webkit-details-marker]:hidden">
                        <span className="w-20 shrink-0 text-sm text-muted-foreground">
                          {formatTW(`${d.day}T12:00:00+08:00`, { month: "numeric", day: "numeric", weekday: "short" })}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-base tabular-nums text-foreground">
                            {d.in ? taipeiClock(d.in) : "？"}–{d.out ? taipeiClock(d.out) : d.missingOut ? "？" : "上班中"}
                            {d.out && taipeiDay(d.out) !== d.day && (
                              <span className="ml-1 text-sm text-muted-foreground">（隔天）</span>
                            )}
                          </span>
                          <span className="block truncate text-sm text-muted-foreground">{d.sites.join("、")}</span>
                        </span>
                        {problem && <span className="shrink-0 text-sm text-warning-strong">{problem}</span>}
                        <ChevronDown className="size-5 shrink-0 text-faint transition-transform group-open:rotate-180" aria-hidden />
                      </summary>
                      <div className="border-t border-divider bg-surface">
                        <PunchList events={d.events} />
                      </div>
                    </details>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-2 text-sm text-muted-foreground">漏打的到「打卡」頁申請補打卡。</p>
        </section>
      )}
    </div>
  );
}

/** 只寫日期;同一天就寫一次。結束時間不含,往前一毫秒取最後一天 */
function leaveRange(start: string, end: string): string {
  const f = (t: number) => formatTW(t, { month: "numeric", day: "numeric" });
  const a = f(Date.parse(start));
  const b = f(Date.parse(end) - 1);
  return a === b ? a : `${a}–${b}`;
}
