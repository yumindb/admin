"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { FEEDBACK_STATUSES, FEEDBACK_STATUS_LABEL, type FeedbackStatus } from "@/lib/monitor/feedback";
import { setFeedbackStatusAction } from "./actions";

/** 問題回報的狀態切換(新 / 已看 / 已處理)— 按了立刻存 */
export function StatusControl({ id, status }: { id: string; status: FeedbackStatus }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const change = (next: FeedbackStatus) => {
    if (next === status || pending) return;
    startTransition(async () => {
      const res = await setFeedbackStatusAction({ id, status: next });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      router.refresh();
    });
  };

  return (
    <div className="inline-flex overflow-hidden rounded-md border border-border" role="radiogroup" aria-label="處理狀態">
      {FEEDBACK_STATUSES.map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={s === status}
          disabled={pending}
          onClick={() => change(s)}
          className={`min-h-9 border-r border-border px-3 text-sm transition-colors last:border-r-0 disabled:opacity-60 ${
            s === status ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-surface"
          }`}
        >
          {FEEDBACK_STATUS_LABEL[s]}
        </button>
      ))}
    </div>
  );
}
