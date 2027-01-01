import { notFound, redirect } from "next/navigation";
import { DetailDiff } from "@/components/detail-diff";
import { PrintButton } from "@/components/print-button";
import { getCompanyShort } from "@/lib/companies";
import { todayLocalDate } from "@/lib/daily-log";
import { links } from "@/lib/links";
import { onboardingAccess } from "@/lib/onboarding/access";
import { loadDetails, loadEdits, loadViews } from "@/lib/onboarding/data";
import { diffLines } from "@/lib/onboarding/diff";
import { FILES, KEPT_FILES, maskTail } from "@/lib/onboarding/rules";
import { unseal } from "@/lib/onboarding/seal";
import { hasPayrollAccess } from "@/lib/payroll/access";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { requirePage } from "@/lib/perms/page";
import { hrFileUrl } from "@/lib/requests/data";
import { createServiceClient } from "@/lib/supabase/server";
import { dayText, yuan } from "../../../requests/ui";
import { PlainCard } from "../../plain-rows";
import { PrivateCard } from "../../reveal";
import { Card, Row } from "../../rows";
import { OnboardingCrumbs } from "../../ui";
import { Views } from "../../views";
import { DecideEdit } from "./decide";

export const dynamic = "force-dynamic";

/** 員工基本資料卡。個資,只有會計以上;完整號碼、健康資料、證件要按了才看得到,會留紀錄 */
export default async function EmployeeDetailsPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requirePage("/onboarding/people/[id]");
  if (!(await onboardingAccess(actor)).handle) redirect("/onboarding");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = createServiceClient();
  const money = await hasPayrollAccess(actor);
  const [{ data: e }, { details }, edits, views, pay] = await Promise.all([
    db.from("employees").select("full_name, company, unit, title, hired_on, phone").eq("id", id).maybeSingle(),
    loadDetails(id),
    loadEdits(id),
    loadViews({ employee: id }),
    money ? db.from("employee_pay_profiles").select("*").eq("user_id", id).returns<PayProfile[]>() : null,
  ]);
  if (!e) notFound();
  const open = edits.find((x) => x.status === "review");
  const past = edits.filter((x) => x.status !== "review");
  const [secret, openNext, openOld, photo] = await Promise.all([
    unseal(details?.secret),
    unseal(open?.next_secret),
    unseal(open?.old_secret),
    hrFileUrl(details?.files.photo ?? null),
  ]);
  const today = todayLocalDate();
  const profile = pay?.data ? payProfileOn(pay.data, today) : null;
  const bank = open?.secret_keys.some((k) => k === "bank" || k === "account") ?? false;

  return (
    <div className="mx-auto max-w-7xl">
      <OnboardingCrumbs current={e.full_name as string} view="people" />
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-4">
          {photo && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photo} alt={`${e.full_name}的大頭照`} className="h-32 w-24 shrink-0 rounded-md border border-border bg-white object-cover" />
          )}
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-semibold text-primary md:text-3xl">{e.full_name as string}</h1>
            <p className="mt-1.5 text-base">{[getCompanyShort(e.company as string | null), e.unit, e.title].filter(Boolean).join("・")}</p>
            <p className="text-sm tabular-nums text-muted-foreground">{e.hired_on ? `${dayText(e.hired_on as string)} 到職` : "還沒填到職日"}</p>
          </div>
        </div>
        <div className="print:hidden">
          <PrintButton />
        </div>
      </div>

      <div className={`grid grid-cols-1 items-start gap-8 print:block print:space-y-6 ${open ? "lg:grid-cols-[minmax(0,1fr)_26rem]" : ""}`}>
        <div className="order-2 min-w-0 space-y-8 lg:order-1">
          {details ? (
            <div className={`grid grid-cols-1 items-start gap-8 ${open ? "" : "lg:grid-cols-2"}`}>
              <PlainCard v={details.form} />
              <div className="space-y-8">
                <PrivateCard
                  of={{ employee: id }}
                  masked={{ idno: maskTail(secret.idno), bank: secret.bank ?? "", account: maskTail(secret.account) }}
                  files={KEPT_FILES.filter((k) => k !== "photo" && details.files[k]).map((k) => ({ text: FILES[k], href: links.employeeDetailsFile(id, k) }))}
                  health="full"
                />
                {money && profile && (
                  <Card title="待遇">
                    <Row label={profile.employment_type === "daily" ? "日薪" : "月薪"}>
                      <span className="tabular-nums">{yuan(profile.amount)}</span>
                    </Row>
                    <Row label="從哪天起">{dayText(profile.effective_from)}</Row>
                  </Card>
                )}
              </div>
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center text-base">
              還沒填基本資料。請本人到「我的資料 → 基本資料」填，送出後在這裡確認。
            </p>
          )}
          {past.length > 0 && (
            <details className="print:hidden">
              <summary className="flex min-h-11 cursor-pointer items-center text-sm text-muted-foreground hover:text-foreground">更新紀錄 {past.length} 次</summary>
              <ul className="mt-1 divide-y divide-divider rounded-lg border border-border bg-card text-sm">
                {await Promise.all(
                  past.map(async (x) => {
                    const lines = x.status === "done" ? diffLines(x, await unseal(x.next_secret), await unseal(x.old_secret)) : [];
                    return (
                      <li key={x.id} className="px-4 py-3">
                        <p className="flex flex-wrap gap-x-3 tabular-nums text-muted-foreground">
                          <span>{dayText(x.submitted_on)} 送出</span>
                          <span>
                            {x.decided_on && dayText(x.decided_on)} {x.decider?.full_name} {x.status === "done" ? "確認" : "退回"}
                          </span>
                        </p>
                        {x.status === "rejected" ? (
                          <p className="text-base">退回原因：{x.reason}</p>
                        ) : lines.length > 0 ? (
                          <DetailDiff lines={lines} />
                        ) : (
                          <p className="text-base">換了附件</p>
                        )}
                      </li>
                    );
                  }),
                )}
              </ul>
            </details>
          )}
          <Views list={views} />
        </div>
        {open && (
          <aside className="order-1 rounded-lg border border-border border-l-4 border-l-copper bg-card p-5 lg:sticky lg:top-24 lg:order-2 print:hidden">
            <h2 className="text-lg font-semibold text-primary">{details ? "本人送的更新" : "本人第一次填"}</h2>
            <p className="text-sm tabular-nums text-muted-foreground">{dayText(open.submitted_on)} 送出</p>
            <div className="mt-2">
              <DetailDiff lines={diffLines(open, openNext, openOld)} />
            </div>
            {Object.keys(open.files).length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {(Object.keys(open.files) as (keyof typeof FILES)[]).map((k) => (
                  <a
                    key={k}
                    href={`${links.employeeDetailsFile(id, k)}?edit=1`}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm text-primary hover:border-copper"
                  >
                    看{FILES[k]}
                  </a>
                ))}
              </div>
            )}
            {bank && (
              <p className="mt-4 border-l-4 border-l-warning pl-3 text-base text-foreground">
                {details
                  ? `要換薪水帳戶：先打原本留的電話（${details.form.phone ?? e.phone ?? "沒有留"}）跟本人確認，再按確認。`
                  : "薪水帳戶跟存摺封面核對，要是本人的。"}
              </p>
            )}
            <DecideEdit employeeId={id} editId={open.id} own={id === actor.id && actor.role !== "owner"} bank={bank && details !== null} />
          </aside>
        )}
      </div>
    </div>
  );
}
