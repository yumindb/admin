import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/print-button";
import { todayLocalDate } from "@/lib/daily-log";
import { formatTW } from "@/lib/datetime";
import { LEAVE_TYPE_LABEL } from "@/lib/leave";
import { canDesignateProxy, isLeaveOver } from "@/lib/leave-proxy";
import { leaveCuts } from "@/lib/leaves/close";
import {
  loadClosedMonths,
  loadCuts,
  loadLeaveContext,
  loadLeaveDetail,
  loadWaitingLeaveIds,
  type LeaveApproval,
  type LeaveContext,
  type LeaveDetail,
  type LeaveForm,
} from "@/lib/leaves/data";
import { KINDS, leaveTitle, lengthText, periodText, proofOf, signFacts } from "@/lib/leaves/rules";
import { isProxyFeatureReady, loadProfileNames, loadProxyCandidates } from "@/lib/logs/proxy";
import { OVERTIME_STEP_LABEL } from "@/lib/overtime/form";
import { addDays } from "@/lib/payroll/schedule";
import { requirePage } from "@/lib/perms/page";
import { canHandleRequests, hrFileUrl } from "@/lib/requests/data";
import { LATE_LABEL, LeavePill, isLate, needsKind } from "../ui";
import { CancelLeave, ClassifyForm, CutForm, DecideForm, ReturnForm, UndoLeave } from "./buttons";
import { ProxyEditor } from "./proxy-editor";

export const dynamic = "force-dynamic";

const STEPS = ["lead", "deputy", "owner"] as const;

export default async function LeaveDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, perms } = await requirePage("/leaves/[id]");
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [detail, waiting, handles] = await Promise.all([
    loadLeaveDetail(id),
    loadWaitingLeaveIds(actor.id),
    canHandleRequests(actor),
  ]);
  if (!detail) notFound();
  const { form: f, approvals } = detail;

  const mine = f.applicant_id === actor.id;
  const owner = actor.role === "owner";
  const myTurn = waiting.includes(f.id);
  const signedByMe = approvals.some((a) => a.approver_id === actor.id);
  // 讀取走 service role,所以誰能看在這裡擋:本人、輪到自己、自己簽過、核定人、會計、有「全部人」權限
  if (!mine && !myTurn && !signedByMe && !owner && !handles && !perms.has("leaves.all")) notFound();

  const pending = f.status === "pending" && f.step !== null;
  const unknownKind = needsKind(f);
  const canSign = pending && !mine && !unknownKind && (myTurn || owner);
  const canClassify = pending && handles && f.other_name !== null && f.pay_type === "monthly" && approvals.length === 0 && (!mine || owner);
  // 自己的錢自己改 → 請核定人
  const canChange = f.status === "approved" && handles && (owner || !mine);
  // 證明是個資:簽過的人之後就看不到了
  const proof = mine || handles || owner || myTurn ? await hrFileUrl(f.attachment_path) : null;
  // 天數上限、給薪比例、扣多少:本人看不到
  const ctx = canSign || canClassify || canChange ? await loadLeaveContext(f.applicant_id, { except: f.id, payType: f.pay_type }) : null;

  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground print:hidden">
        <Link href="/leaves" className="hover:text-accent">
          請假
        </Link>
        <span className="mx-1.5">／</span>
        <span>假單</span>
      </nav>
      <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-primary md:text-3xl">{f.applicant}的假單</h1>
          <div className="mt-1 text-sm tabular-nums text-muted-foreground">
            {f.form_no && `${f.form_no} · `}
            {formatTW(f.submitted_at)} 送出
            {isLate(f) && <span className="ml-2 font-medium text-warning-strong">{LATE_LABEL}</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <LeavePill form={f} />
          {/* 手機上用不到 */}
          <span className="max-md:hidden print:hidden">
            <PrintButton />
          </span>
        </div>
      </div>

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-10">
        <div className="mb-7 min-w-0 space-y-6">
          <Facts form={f} proof={proof} />
          <ProxySection form={f} canEdit={mine || perms.has("leaves.all")} />
        </div>

        <div className="space-y-6">
          {canClassify && (
            <ClassifyForm id={f.id} current={unknownKind ? null : f.leave_type} options={KINDS.map((k) => ({ value: k, text: LEAVE_TYPE_LABEL[k] }))} />
          )}
          {canSign && ctx && <SignCheck form={f} ctx={ctx} />}
          {canSign && (
            <section className="print:hidden">
              {!myTurn && (
                <p className="mb-3 text-sm text-muted-foreground">現在等{OVERTIME_STEP_LABEL[f.step!]}，你也可以直接核定。</p>
              )}
              <DecideForm
                id={f.id}
                step={f.step!}
                final={owner}
                blocked={f.over_limit ? "判定的假別已經超過可以請的天數，請退回。" : !ctx ? "這個人已經離職，請退回。" : null}
              />
            </section>
          )}
          {owner && unknownKind && !canClassify && <p className="text-sm text-muted-foreground">要先由會計判定假別。</p>}
          {canChange && ctx && <Cuts form={f} ctx={ctx} />}
          {canChange && f.leave_type === "unpaid" && f.back_on === null && f.from < f.to && (
            <ReturnForm id={f.id} min={addDays(f.from, 1)} max={f.to} today={todayLocalDate()} />
          )}
          <Progress detail={detail} />
          {canChange && <UndoLeave id={f.id} />}
          {mine && pending && approvals.length === 0 && <CancelLeave id={f.id} />}
        </div>
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-4 px-4 py-3">
      <dt className="w-20 shrink-0 text-sm leading-6 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words text-base text-foreground">{children}</dd>
    </div>
  );
}

