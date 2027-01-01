"use client";

import { useRef, useState } from "react";
import { Modal } from "@/components/payroll/modal";
import { SignPad, type SignPadHandle } from "@/components/sign-pad";
import { leavingProblem } from "@/lib/leaving/types";
import { useBodyScrollLock } from "@/lib/use-modal-behavior";
import { submitMyLeavingAction } from "../../leaving/actions";
import { useRun } from "../../leaving/controls";
import { EMPTY_LEAVING, LeavingFields, type LeavingValues } from "../../leaving/leaving-fields";

const big =
  "block h-14 w-full rounded-md bg-primary text-lg font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary/90 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50";

export function LeavingForm({ accountId, today }: { accountId: string; today: string }) {
  const [value, setValue] = useState<LeavingValues>(EMPTY_LEAVING);
  const [error, setError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);

  function next() {
    const problem = leavingProblem({ appliedOn: today, ...value });
    setError(problem);
    if (!problem) setSigning(true);
  }

  return (
    <div className="max-w-xl space-y-4">
      <LeavingFields
        value={value}
        min={today}
        onChange={(v) => {
          setError(null);
          setValue(v);
        }}
      />
      {error && (
        <p className="rounded-md border border-border border-l-4 border-l-destructive bg-card px-3 py-2 text-sm text-destructive">{error}</p>
      )}
      <button type="button" onClick={next} className={big}>
        下一步：簽名
      </button>
      {signing && <SignSheet accountId={accountId} value={value} onClose={() => setSigning(false)} />}
    </div>
  );
}

function SignSheet({ accountId, value, onClose }: { accountId: string; value: LeavingValues; onClose: () => void }) {
  const sig = useRef<SignPadHandle>(null);
  const { run, pending, error, setError } = useRun();
  useBodyScrollLock(true);

  function submit() {
    const signature = sig.current?.read();
    if (!signature) return setError("還沒簽名");
    run(() => submitMyLeavingAction({ ...value, signature }), "已送出離職申請", onClose);
  }

  return (
    <Modal
      wide
      title="確認並簽名"
      subtitle="送出就算提出離職，要收回得請辦公室辦理"
      onClose={pending ? () => {} : onClose}
      footer={
        <button type="button" onClick={submit} disabled={pending} className={big}>
          {pending ? "送出中…" : "送出離職申請"}
        </button>
      }
    >
      <dl className="mb-4 space-y-2 text-base">
        {(
          [
            ["最後上班日", value.planOn.replaceAll("-", "/")],
            ["原因", value.reason],
            ["說明", value.note.trim()],
          ] as const
        )
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k} className="flex gap-3">
              <dt className="w-24 shrink-0 text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words">{v}</dd>
            </div>
          ))}
      </dl>
      <SignPad ref={sig} accountId={accountId} disabled={pending} />
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
    </Modal>
  );
}
