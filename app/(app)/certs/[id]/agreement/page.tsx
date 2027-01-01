import { notFound } from "next/navigation";
import { PrintButton } from "@/components/print-button";
import { certAccess } from "@/lib/certs/access";
import { loadCert } from "@/lib/certs/data";
import { agreementClauses } from "@/lib/certs/rules";
import { requirePage } from "@/lib/perms/page";
import { hrFileUrl } from "@/lib/requests/data";
import { createServiceClient } from "@/lib/supabase/server";
import { dayText, yuan } from "../../../requests/ui";
import { AgreeAndSign } from "../../controls";
import { CertCrumbs } from "../../ui";

export const dynamic = "force-dynamic";

/** 訓練服務約定書:本人看完簽名;本人、會計、協理、核定人之後可以看、可以印 */
export default async function AgreementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor } = await requirePage("/certs/[id]/agreement");
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const found = await loadCert(id);
  if (!found?.cert.bound) notFound();
  const { cert: c, signPath } = found;
  const mine = c.employee_id === actor.id;
  if (!mine && !(await certAccess(actor))) notFound();
  const [{ data: person }, signature] = await Promise.all([
    createServiceClient().from("employees").select("company").eq("id", c.employee_id).maybeSingle(),
    hrFileUrl(signPath),
  ]);
  const rows: [string, string][] = [
    ["姓名", c.person],
    ["課程或檢定", c.name],
    ["公司負擔費用", yuan(c.cost)],
    ["約定服務", `${c.years} 年，從取得證照那天起算`],
  ];
  return (
    <div className="mx-auto max-w-3xl print:text-black">
      <CertCrumbs current="訓練服務約定書" />
      <div className="mb-6 flex items-start justify-between gap-3">
        <div className="min-w-0 print:w-full print:text-center">
          {person?.company && <p className="hidden text-base print:block">{person.company as string}</p>}
          <h1 className="text-2xl font-semibold text-primary md:text-3xl print:text-2xl print:text-black">訓練服務約定書</h1>
        </div>
        <span className="max-md:hidden print:hidden">
          <PrintButton />
        </span>
      </div>
      <dl className="divide-y divide-divider rounded-lg border border-border bg-card print:rounded-none print:border-black">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-4 px-4 py-3">
            <dt className="w-28 shrink-0 text-sm leading-6 text-muted-foreground print:text-black">{k}</dt>
            <dd className="min-w-0 flex-1 break-words text-base tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <ol className="mt-6 list-outside list-decimal space-y-3 pl-6 text-base leading-7">
        {agreementClauses(c).map((t) => (
          <li key={t} className="pl-1">
            {t}
          </li>
        ))}
      </ol>
      <section className="mt-8 border-t border-border pt-6">
        {c.agreed_on ? (
          <div>
            <p className="text-sm tabular-nums text-muted-foreground print:text-black">本人簽名　{dayText(c.agreed_on)}</p>
            {signature && (
              // 私有檔案的暫時連結,不走圖片最佳化
              // eslint-disable-next-line @next/next/no-img-element
              <img src={signature} alt={`${c.person}的簽名`} className="mt-2 h-24 w-auto max-w-full" />
            )}
          </div>
        ) : mine ? (
          <AgreeAndSign accountId={actor.id} what="agreement" id={c.id} text="我看過了，同意以上約定" />
        ) : (
          <p className="text-base text-warning-strong">本人還沒簽名</p>
        )}
      </section>
    </div>
  );
}