const person = (name: string, phone: string | null) => (
  <>
    {name}
    {phone && <span className="ml-3 whitespace-nowrap tabular-nums text-muted-foreground">{phone}</span>}
  </>
);

function Facts({ form: f, proof }: { form: LeaveForm; proof: string | null }) {
  return (
    <dl className="divide-y divide-divider rounded-lg border border-border bg-card">
      <Fact label="假別">
        <span className="text-xl font-semibold text-primary">{leaveTitle(f)}</span>
        {f.leave_type !== "other" && f.other_name && (
          <span className="ml-3 text-sm text-muted-foreground">本人寫的是「{f.other_name}」</span>
        )}
      </Fact>
      <Fact label="期間">
        <span className="tabular-nums">{periodText(f)}</span>
        <span className="ml-3 whitespace-nowrap tabular-nums text-muted-foreground">{lengthText({ ...f, type: f.leave_type })}</span>
      </Fact>
      {f.back_on && <Fact label="復職">{f.back_on.replaceAll("-", "/")} 起</Fact>}
      <Fact label="事由">
        <span className="whitespace-pre-line">{f.reason}</span>
      </Fact>
      {f.phone && <Fact label="聯絡電話"><span className="tabular-nums">{f.phone}</span></Fact>}
      {f.agent && <Fact label="代理人">{person(f.agent, f.agent_phone)}</Fact>}
      {f.note && <Fact label="備註">{f.note}</Fact>}
      {proof && (
        <Fact label="證明">
          <a
            href={proof}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm text-primary hover:border-copper print:hidden"
          >
            打開{proofOf(f.leave_type, f.pay_type ?? "monthly")?.text ?? "證明"}
          </a>
          <span className="hidden print:inline">有附</span>
        </Fact>
      )}
    </dl>
  );
}

/** 工地主任請假期間,由哪位現場人員代送施工日誌 */
async function ProxySection({ form: f, canEdit }: { form: LeaveForm; canEdit: boolean }) {
  const live = f.status === "pending" || f.status === "approved";
  if (!canDesignateProxy(f.applicant_role) || (!live && !f.proxy_id) || !(await isProxyFeatureReady())) return null;
  const editable = canEdit && live && !isLeaveOver(f.endAt);
  const [names, candidates] = await Promise.all([loadProfileNames([f.proxy_id]), editable ? loadProxyCandidates() : []]);
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h2 className="text-base font-semibold text-primary">代送施工日誌</h2>
      <p className="mt-1 text-base text-foreground">
        {f.proxy_id ? (names.get(f.proxy_id) ?? "—") : "沒有指定，那幾天的日誌要等主任回來補，或請其他主任幫忙寫"}
      </p>
      {editable && (
        <div className="mt-4 border-t border-border pt-4 print:hidden">
          <ProxyEditor requestId={f.id} currentProxyId={f.proxy_id} candidates={candidates} />
        </div>
      )}
    </section>
  );
}

/** 簽核的人看的:薪水怎麼給、上限、請完剩幾天、法律規定。本人看不到 */
function SignCheck({ form: f, ctx }: { form: LeaveForm; ctx: LeaveContext }) {
  const { rows, notes } = signFacts(
    { type: f.leave_type, from: f.from, to: f.to, days: f.days, relative: f.relative, stop: f.stop_reason },
    ctx.rules,
    ctx.settings.leave_pay_ratios,
  );
  if (ctx.rules.payType === "daily" && f.leave_type !== "unpaid") return null;
  const bad = f.over_limit || rows.some((r) => r.bad);
  return (
    <section className={`rounded-lg border border-border border-l-4 bg-card p-4 print:hidden ${bad ? "border-l-warning" : "border-l-success"}`}>
      <dl className="space-y-1 text-sm tabular-nums">
        {rows.map((r) => (
          <div key={r.label} className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{r.label}</dt>
            <dd className={r.bad ? "font-semibold text-destructive" : "text-foreground"}>{r.value}</dd>
          </div>
        ))}
      </dl>
      {notes.map((n) => (
        <p key={n} className="mt-2 text-sm text-foreground">
          {n}
        </p>
      ))}
    </section>
  );
}

