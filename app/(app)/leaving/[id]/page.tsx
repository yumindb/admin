import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/print-button";
import { todayLocalDate } from "@/lib/daily-log";
import { formatTW } from "@/lib/datetime";
import { canHandleLeaving } from "@/lib/leaving/access";
import { loadActivePeople, loadLeavingDetail, loadWaitingLeavingIds, type LeavingDetail, type PersonOption } from "@/lib/leaving/data";
import { closeDueLeavings, previewSettlement } from "@/lib/leaving/settle";
import { LEAVING_UNITS, handoverDone, noticeCheck, totalDebt, type Leaving } from "@/lib/leaving/types";
import { links } from "@/lib/links";
import { requirePage } from "@/lib/perms/page";
import { hrFileUrl } from "@/lib/requests/data";
import { REQUEST_STEPS, REQUEST_STEP_LABEL } from "@/lib/requests/types";
import { dayText, monthText, yuan } from "../../requests/ui";
import { LeavingCrumbs, LeavingPill } from "../ui";
import { CutDebt, HandoverEdit, LastDay, SignButton, TaskList, TrainEdit, TrainWaive, UndoLeaving } from "./buttons";
import { LeavingPaper } from "./paper";

export const dynamic = "force-dynamic";

export default async function LeavingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor } = await requirePage("/leaving/[id]");
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const handles = await canHandleLeaving(actor);
  if (handles) await closeDueLeavings();
  const [detail, waiting, people] = await Promise.all([
    loadLeavingDetail(id),
    loadWaitingLeavingIds(actor.id),
    handles ? loadActivePeople() : [],
  ]);
  if (!detail) notFound();
  const { leaving: l, signs } = detail;
  const myTurn = waiting.includes(l.id);
  // 讀取走 service role,所以誰能看在這裡擋:輪到自己簽收、自己簽過、會計與可處理薪資的人(含核定人)
  if (!handles && !myTurn && !signs.some((s) => s.signer_id === actor.id)) notFound();

  const canSign = l.step !== null && l.status !== "withdrawn" && (myTurn || actor.role === "owner");
  const canEdit = handles && l.status !== "withdrawn";
  const debt = totalDebt(l.hand);
  const signature = await hrFileUrl(l.signature_path);

  return (
    <div className="mx-auto max-w-7xl">
      <LeavingPaper detail={detail} signature={signature} />
      <div className="print:hidden">
        <LeavingCrumbs current={l.kind === "fire" ? "曠職離職" : "離職單"} />
        <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold text-primary md:text-3xl">{l.name}・離職</h1>
            <div className="mt-1 text-sm tabular-nums text-muted-foreground">
              {l.form_no} · {dayText(l.applied_on)} {l.kind === "fire" ? "登記" : "提出"}
              {detail.enteredBy && ` · ${detail.enteredBy}登記`}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <LeavingPill leaving={l} />
            <span className="max-md:hidden">
              <PrintButton />
            </span>
          </div>
        </div>

        <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-10">
          <div className="mb-7 min-w-0 space-y-7">
            <Facts detail={detail} signature={signature} />
            <HandoverSection leaving={l} people={people} canEdit={canEdit} />
            {handles && debt > 0 && (
              <section className="rounded-lg border border-border bg-card p-4">
                <h2 className="text-base font-semibold text-primary">
                  未清物共 <span className="tabular-nums">{yuan(debt)}</span>
                </h2>
                {detail.debtItem ? (
                  <p className="mt-1 text-sm tabular-nums text-muted-foreground">
                    {l.debt_ok_on && `${dayText(l.debt_ok_on)} 本人書面同意，`}從 {monthText(detail.debtItem.month)}薪水扣 {yuan(detail.debtItem.amount)}
                  </p>
                ) : (
                  canEdit && <CutDebt id={l.id} today={todayLocalDate()} total={debt} />
                )}
              </section>
            )}
            {handles && l.status !== "withdrawn" && <Settlement leaving={l} />}
          </div>

          <div className="space-y-6">
            {canSign && (
              <section>
                {!myTurn && (
                  <p className="mb-3 text-sm text-muted-foreground">現在等{REQUEST_STEP_LABEL[l.step!]}，你也可以直接簽收。</p>
                )}
                <SignButton id={l.id} step={l.step!} />
              </section>
            )}
            {l.status !== "withdrawn" && <TaskList id={l.id} tasks={l.tasks} canEdit={canEdit} />}
            <Progress detail={detail} />
            {canEdit && (
              <div className="flex flex-wrap gap-3">
                {l.status === "open" && (
                  <LastDay id={l.id} lastOn={l.last_on} appliedOn={l.applied_on} today={todayLocalDate()} />
                )}
                <UndoLeaving id={l.id} left={l.status === "left"} />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-4 px-4 py-3">
      <dt className="w-20 shrink-0 text-sm leading-6 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 whitespace-pre-line break-words text-base tabular-nums text-foreground">{children}</dd>
    </div>
  );
}

function Facts({ detail, signature }: { detail: LeavingDetail; signature: string | null }) {
  const { leaving: l, person } = detail;
  const notice = noticeCheck(l);
  return (
    <dl className="divide-y divide-divider rounded-lg border border-border bg-card">
      <Fact label="最後上班日">
        <span className="text-xl font-semibold text-primary">{dayText(l.last_on)}</span>
        {l.plan_on !== l.last_on && <span className="ml-3 text-sm text-muted-foreground">本人原本寫 {dayText(l.plan_on)}</span>}
      </Fact>
      {l.kind === "apply" && (
        <Fact label="預告期">
          {!notice ? (
            "沒有到職日，算不出來"
          ) : notice.short > 0 ? (
            <span className="text-warning-strong">
              要 {notice.need} 天前提出，只提前 {notice.given} 天，少 {notice.short} 天
            </span>
          ) : (
            `要 ${notice.need} 天前提出，提前了 ${notice.given} 天`
          )}
        </Fact>
      )}
      <Fact label="原因">{l.reason}</Fact>
      {l.note && <Fact label="說明">{l.note}</Fact>}
      {l.fire && (
        <>
          <Fact label="曠職">
            {l.fire.days.length} 天：{l.fire.days.map(dayText).join("、")}
          </Fact>
          <Fact label="通知本人">{l.fire.how}</Fact>
        </>
      )}
      {l.job && <Fact label="擔任工作">{l.job}</Fact>}
      <Fact label="到職日">{person.hiredOn ? dayText(person.hiredOn) : "還沒填"}</Fact>
      {person.company && <Fact label="公司">{person.company}</Fact>}
      {person.phone && <Fact label="電話">{person.phone}</Fact>}
      {signature && (
        <Fact label="本人簽名">
          {/* 私有檔案的暫時連結,不走圖片最佳化 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={signature} alt={`${l.name}的簽名`} className="h-20 w-auto max-w-full" />
        </Fact>
      )}
    </dl>
  );
}

function HandoverSection({ leaving: l, people, canEdit }: { leaving: Leaving; people: readonly PersonOption[]; canEdit: boolean }) {
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold text-primary">各單位移交</h2>
      <ul className="divide-y divide-divider rounded-lg border border-border bg-card">
        {LEAVING_UNITS.map((u) => {
          const h = l.hand[u];
          const done = handoverDone(h);
          return (
            <li key={u} className="flex items-start justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <p className="text-base text-foreground">
                  {u}
                  <span className={`ml-3 text-sm ${done ? "text-success" : "text-warning-strong"}`}>
                    {h?.skip ? "不用移交" : done ? "移交完成" : h?.items ? "還沒移交完" : "還沒填"}
                  </span>
                </p>
                {h?.items && <p className="whitespace-pre-line break-words text-sm text-foreground">{h.items}</p>}
                {h?.note && <p className="whitespace-pre-line break-words text-sm text-muted-foreground">{h.note}</p>}
                {(h?.receiver || h?.boss || h?.debt) && (
                  <p className="flex flex-wrap gap-x-4 text-sm tabular-nums text-muted-foreground">
                    {h.receiver && <span>接收人 {h.receiver}</span>}
                    {h.boss && <span>主管 {h.boss}</span>}
                    {h.debt ? <span>未清物 {yuan(h.debt)}</span> : null}
                  </p>
                )}
              </div>
              {canEdit && (
                <HandoverEdit id={l.id} unit={u} value={h} people={people.filter((p) => p.id !== l.employee_id)} debtLocked={l.debt_item_id !== null} />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 結清的錢(只給會計與可處理薪資的人) */
async function Settlement({ leaving: l }: { leaving: Leaving }) {
  const plan = l.settled ? null : await previewSettlement(l.employee_id, l.last_on);
  const s = l.settled;
  const month = s?.month ?? plan!.month;
  const annualDays = s ? s.annual_days : plan!.annualDays;
  const comp = s ? { hours: s.comp_hours ?? 0, amount: s.comp } : { hours: plan!.compHours, amount: plan!.comp };
  const advance = s ? s.advances.reduce((t, a) => t + a.amount, 0) : plan!.advance;
  const rows: [string, number][] = [];
  if (annualDays) rows.push([`沒休完的特休 ${annualDays} 天`, s ? s.annual : plan!.annual]);
  if (comp.amount > 0) rows.push([`沒休完的補休 ${comp.hours} 小時`, comp.amount]);
  for (const c of s?.cuts ?? []) rows.push([`曠職 ${c.days} 天（${monthText(c.month)}）`, -c.amount]);
  if (advance > 0) rows.push(["沒扣完的預支，一次扣回", -advance]);
  // 公司出錢進修:還沒離職照現在算;離職後看記下來的(可能改過扣多少)
  const due = plan?.train ?? [];
  if (!l.train_waived) for (const t of due) rows.push([`進修費用繳回：${t.name}`, -t.back]);
  const train = s?.train ?? null;
  const rest = train && !l.train_waived ? train.total - train.cut : 0;
  if (train && train.cut > 0) rows.push([`進修費用繳回：${train.rows.map((t) => t.name).join("、")}`, -train.cut]);
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold text-primary">
        {s ? "已結清" : "離職時會結清"}
        <Link href={links.payrollItems(month)} className="ml-3 text-sm font-normal text-accent underline underline-offset-4">
          算進 {monthText(month)}薪水
        </Link>
      </h2>
      {month > l.last_on.slice(0, 7) && (
        <p className="mb-3 rounded-md border border-border border-l-4 border-l-warning bg-card px-4 py-3 text-sm text-foreground">
          {monthText(l.last_on.slice(0, 7))}的薪水已經鎖定，改排在 {monthText(month)}補發，請核定人確認。
        </p>
      )}
      <div className="rounded-lg border border-border bg-card">
        {rows.length > 0 ? (
          <dl className="divide-y divide-divider">
            {rows.map(([label, amount]) => (
              <div key={label} className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-base tabular-nums">
                <dt className="text-foreground">{label}</dt>
                <dd className={amount < 0 ? "text-destructive" : "text-foreground"}>
                  {amount < 0 ? "−" : ""}
                  {yuan(Math.abs(amount))}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="px-4 py-3 text-base text-muted-foreground">沒有特休、補休、預支要結</p>
        )}
        {(due.length > 0 || train) && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-divider px-4 py-2">
            {train && (
              <p className={`text-sm tabular-nums ${rest > 0 && !train.repaid_on ? "text-warning-strong" : "text-muted-foreground"}`}>
                {l.train_waived
                  ? "公司的原因離職，進修費用不用繳回"
                  : rest === 0
                    ? "進修費用全部從薪水扣"
                    : `進修費用還有 ${yuan(rest)}${train.repaid_on ? `，本人 ${dayText(train.repaid_on)} 還清` : "，要本人另外還"}`}
              </p>
            )}
            {train ? (
              <TrainEdit id={l.id} train={train} waived={l.train_waived} today={todayLocalDate()} />
            ) : (
              <TrainWaive id={l.id} waived={l.train_waived} />
            )}
          </div>
        )}
        {annualDays === null && (
          <p className="border-t border-divider px-4 py-3 text-sm text-warning-strong">
            {s ? "離職時沒有到職日，特休沒有算。要補的話請到「加減項」手動加。" : "沒有到職日，算不出特休。請先到「人員管理」補上。"}
          </p>
        )}
        {plan && !plan.monthly && (
          <p className="border-t border-divider px-4 py-3 text-sm text-muted-foreground">日薪人員的特休現在還沒有算。</p>
        )}
      </div>
    </section>
  );
}

function Progress({ detail: { leaving: l, signs, signers } }: { detail: LeavingDetail }) {
  const rest = l.step ? REQUEST_STEPS.slice(REQUEST_STEPS.indexOf(l.step)) : [];
  if (signs.length === 0 && rest.length === 0) return null;
  const card = "rounded-md border border-border bg-card p-3 text-sm";
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold text-primary">簽收進度</h2>
      <ol className="space-y-2">
        {signs.map((s, i) => (
          <li key={i} className={card}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-semibold text-foreground">{REQUEST_STEP_LABEL[s.step]}</span>
              <span className="text-xs tabular-nums text-muted-foreground">{formatTW(s.created_at)}</span>
            </div>
            <div className="text-success">已簽收{s.signer ? ` · ${s.signer}` : ""}</div>
          </li>
        ))}
        {rest.map((step, i) => (
          <li key={step} className={card}>
            <div className="font-semibold text-foreground">{REQUEST_STEP_LABEL[step]}</div>
            <div className={i === 0 ? "text-warning-strong" : "text-muted-foreground"}>
              {i === 0 ? `等待簽收${signers.length ? ` · ${signers.map((s) => s.name).join("、")}` : ""}` : "還沒輪到"}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
