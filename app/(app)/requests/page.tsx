import Link from "next/link";
import { redirect } from "next/navigation";
import { todayLocalDate } from "@/lib/daily-log";
import { requirePage } from "@/lib/perms/page";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { ALLOWANCES, RANK_LABEL, byReceipt, checkAllowance, serviceMonths } from "@/lib/requests/allowance";
import {
  canHandleRequests,
  leftToDeduct,
  loadAllRequests,
  loadAllowanceContext,
  loadDeductions,
  loadMyRequests,
  loadRequests,
  loadWaitingRequestIds,
  type Deduction,
  type HrRequest,
} from "@/lib/requests/data";
import { createServiceClient } from "@/lib/supabase/server";
import { PersonPicker } from "./person-picker";
import { Empty, RequestCard, dayText, yuan } from "./ui";

export const dynamic = "force-dynamic";

type View = "mine" | "all" | "check";

export default async function RequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; person?: string }>;
}) {
  const { actor, opens } = await requirePage("/requests");
  const q = await searchParams;
  const handles = await canHandleRequests(actor);
  const view: View = q.view === "all" || q.view === "check" ? q.view : "mine";
  if (view !== "mine" && !handles) redirect("/requests");
  const canApply = opens("/requests/advance");
  const tabs: { view: View; label: string; href: string }[] = [
    { view: "mine", label: canApply ? "我的" : "待我處理", href: "/requests" },
    { view: "all", label: "全部", href: "/requests?view=all" },
    { view: "check", label: "津貼資格", href: "/requests?view=check" },
  ];

  return (
    <div className="mx-auto max-w-7xl">
      <h1 className="mb-5 text-2xl font-semibold text-primary md:text-3xl">預支與津貼</h1>
      {handles && (
        <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-border" aria-label="預支與津貼的分頁">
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
      {view === "all" && <AllView />}
      {view === "check" && <CheckView person={q.person} />}
    </div>
  );
}

const apply =
  "inline-flex h-14 items-center justify-center rounded-md border border-border bg-card px-6 text-base font-semibold text-primary hover:border-copper active:bg-surface";

function Cards({
  list,
  deductions,
  ...card
}: {
  list: readonly HrRequest[];
  deductions?: Map<string, Deduction[]>;
  showName?: boolean;
  highlight?: boolean;
}) {
  return (
    <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {list.map((r) => (
        <li key={r.id}>
          <RequestCard request={r} deductions={deductions?.get(r.id)} {...card} />
        </li>
      ))}
    </ul>
  );
}

async function MineView({ userId, canApply }: { userId: string; canApply: boolean }) {
  const [waiting, mine, settings] = await Promise.all([
    loadWaitingRequestIds(userId).then(loadRequests),
    canApply ? loadMyRequests(userId) : { list: [], missing: false },
    loadPayrollSettings(createServiceClient()),
  ]);
  if (mine.missing) return <Empty title="預支與津貼還沒啟用" text="資料庫更新後就可以用" />;
  const { advance_open, allowance_open } = settings.requests;
  const deductions = await loadDeductions(mine.list.filter((r) => r.status === "paid").map((r) => r.id));

  return (
    <div className="space-y-9">
      {canApply && (advance_open || allowance_open) && (
        <div className="grid grid-cols-2 gap-3 md:flex">
          {advance_open && (
            <Link href="/requests/advance" className={apply}>
              預支薪水
            </Link>
          )}
          {allowance_open && (
            <Link href="/requests/allowance" className={apply}>
              申請津貼
            </Link>
          )}
        </div>
      )}
      {(waiting.length > 0 || !canApply) && (
        <section>
          <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold text-primary">
            待我處理
            {waiting.length > 0 && (
              <span
                aria-label={`待處理 ${waiting.length} 張`}
                className="inline-flex min-w-[2rem] items-center justify-center rounded-full bg-destructive px-2 py-0.5 text-sm font-semibold tabular-nums text-white"
              >
                {waiting.length}
              </span>
            )}
          </h2>
          {waiting.length === 0 ? <Empty title="目前沒有等你處理的申請" /> : <Cards list={waiting} showName highlight />}
        </section>
      )}
      {canApply && (
        <section>
          <h2 className="mb-3 text-lg font-semibold text-primary">我的申請</h2>
          {mine.list.length === 0 ? (
            <Empty title={advance_open || allowance_open ? "還沒有申請過" : "目前還沒開放申請"} />
          ) : (
            <Cards list={mine.list} deductions={deductions} />
          )}
        </section>
      )}
    </div>
  );
}

async function AllView() {
  const list = await loadAllRequests();
  const deductions = await loadDeductions(list.filter((r) => r.status === "paid").map((r) => r.id));
  const owing = (r: HrRequest) => r.status === "paid" && (r.due > 0 || leftToDeduct(deductions.get(r.id) ?? []) > 0);
  const groups = [
    { title: "簽核中", list: list.filter((r) => r.status === "pending") },
    { title: "等匯款", list: list.filter((r) => r.kind === "advance" && r.status === "approved") },
    { title: "扣回中", list: list.filter(owing) },
  ].filter((g) => g.list.length > 0);
  const ended = list
    .filter((r) => !groups.some((g) => g.list.includes(r)))
    .sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
  if (list.length === 0) return <Empty title="還沒有人申請過" />;
  return (
    <div className="space-y-9">
      {groups.map((g) => (
        <section key={g.title}>
          <h2 className="mb-3 text-lg font-semibold text-primary">
            {g.title}
            <span className="ml-2 text-sm font-normal tabular-nums text-muted-foreground">{g.list.length} 張</span>
          </h2>
          <Cards list={g.list} deductions={deductions} showName />
        </section>
      ))}
      {ended.length > 0 && (
        <details open={groups.length === 0}>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm text-muted-foreground hover:text-foreground">
            已結束的 {ended.length} 張
          </summary>
          <div className="mt-2">
            <Cards list={ended} deductions={deductions} showName />
          </div>
        </details>
      )}
    </div>
  );
}

/** 只有會計和可處理薪資的人看得到:誰能申請什麼、不能的原因 */
async function CheckView({ person }: { person?: string }) {
  const { data, error } = await createServiceClient()
    .from("employees")
    .select("id, full_name")
    .eq("is_active", true)
    .order("full_name");
  if (error) throw new Error("讀取員工失敗：" + error.message);
  const people = (data ?? []).map((p) => ({ id: p.id as string, name: p.full_name as string }));
  const id = people.find((p) => p.id === person)?.id ?? people[0]?.id;
  const today = todayLocalDate();
  const ctx = id ? await loadAllowanceContext(id, today) : null;
  if (!ctx) return <Empty title="還沒有員工" />;
  const p = ctx.person;
  const months = serviceMonths(p.hiredOn, today);
  return (
    <div className="lg:max-w-3xl">
      <PersonPicker people={people} value={p.id} />
      <p className="mt-3 text-sm tabular-nums text-muted-foreground">
        {p.hiredOn ? `${dayText(p.hiredOn)} 到職，年資 ${Math.floor(months / 12)} 年 ${months % 12} 個月` : "還沒填到職日"}
        ・近一年出勤 {p.yearDays} 天・{RANK_LABEL[p.rank]}
      </p>
      {!p.hiredOn ? (
        <p className="mt-4 rounded-md border border-border border-l-4 border-l-warning bg-card px-4 py-3 text-base">
          填了到職日才能算資格，請到
          <Link href="/staff" className="mx-1 font-medium text-accent underline underline-offset-4">
            人員管理
          </Link>
          補上。
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-border rounded-lg border border-border bg-card">
          {ALLOWANCES.map((a) => {
            const r = checkAllowance(a.key, { person: p, date: today, eventOn: null, claims: ctx.claims }, ctx.rules);
            return (
              <li key={a.key} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3">
                <span className="text-base font-medium text-foreground">{a.name}</span>
                <span className={`text-sm tabular-nums ${r.ok ? "text-success" : "text-muted-foreground"}`}>
                  {r.ok
                    ? `可以申請${r.amount > 0 ? `，${byReceipt(a.key, p.office) ? "最多 " : ""}${yuan(r.amount)}` : ""}`
                    : r.reason}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