const ntd = (n: number) => `${n.toLocaleString("zh-TW")} 元`;
const monthText = (m: string) => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;

/** 扣薪:記過的列出來,還沒記的給一個填好的表 */
async function Cuts({ form: f, ctx }: { form: LeaveForm; ctx: LeaveContext }) {
  const plan = leaveCuts(f, {
    hiredOn: ctx.rules.annual.hiredOn,
    payProfiles: ctx.person.payProfiles,
    holidays: ctx.rules.holidays,
    ratios: ctx.settings.leave_pay_ratios,
    divisor: ctx.settings.work_rules.monthly_divisor_days,
  });
  const [cuts, closed] = await Promise.all([loadCuts(f.id), loadClosedMonths(plan.map((p) => p.month))]);
  const rest = plan.filter((p) => !cuts.some((c) => c.month === p.month));
  const open = rest.filter((p) => !closed.has(p.month));
  const locked = rest.filter((p) => closed.has(p.month));
  if (cuts.length === 0 && rest.length === 0) return null;
  return (
    <section className="rounded-lg border border-border bg-card p-4 print:hidden">
      <h2 className="text-base font-semibold text-primary">請假扣薪</h2>
      {cuts.length > 0 && (
        <ul className="mt-2 space-y-1 text-sm tabular-nums">
          {cuts.map((c) => (
            <li key={c.month} className="flex justify-between gap-4">
              <span className="text-muted-foreground">{monthText(c.month)}已記扣項</span>
              <span className="text-foreground">{ntd(c.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {open.length > 0 && (
        <CutForm id={f.id} rows={open.map((p) => ({ month: p.month, label: monthText(p.month), days: p.days, max: p.amount }))} />
      )}
      {locked.length > 0 && (
        <p className="mt-2 text-sm text-warning-strong">{locked.map((p) => monthText(p.month)).join("、")}已經鎖定，要扣的話先到月結重新開啟。</p>
      )}
    </section>
  );
}

const DECISION = {
  approved: { text: "通過", tone: "text-success" },
  rejected: { text: "退回", tone: "text-destructive" },
  undone: { text: "撤銷核准", tone: "text-warning-strong" },
};

function Progress({ detail: { form: f, approvals, signers } }: { detail: LeaveDetail }) {
  const names = signers.length > 0 ? ` · ${signers.map((s) => s.name).join("、")}` : "";
  const rest = f.status === "pending" && f.step ? STEPS.slice(STEPS.indexOf(f.step)) : [];
  const unknownKind = needsKind(f);
  const title = (a: LeaveApproval) =>
    a.step === "accountant" ? "會計" : a.step ? OVERTIME_STEP_LABEL[a.step] : "簽核";
  if (approvals.length === 0 && rest.length === 0 && !f.kind_at) return null;
  const row = "rounded-md border border-border bg-card p-3 text-sm";
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold text-primary">簽核進度</h2>
      <ol className="space-y-2">
        {(unknownKind || f.kind_at) && (
          <li className={row}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-semibold text-foreground">會計判定假別</span>
              <span className="text-xs text-muted-foreground">{f.kind_at && formatTW(f.kind_at)}</span>
            </div>
            <div className={f.kind_at ? "text-success" : "text-warning-strong"}>
              {f.kind_at ? LEAVE_TYPE_LABEL[f.leave_type] : `等待判定${names}`}
            </div>
          </li>
        )}
        {approvals.map((a, i) => (
          <li key={i} className={row}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-semibold text-foreground">{title(a)}</span>
              <span className="text-xs text-muted-foreground">{formatTW(a.created_at)}</span>
            </div>
            <div className={DECISION[a.decision].tone}>
              {DECISION[a.decision].text}
              {a.approver && ` · ${a.approver}`}
            </div>
            {a.comment && <p className="mt-1 whitespace-pre-line break-words text-foreground">{a.comment}</p>}
          </li>
        ))}
        {rest.map((step, i) => (
          <li key={step} className={row}>
            <span className="font-semibold text-foreground">{OVERTIME_STEP_LABEL[step]}</span>
            <div className={i === 0 && !unknownKind ? "text-warning-strong" : "text-muted-foreground"}>
              {i === 0 && !unknownKind ? `等待簽核${names}` : "還沒輪到"}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
