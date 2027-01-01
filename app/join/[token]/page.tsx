import type { Metadata } from "next";
import { HandbookText } from "@/app/(app)/certs/handbook/text";
import { todayLocalDate } from "@/lib/daily-log";
import { loadCurrentDocs, missingDocs } from "@/lib/onboarding/data";
import { joinGate } from "@/lib/onboarding/join";
import { DOC_LABEL, docsFor, fillDoc, type FileKey } from "@/lib/onboarding/rules";
import { unseal } from "@/lib/onboarding/seal";
import { AskLast4 } from "./ask";
import { JoinForm } from "./join-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "新人報到｜裕民工務" };

const NOTE = {
  gone: { title: "這個連結不能用", text: "可能過期了，或公司換了新的連結。請聯絡公司。" },
  locked: { title: "這個連結鎖住了", text: "手機末 4 碼試太多次。請聯絡公司重新給一個連結。" },
  sent: { title: "已經送出了", text: "公司會審核你的資料，有問題會再聯絡你。要改資料也請聯絡公司。" },
};

/** 新人報到(不用登入):輸手機末 4 碼 → 分四步填資料、上傳證件、看文件簽名。只看得到自己這一份 */
export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const gate = await joinGate(token);
  return (
    <div className="flex-1 bg-background">
      <header className="bg-primary text-primary-foreground">
        <div className="mx-auto flex h-14 max-w-2xl items-center gap-3 px-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/yumin-badge.svg" alt="" className="size-8" />
          <span className="text-base font-semibold">新人報到</span>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 py-6">
        {gate.state === "open" ? <Open gate={gate} token={token} /> : gate.state === "ask" ? <AskLast4 token={token} /> : <Note {...NOTE[gate.state]} />}
      </main>
    </div>
  );
}

function Note({ title, text }: { title: string; text: string }) {
  return (
    <div className="rounded-md border border-border bg-card px-5 py-10 text-center">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="mt-2 text-base text-muted-foreground">{text}</p>
    </div>
  );
}

async function Open({ gate, token }: { gate: Extract<Awaited<ReturnType<typeof joinGate>>, { state: "open" }>; token: string }) {
  const { row } = gate;
  const [docs, secret] = await Promise.all([loadCurrentDocs(), unseal(row.secret)]);
  if (missingDocs(docs, row.employment_type).length > 0) return <Note title="還不能填" text="公司的文件還沒放齊，請聯絡公司。" />;
  const { certs, ...plain } = row.form;
  return (
    <>
      <h1 className="text-2xl font-semibold">{row.full_name}，歡迎加入</h1>
      <p className="mt-1 text-base text-muted-foreground">
        {row.company}・{row.unit}・{row.title}。大約 10 分鐘填完，每一步都會存起來，可以分次填。
      </p>
      {row.status === "returned" && row.return_reason && (
        <div className="mt-4 rounded-md border border-border border-l-4 border-l-destructive bg-card px-4 py-3">
          <p className="text-sm font-medium text-destructive">公司請你改</p>
          <p className="mt-0.5 whitespace-pre-line text-base text-foreground">{row.return_reason}</p>
        </div>
      )}
      <JoinForm
        token={token}
        today={todayLocalDate()}
        returned={row.status === "returned"}
        values={{ phone: row.phone, ...plain, ...secret }}
        certs={certs ?? []}
        files={Object.keys(row.files) as FileKey[]}
        docs={docsFor(row.employment_type).map((kind) => {
          const d = docs.get(kind)!;
          const body = fillDoc(d.body, { company: row.company, name: row.full_name, unit: row.unit, title: row.title });
          return { kind, id: d.id, title: DOC_LABEL[kind], text: <HandbookText body={body} /> };
        })}
      />
    </>
  );
}
