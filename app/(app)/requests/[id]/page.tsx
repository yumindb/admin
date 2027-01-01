import { notFound } from "next/navigation";
import { PrintButton } from "@/components/print-button";
import { todayLocalDate } from "@/lib/daily-log";
import { formatTW } from "@/lib/datetime";
import { insuredCompanyOn } from "@/lib/payroll/insured";
import { loadInsuredRows } from "@/lib/payroll/month-close-data";
import { requirePage } from "@/lib/perms/page";
import { advancePlan, planText } from "@/lib/requests/advance";
import { allowanceOf } from "@/lib/requests/allowance";
import {
  canHandleRequests,
  firstOpenMonth,
  hrFileUrl,
  leftToDeduct,
  loadAdvanceStatus,
  loadRequestDetail,
  loadWaitingRequestIds,
  type Deduction,
  type HrRequest,
  type RequestDetail,
} from "@/lib/requests/data";
import { recheckAllowance } from "@/lib/requests/recheck";
import { REQUEST_STEPS, REQUEST_STEP_LABEL, requestTitle } from "@/lib/requests/types";
import { createServiceClient } from "@/lib/supabase/server";
import { Crumbs, StatusPill, dayText, monthText, yuan } from "../ui";
import { CancelRequest, ClearDue, DecideForm, MoveDeduction, PayForm, UndoAllowance } from "./buttons";

export const dynamic = "force-dynamic";

export default async function RequestDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor } = await requirePage("/requests/[id]");
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [detail, waiting, handles] = await Promise.all([
    loadRequestDetail(id),
    loadWaitingRequestIds(actor.id),
    canHandleRequests(actor),
  ]);
  if (!detail) notFound();
  const { request: r, approvals, deductions } = detail;

  const mine = r.applicant_id === actor.id;
  const myTurn = waiting.includes(r.id);
  const signedByMe = approvals.some((a) => a.approver_id === actor.id);
  // 讀取走 service role,所以誰能看在這裡擋:本人、輪到自己、自己簽過、會計與可處理薪資的人(含核定人)
  if (!mine && !myTurn && !signedByMe && !handles) notFound();

  const pending = r.status === "pending" && r.step !== null;
  const owner = actor.role === "owner";
  // 會計本人的申請,第一關可以自己簽;核定人不用等前面的人
  const canSign = pending && (myTurn || (owner && !mine));
  const toPay = r.status === "approved" && r.kind === "advance" && handles;
  const open = deductions.filter((d) => !d.locked);
  // 自己的錢自己改 → 請核定人
  const canChange = handles && (owner || !mine);
  // 證明是個資:簽過的人之後就看不到了
  const proof = mine || handles || myTurn ? await hrFileUrl(r.proof_path) : null;
  const signature = await hrFileUrl(r.signature_path);
  const payer = toPay ? await payingCompany(r.applicant_id) : null;

  return (
    <div className="mx-auto max-w-7xl">
      <Crumbs current="申請單" />
      <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-primary md:text-3xl">
            {r.applicant}・{requestTitle(r)}
          </h1>
          <div className="mt-1 text-sm tabular-nums text-muted-foreground">
            {r.form_no} · {formatTW(r.submitted_at)} 送出
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <StatusPill request={r} deductions={deductions} />
          <span className="max-md:hidden print:hidden">
            <PrintButton />
          </span>
        </div>
      </div>

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-10">
        <div className="mb-7 min-w-0 space-y-6">
          <Facts request={r} proof={proof} signature={signature} />
          {canSign && (r.kind === "advance" ? <AdvanceCheck request={r} /> : <AllowanceCheck request={r} />)}
          {r.status === "paid" && <Deductions request={r} rows={deductions} />}
        </div>

        <div className="space-y-6">
          {canSign && (
            <section className="print:hidden">
              {!myTurn && (
                <p className="mb-3 text-sm text-muted-foreground">
                  現在等{REQUEST_STEP_LABEL[r.step!]}，你也可以直接核定。
                </p>
              )}
              <DecideForm id={r.id} step={r.step!} final={owner} />
            </section>
          )}
          {toPay && (
            <PayForm
              id={r.id}
              today={todayLocalDate()}
              transfer={`從${payer ? `「${payer}」` : "公司"}的帳戶，匯 ${yuan(r.amount)} 到本人的薪水帳戶`}
              plan={planText(advancePlan(r.amount, r.per ?? r.amount, await firstOpenMonth(todayLocalDate().slice(0, 7))))}
            />
          )}
          {canChange && r.status === "paid" && open.length > 0 && (
            <MoveDeduction id={r.id} open={open} per={r.per ?? r.amount} active={r.applicantActive} />
          )}
          {canChange && r.due > 0 && <ClearDue id={r.id} due={r.due} />}
          <Progress detail={detail} />
          {canChange && r.kind === "allowance" && r.status === "approved" && open.length > 0 && <UndoAllowance id={r.id} />}
          {mine && pending && (r.kind === "allowance" || approvals.length === 0) && <CancelRequest id={r.id} />}
        </div>
      </div>
    </div>
  );
}

