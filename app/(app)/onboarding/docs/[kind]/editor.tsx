"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { HandbookText } from "@/app/(app)/certs/handbook/text";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DOC_BLANKS, DOC_LABEL, DOC_MAX, fillDoc, type HrDocKind } from "@/lib/onboarding/rules";
import { area, label, main, useRun } from "../../../leaving/controls";
import { publishHrDocAction } from "../../actions";

const SAMPLE = { company: "○○公司", name: "王小明", unit: "○○處", title: "○○" };

export function DocEditor({ kind, baseId, body: initial }: { kind: HrDocKind; baseId: string | null; body: string }) {
  const router = useRouter();
  const [body, setBody] = useState(initial);
  const [asking, setAsking] = useState(false);
  const { run, pending, error, setError } = useRun();
  function next() {
    if (!body.trim()) return setError("內容是空的");
    if (body.trim() === initial.trim()) return setError("內容沒有改到");
    setError(null);
    setAsking(true);
  }
  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
      <div className="space-y-4">
        <label className={label}>
          內容（一行一條；標題前面加 #）
          <textarea value={body} maxLength={DOC_MAX} rows={22} onChange={(e) => setBody(e.target.value)} className={`${area} leading-7`} />
        </label>
        <p className="text-sm text-muted-foreground">{DOC_BLANKS.join(" ")} 會自動換成那個人的。</p>
        {error && !asking && <p className="text-sm text-destructive">{error}</p>}
        <button type="button" onClick={next} disabled={pending} className={`${main} w-full sm:w-auto`}>
          發布新版
        </button>
      </div>
      <section>
        <h2 className="mb-3 text-sm font-medium text-muted-foreground">新人看到的樣子</h2>
        <div className="rounded-lg border border-border bg-card p-5">
          <HandbookText body={fillDoc(body, SAMPLE)} />
        </div>
      </section>
      <ConfirmDialog
        open={asking}
        title={`發布新版的${DOC_LABEL[kind]}？`}
        description="之後報到的人看到新版。已經簽過的人留原來那一版，不用重簽。"
        confirmText="發布"
        pending={pending}
        onConfirm={() => run(() => publishHrDocAction({ kind, baseId, body }), "已發布", () => router.push("/onboarding?view=docs"))}
        onCancel={() => setAsking(false)}
      >
        {error && <p className="text-sm text-destructive">{error}</p>}
      </ConfirmDialog>
    </div>
  );
}
