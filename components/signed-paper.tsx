import { HandbookText } from "@/app/(app)/certs/handbook/text";
import { PrintButton } from "@/components/print-button";
import { loadSignedDoc, type Onboarding } from "@/lib/onboarding/data";
import { DOC_LABEL, fillDoc, type DocKind } from "@/lib/onboarding/rules";
import { hrFileUrl } from "@/lib/requests/data";

/** 本人報到時簽的一份文件:當時那一版的內容+簽名,可以印。沒簽過這一種回 null */
export async function SignedPaper({ row, kind }: { row: Onboarding; kind: DocKind }) {
  const doc = row.docs.find((d) => d.kind === kind);
  if (!doc) return null;
  const [body, sign] = await Promise.all([loadSignedDoc(doc), hrFileUrl(row.sign_path)]);
  return (
    <div className="max-w-3xl">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-primary md:text-3xl">{DOC_LABEL[kind]}</h1>
          <p className="mt-1 text-sm tabular-nums text-muted-foreground">
            {row.company}・{doc.version.replaceAll("-", "/")} 版
          </p>
        </div>
        <div className="print:hidden">
          <PrintButton />
        </div>
      </div>
      <div className="rounded-lg border border-border bg-card p-5 print:border-0 print:p-0">
        {body ? (
          <HandbookText body={fillDoc(body, { company: row.company, name: row.full_name, unit: row.unit, title: row.title })} />
        ) : (
          <p className="text-base">找不到這一版的內容</p>
        )}
        <div className="mt-8 flex flex-wrap items-end justify-between gap-4 break-inside-avoid border-t border-divider pt-5">
          <div>
            <p className="text-sm text-muted-foreground">本人簽名</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {sign && <img src={sign} alt={`${row.full_name}的簽名`} className="mt-1 h-24 max-w-64 object-contain" />}
          </div>
          <p className="text-base tabular-nums">
            {row.full_name}・{row.signed_on?.replaceAll("-", "/")}
          </p>
        </div>
      </div>
    </div>
  );
}
