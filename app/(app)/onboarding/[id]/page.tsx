import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getCompanyShort } from "@/lib/companies";
import { todayLocalDate } from "@/lib/daily-log";
import { links } from "@/lib/links";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { onboardingAccess } from "@/lib/onboarding/access";
import { loadOnboarding, loadViews } from "@/lib/onboarding/data";
import { DOC_LABEL, FILES, insuranceRows, isFilling, joinMessage, maskTail, type FileKey } from "@/lib/onboarding/rules";
import { unseal } from "@/lib/onboarding/seal";
import { gradeName } from "@/lib/payroll/grades";
import { requirePage } from "@/lib/perms/page";
import { hrFileUrl } from "@/lib/requests/data";
import { RANK_LABEL } from "@/lib/requests/allowance";
import { assignUsernames } from "@/lib/staff/bulk";
import { JOB_LABEL } from "@/lib/staff/employees";
import { dayText, yuan } from "../../requests/ui";
import { HireButton } from "../hire-form";
import { PlainCard } from "../plain-rows";
import { PrivateCard } from "../reveal";
import { Card, Row } from "../rows";
import { OnboardingCrumbs, OnboardingPill } from "../ui";
import { Views } from "../views";
import { ApproveBox, ArriveBox, CancelLine, InsuranceBox, LinkBox, ProposeBox } from "./panel";

export const dynamic = "force-dynamic";

