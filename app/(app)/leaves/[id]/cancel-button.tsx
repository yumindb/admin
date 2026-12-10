"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelLeaveAction } from "../actions";

export function CancelButton({ requestId }: { requestId: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function doCancel() {
    setError(null);
    startTransition(async () => {
      const res = await cancelLeaveAction({ requestId });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      router.refresh();
    });
  }

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="inline-flex h-11 items-center rounded-md border border-border bg-white px-5 text-sm text-foreground hover:border-destructive hover:text-destructive"
      >
        取消這份申請
      </button>
    );
  }

  return (
    <div className="rounded-md border border-border border-l-4 border-l-destructive bg-card p-4">
      <p className="text-sm text-destructive">
        確定要取消？取消後不可復原，要請假請重送新的一份。
      </p>
      {error && (
        <p className="mt-2 rounded-md border border-danger-line bg-white px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={doCancel}
          disabled={isPending}
          className="inline-flex h-11 items-center rounded-md bg-destructive px-5 text-sm font-semibold text-white hover:bg-danger-strong disabled:opacity-50"
        >
          {isPending ? "取消中…" : "確定取消"}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          className="inline-flex h-11 items-center rounded-md border border-border bg-white px-5 text-sm text-foreground hover:bg-surface"
        >
          再想想
        </button>
      </div>
    </div>
  );
}
