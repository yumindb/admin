"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { HANDBOOK_CHANGES_MAX, HANDBOOK_MAX } from "@/lib/certs/rules";
import { area, label, main, useRun } from "../../../leaving/controls";
import { publishHandbookAction } from "../../actions";
import { HandbookText } from "../text";

export function HandbookEditor({ baseId, body: initial }: { baseId: string | null; body: string }) {
  const router = useRouter();
  const [body, setBody] = useState(initial);
  const [changes, setChanges] = useState("");
  const [asking, setAsking] = useState(false);
  const { run, pending, error, setError } = useRun();

  function next() {
    if (!body.trim()) return setError("守則內容是空的");
    if (baseId && body.trim() === initial.trim()) return setError("內容沒有改到");
    if (baseId && !changes.trim()) return setError("要寫這次改了什麼，員工簽之前看得到");
    setError(null);
    setAsking(true);
  }

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
      <div className="space-y-4">
        <label className={label}>
          守則內容（一行一條；標題前面加 #）
          <textarea
            value={body}
            maxLength={HANDBOOK_MAX}
            rows={22}
            placeholder={"# 員工應遵守下列規定\n準時上下班。\n愛護公司財物。"}
            onChange={(e) => setBody(e.target.value)}
            className={`${area} leading-7`}
          />
        </label>
        {baseId && (
          <label className={label}>
            這次改了什麼（員工簽名前會看到）
            <textarea value={changes} maxLength={HANDBOOK_CHANGES_MAX} rows={3} onChange={(e) => setChanges(e.target.value)} className={area} />
          </label>
        )}
        {error && !asking && <p className="text-sm text-destructive">{error}</p>}
        <button type="button" onClick={next} disabled={pending} className={`${main} w-full sm:w-auto`}>
          發布新版
        </button>
      </div>
      <section>
        <h2 className="mb-3 text-sm font-medium text-muted-foreground">員工看到的樣子</h2>
        <div className="rounded-lg border border-border bg-card p-5">
          <HandbookText body={body} />
        </div>
      </section>
      <ConfirmDialog
        open={asking}
        title="發布新版的員工守則？"
        description="每個人都要重新看過、簽名，也都會收到消息。舊版和之前的簽名會留著。"
        confirmText="發布"
        pending={pending}
        onConfirm={() =>
          run(
            () => publishHandbookAction({ baseId, body, changes }),
            "已發布",
            () => router.push("/certs?view=handbook"),
          )
        }
        onCancel={() => setAsking(false)}
      >
        {error && <p className="text-sm text-destructive">{error}</p>}
      </ConfirmDialog>
    </div>
  );
}
