import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/print-button";
import { formatTW } from "@/lib/datetime";
import { formHours, loadFormDetail, loadWaitingIds } from "@/lib/overtime/data";
import { OVERTIME_STEP_LABEL, type OvertimeStep } from "@/lib/overtime/form";
import { requirePage } from "@/lib/perms/page";
import { ItemLine, LATE_LABEL, StatusPill } from "../ui";
import { CancelForm, DecideForm } from "./buttons";

export const dynamic = "force-dynamic";

const STEPS: OvertimeStep[] = ["lead", "deputy", "owner"];

export default async function OvertimeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, perms } = await requirePage("/overtime/[id]");
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [detail, waiting] = await Promise.all([loadFormDetail(id), loadWaitingIds(actor.id)]);
  if (!detail) notFound();
  const { form, approvals, signers } = detail;

  const mine = form.applicant_id === actor.id;
  const myTurn = waiting.includes(form.id);
  const signedByMe = approvals.some((a) => a.approver_id === actor.id);
  // 讀取走 service role,所以誰能看在這裡擋:本人、輪到自己簽、自己簽過、核定人、有「全部人」權限
  if (!mine && !myTurn && !signedByMe && actor.role !== "owner" && !perms.has("overtime.all")) notFound();

  const pending = form.status === "pending" && form.step !== null;
  // 核定人不用等前面的人,可以直接核定
  const canSign = pending && !mine && (myTurn || actor.role === "owner");
  const early = canSign && !myTurn;

  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground print:hidden">
        <Link href="/overtime" className="hover:text-accent">
          加班
        </Link>
        <span className="mx-1.5">／</span>
        <span>加班單</span>
      </nav>
      <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-primary md:text-3xl">
            {form.applicant}的加班單
            <span className="ml-3 text-base font-normal tabular-nums text-muted-foreground">{formHours(form)} 小時</span>
          </h1>
          <div className="mt-1 text-sm tabular-nums text-muted-foreground">
            {form.form_no} · {formatTW(form.submitted_at)} 送出
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <StatusPill status={form.status} />
          {/* 手機上用不到 */}
          <span className="max-md:hidden print:hidden">
            <PrintButton />
          </span>
        </div>
      </div>

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-10">
        <section className="mb-7 min-w-0">
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {form.items.map((i) => (
              <li key={i.id} className="px-4 py-3 text-base">
                <ItemLine item={i} />
                {i.late && <span className="ml-2 text-sm font-medium text-warning-strong">{LATE_LABEL}</span>}
                <p className="mt-0.5 break-words text-sm text-foreground">{i.reason}</p>
              </li>
            ))}
          </ul>
          {form.note && <p className="mt-3 break-words text-sm text-foreground">備註：{form.note}</p>}
        </section>

        <div>
          {canSign && (
            <section className="mb-6 print:hidden">
              {early && (
                <p className="mb-3 text-sm text-muted-foreground">
                  現在等{OVERTIME_STEP_LABEL[form.step!]}，你也可以直接核定。
                </p>
              )}
              <DecideForm id={form.id} step={form.step!} final={actor.role === "owner"} />
            </section>
          )}
          <section className={pending || approvals.length > 0 ? "mb-7" : "hidden"}>
            <h2 className="mb-3 text-base font-semibold text-primary">簽核進度</h2>
            <ol className="space-y-2">
              {STEPS.map((step) => {
                const a = approvals.find((x) => x.step === step);
                const current = pending && form.step === step;
                // 跳過的關(沒有人、同一個人)結束後就不列,免得看起來像漏簽
                if (!a && !current && (!pending || STEPS.indexOf(step) < STEPS.indexOf(form.step!))) return null;
                return (
                  <li key={step} className="rounded-md border border-border bg-card p-3 text-sm">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <span className="font-semibold text-foreground">{OVERTIME_STEP_LABEL[step]}</span>
                      <span className="text-xs text-muted-foreground">{a ? formatTW(a.created_at) : ""}</span>
                    </div>
                    <div className={a ? (a.decision === "approved" ? "text-success" : "text-destructive") : current ? "text-warning-strong" : "text-muted-foreground"}>
                      {a
                        ? `${a.decision === "approved" ? "通過" : "退回"}${a.approver ? ` · ${a.approver}` : ""}`
                        : current
                          ? `等待簽核${signers.length ? ` · ${signers.map((s) => s.name).join("、")}` : ""}`
                          : "還沒輪到"}
                    </div>
                    {a?.comment && <p className="mt-1 whitespace-pre-line break-words text-foreground">{a.comment}</p>}
                  </li>
                );
              })}
            </ol>
          </section>

          {mine && pending && (
            <section className="mb-6 print:hidden">
              <CancelForm id={form.id} />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