/** 一位新人的報到:左邊是他填的,右邊是現在要做的事 */
export default async function OnboardingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requirePage("/onboarding/[id]");
  const { id } = await params;
  const o = /^[0-9a-f-]{36}$/i.test(id) ? await loadOnboarding(id) : null;
  if (!o) notFound();
  const access = await onboardingAccess(actor);
  const today = todayLocalDate();
  const inHand = o.status === "review" || o.status === "approve" || o.status === "arrive";
  const showPrivate = inHand && access.review;
  const [secret, photo, views, h] = await Promise.all([
    unseal(showPrivate ? o.secret : null),
    showPrivate ? hrFileUrl(o.files.photo ?? null) : null,
    showPrivate ? loadViews({ onboarding: id }) : [],
    headers(),
  ]);
  const host = h.get("host") ?? "";
  const site = `${/^(localhost|127\.)/.test(host) ? "http" : "https"}://${host}`;
  const url = `${site}${links.join(o.token)}`;
  const fileLinks = (Object.keys(FILES) as FileKey[])
    .filter((k) => k !== "photo" && o.files[k] && (access.handle || k !== "health"))
    .map((k) => {
      const cert = /^cert(\d)$/.exec(k);
      return { text: cert ? (o.form.certs?.[Number(cert[1]) - 1]?.name ?? FILES[k]) : FILES[k], href: links.onboardingFile(id, k) };
    });
  const canSeePay = access.review && o.amount !== null;

  return (
    <div className="mx-auto max-w-7xl">
      <OnboardingCrumbs current={o.full_name} />
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-3 text-2xl font-semibold text-primary md:text-3xl">
            {o.full_name}
            <OnboardingPill status={o.status} />
          </h1>
          <p className="mt-1.5 text-base text-foreground">
            {getCompanyShort(o.company)}・{o.unit}・{o.title}・{o.employment_type === "daily" ? "日薪" : "月薪"}
          </p>
          <p className="text-sm tabular-nums text-muted-foreground">
            {o.hired_on ? `${dayText(o.hired_on)} 到職` : `預定 ${dayText(o.plan_on)} 到職`}・{JOB_LABEL[o.job_role]}・{RANK_LABEL[o.rank]}
          </p>
        </div>
        {isFilling(o.status) && (
          <HireButton
            id={id}
            today={today}
            initial={{
              name: o.full_name,
              company: o.company,
              unit: o.unit,
              title: o.title,
              jobRole: o.job_role,
              rank: o.rank,
              employmentType: o.employment_type,
              phone: o.phone,
              planOn: o.plan_on,
            }}
          />
        )}
      </div>

      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="order-2 min-w-0 space-y-8 lg:order-1">
          {showPrivate ? (
            <>
              {photo && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={photo} alt={`${o.full_name}的大頭照`} className="h-40 w-32 rounded-md border border-border bg-white object-cover" />
              )}
              <PlainCard v={o.form} />
              <PrivateCard
                of={{ onboarding: id }}
                masked={{ idno: maskTail(secret.idno), bank: secret.bank ?? "", account: maskTail(secret.account) }}
                files={fileLinks}
                health={access.handle ? "full" : "filled"}
              />
              {(o.form.certs?.length ?? 0) > 0 && (
                <Card title="其他證照">
                  {o.form.certs!.map((c, i) => (
                    <Row key={i} label={c.exp ? `到 ${dayText(c.exp)}` : "沒有期限"}>
                      {c.name}
                    </Row>
                  ))}
                </Card>
              )}
              <Views list={views} />
            </>
          ) : (
            <p className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center text-base text-foreground">
              {isFilling(o.status)
                ? "本人還沒送出。填好會通知審核的人"
                : o.status === "done"
                  ? access.handle
                    ? "已經到職，資料移到「員工資料」"
                    : "已經到職"
                  : o.status === "no_show"
                    ? "沒有來報到，填的資料和證件都刪掉了"
                    : "本人填的資料只有協理、會計和核定人看得到"}
              {o.status === "done" && access.handle && o.employee_id && (
                <Link href={links.employeeDetails(o.employee_id)} className="mt-3 block text-accent underline underline-offset-4">
                  看員工基本資料
                </Link>
              )}
            </p>
          )}
          {o.docs.length > 0 && access.review && (
            <section>
              <h2 className="mb-2 text-lg font-semibold text-primary">本人簽的文件</h2>
              <ul className="divide-y divide-divider rounded-lg border border-border bg-card">
                {o.docs.map((d) => (
                  <li key={d.kind}>
                    <Link href={links.onboardingPaper(id, d.kind)} className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 px-4 py-2 hover:bg-surface">
                      <span className="text-base text-primary">{DOC_LABEL[d.kind]}</span>
                      <span className="text-sm tabular-nums text-muted-foreground">{o.signed_on && `${dayText(o.signed_on)} 簽`}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <aside className="order-1 space-y-6 lg:sticky lg:top-24 lg:order-2">
          {o.return_reason && (o.status === "returned" || o.status === "review") && (
            <div className="rounded-md border border-border border-l-4 border-l-destructive bg-card px-4 py-3">
              <p className="text-sm font-medium text-destructive">{o.status === "review" ? "核定人退回" : "請本人改"}</p>
              <p className="mt-0.5 whitespace-pre-line text-base">{o.return_reason}</p>
            </div>
          )}
          {isFilling(o.status) && (
            <LinkBox
              id={id}
              url={url}
              message={joinMessage({ name: o.full_name, company: o.company, until: o.link_to, url })}
              until={dayText(o.link_to)}
              problem={o.tries >= 5 ? "末 4 碼試太多次，這個連結鎖住了。" : o.link_to < today ? "這個連結過期了。" : null}
            />
          )}
          {canSeePay && (o.status === "approve" || o.status === "arrive") && (
            <Card title="核定內容">
              <Row label={o.employment_type === "daily" ? "日薪" : "月薪"}>
                <span className="text-xl font-semibold tabular-nums text-primary">{yuan(o.amount!)}</span>
              </Row>
              {o.grade !== null && <Row label="職等">{gradeName(o.grade)}</Row>}
              <Row label="系統權限">{ROLE_LABEL[o.role!]}</Row>
              <Row label="帳號">{o.username}</Row>
              <Row label="勞健保">{getCompanyShort(o.insured_company)}</Row>
              <Row label="審核">{o.proposer && `${o.proposer.full_name}・${dayText(o.proposed_on!)}`}</Row>
              {o.approver && <Row label="核定">{`${o.approver.full_name}・${dayText(o.approved_on!)}`}</Row>}
            </Card>
          )}
          {o.status === "review" && access.review && (
            <ProposeBox
              id={id}
              daily={o.employment_type === "daily"}
              initial={{
                amount: o.amount,
                role: o.role ?? o.job_role,
                grade: o.grade,
                insuredCompany: o.insured_company,
                username: o.username ?? assignUsernames([{ username: "", phone: o.form.phone ?? o.phone }], [])[0],
              }}
              company={o.company}
            />
          )}
          {o.status === "approve" && access.approve && <ApproveBox id={id} name={o.full_name} />}
          {o.status === "arrive" && access.review && (
            <ArriveBox
              id={id}
              name={o.full_name}
              site={site}
              planOn={o.plan_on}
              today={today}
              canArrive={access.handle}
            />
          )}
          {o.status === "done" && o.hired_on && (
            <InsuranceBox id={id} rows={insuranceRows(o.hired_on, o.insurance, today)} today={today} canMark={access.handle} />
          )}
          {(isFilling(o.status) || showPrivate || (o.status === "no_show" && Object.keys(o.files).length > 0)) && (
            <CancelLine id={id} name={o.full_name} again={o.status === "no_show"} />
          )}
        </aside>
      </div>
    </div>
  );
}