/** 預支從哪一家公司的帳戶匯:今天的投保公司,沒登記就看員工名冊 */
async function payingCompany(employeeId: string): Promise<string | null> {
  const [insured, person] = await Promise.all([
    loadInsuredRows(),
    createServiceClient().from("employees").select("company").eq("id", employeeId).maybeSingle(),
  ]);
  const own = insured.filter((x) => x.employee_id === employeeId);
  return insuredCompanyOn(own, todayLocalDate(), (person.data?.company as string | null | undefined) ?? null);
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-4 px-4 py-3">
      <dt className="w-20 shrink-0 text-sm leading-6 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words text-base text-foreground">{children}</dd>
    </div>
  );
}

function Facts({ request: r, proof, signature }: { request: HrRequest; proof: string | null; signature: string | null }) {
  const kind = r.allowance ? allowanceOf(r.allowance) : null;
  return (
    <dl className="divide-y divide-divider rounded-lg border border-border bg-card">
      <Fact label="金額">
        <span className="text-xl font-semibold tabular-nums text-primary">{yuan(r.amount)}</span>
      </Fact>
      {r.reason && <Fact label="原因">{r.reason}</Fact>}
      {r.kind === "advance" && r.plan && <Fact label="怎麼扣回">{planText(r.plan)}</Fact>}
      {r.paid_on && <Fact label="匯款日期">{dayText(r.paid_on)}</Fact>}
      {kind?.date && r.event_on && <Fact label={kind.date}>{dayText(r.event_on)}</Fact>}
      {r.allowance === "refer" && (
        <Fact label="介紹誰">
          {r.friend ?? "—"}，滿 {r.friend_stage} 個月
        </Fact>
      )}
      {r.receipt !== null && <Fact label="收據金額">{yuan(r.receipt)}</Fact>}
      {r.note && <Fact label="備註">{r.note}</Fact>}
      {r.pay_month && <Fact label="怎麼發">併入 {monthText(r.pay_month)}薪水</Fact>}
      {proof && (
        <Fact label="證明">
          <a
            href={proof}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm text-primary hover:border-copper print:hidden"
          >
            打開{kind?.docs ?? "證明"}
          </a>
          <span className="hidden print:inline">有附</span>
        </Fact>
      )}
      {signature && (
        <Fact label="本人簽名">
          {/* 私有檔案的暫時連結,不走圖片最佳化 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={signature} alt={`${r.applicant}的簽名`} className="h-20 w-auto max-w-full" />
        </Fact>
      )}
    </dl>
  );
}

/** 簽核的人看的:這個月做到多少、上限、之前還欠多少。員工看不到 */
async function AdvanceCheck({ request: r }: { request: HrRequest }) {
  const s = await loadAdvanceStatus(r.applicant_id, r.id);
  if (!s) return null;
  const total = s.owed + r.amount;
  const over = total > s.limit;
  const rows: [string, string][] = [
    [`這個月已${s.daily ? "出工" : "在職"} ${s.days} 天`, `薪水 ${yuan(s.earned)}`],
    [`薪水的 ${s.settings.requests.advance_pct}%`, yuan(s.limit)],
    ["之前還沒扣回的", yuan(s.owed)],
    ["加上這次", yuan(total)],
  ];
  return (
    <section className={`rounded-lg border border-border border-l-4 bg-card p-4 ${over ? "border-l-warning" : "border-l-success"}`}>
      <h2 className="text-base font-semibold text-primary">
        {!over ? "沒有超過" : r.over_limit ? `超過 ${s.settings.requests.advance_pct}%，有還款計畫` : `超過 ${s.settings.requests.advance_pct}%，沒有還款計畫`}
      </h2>
      <dl className="mt-2 space-y-1 text-sm tabular-nums">
        {rows.map(([label, value], i) => (
          <div key={label} className={`flex justify-between gap-4 ${i === rows.length - 1 ? "border-t border-divider pt-1 font-semibold" : ""}`}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      {over && !r.over_limit && (
        <p className="mt-2 text-sm text-destructive">送出時沒有超過，現在超過了。請退回，請本人補還款計畫。</p>
      )}
      {!s.active && <p className="mt-2 text-sm text-destructive">這個人已經離職，請退回。</p>}
    </section>
  );
}

async function AllowanceCheck({ request: r }: { request: HrRequest }) {
  const box = "rounded-lg border border-border border-l-4 bg-card p-4 text-sm";
  if (r.allowance === "refer") {
    return <p className={`${box} border-l-warning text-foreground`}>核准前請確認：被介紹人經主管評估適用。</p>;
  }
  const now = await recheckAllowance(r);
  if (!now.ok) return <p className={`${box} border-l-destructive text-destructive`}>現在已經不符合資格：{now.reason}。請退回。</p>;
  if (now.amount < r.amount) {
    return <p className={`${box} border-l-warning text-foreground`}>照現在的規則是 {yuan(now.amount)}，核准會用這個金額。</p>;
  }
  return null;
}

function Deductions({ request: r, rows }: { request: HrRequest; rows: readonly Deduction[] }) {
  const left = leftToDeduct(rows);
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold text-primary">
        扣回
        <span className="ml-2 text-sm font-normal tabular-nums text-muted-foreground">
          {left > 0 ? `還沒扣 ${yuan(left)}` : r.due > 0 ? "" : "已扣完"}
        </span>
      </h2>
      {rows.length > 0 && (
        <ul className="divide-y divide-divider rounded-lg border border-border bg-card">
          {rows.map((d) => (
            <li key={d.month} className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-base tabular-nums">
              <span>{monthText(d.month)}</span>
              <span className="flex items-baseline gap-3">
                {d.locked && <span className="text-sm text-success">已扣</span>}
                {yuan(d.amount)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {r.due > 0 && <p className="mt-3 text-base text-destructive">薪水不夠扣，要另外還 {yuan(r.due)}</p>}
      {r.moves.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm tabular-nums text-muted-foreground">
          {r.moves.map((m, i) => (
            <li key={i}>
              {dayText(m.on)}{" "}
              {m.month
                ? `${m.by}改 ${monthText(m.month)}：${m.from.toLocaleString("zh-TW")} → ${yuan(m.to)}，${m.reason}`
                : `${m.reason} ${yuan(m.from)}（${m.by}）`}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const DECISION = {
  approved: { text: "通過", tone: "text-success" },
  rejected: { text: "退回", tone: "text-destructive" },
  undone: { text: "取消核准", tone: "text-warning-strong" },
};

function Progress({ detail: { request: r, approvals, signers } }: { detail: RequestDetail }) {
  const names = signers.length ? ` · ${signers.map((s) => s.name).join("、")}` : "";
  const rest = r.status === "pending" && r.step ? REQUEST_STEPS.slice(REQUEST_STEPS.indexOf(r.step)) : [];
  const toPay = r.status === "approved" && r.kind === "advance";
  if (approvals.length === 0 && rest.length === 0) return null;
  const card = "rounded-md border border-border bg-card p-3 text-sm";
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold text-primary">簽核進度</h2>
      <ol className="space-y-2">
        {approvals.map((a, i) => (
          <li key={i} className={card}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-semibold text-foreground">{REQUEST_STEP_LABEL[a.step]}</span>
              <span className="text-xs text-muted-foreground">{formatTW(a.created_at)}</span>
            </div>
            <div className={DECISION[a.decision].tone}>
              {DECISION[a.decision].text}
              {a.approver ? ` · ${a.approver}` : ""}
            </div>
            {a.comment && <p className="mt-1 whitespace-pre-line break-words text-foreground">{a.comment}</p>}
          </li>
        ))}
        {rest.map((step, i) => (
          <li key={step} className={card}>
            <div className="font-semibold text-foreground">{REQUEST_STEP_LABEL[step]}</div>
            <div className={i === 0 ? "text-warning-strong" : "text-muted-foreground"}>
              {i === 0 ? `等待簽核${names}` : "還沒輪到"}
            </div>
          </li>
        ))}
        {toPay && (
          <li className={card}>
            <div className="font-semibold text-foreground">匯款</div>
            <div className="text-warning-strong">等待匯款{names}</div>
          </li>
        )}
      </ol>
    </section>
  );
}
