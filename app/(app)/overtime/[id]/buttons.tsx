"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { OvertimeStep } from "@/lib/overtime/form";
import { cancelOvertimeAction, decideOvertimeAction } from "../actions";

/** 通過 / 退回。意見共用一格:通過選填、退回必填 */
export function DecideForm({ id, step, final }: { id: string; step: OvertimeStep; final: boolean }) {
  const router = useRouter();
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function decide(approve: boolean) {
    if (!approve && comment.trim().length < 2) {
      setError("退回要寫原因（至少 2 個字）");
      return;
    }
    setError(null);
    start(async () => {
      const res = await decideOvertimeAction({ id, step, approve, comment: comment.trim() || undefined });
      if (res.ok) toast.success(approve ? (final ? "已核准" : "已通過，送下一關") : "已退回");
      else setError(res.error);
      router.refresh();
    });
  }

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <label className="block text-sm font-medium text-foreground">
        意見（退回一定要寫）
        <textarea
          rows={2}
          value={comment}
          maxLength={500}
          onChange={(e) => setComment(e.target.value)}
          className="mt-1.5 block w-full resize-y rounded-md border border-border bg-white px-3 py-2.5 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
        />
      </label>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      <div className="mt-3 grid grid-cols-2 gap-3">
        <button
          type="button"
          disabled={pending}
          onClick={() => decide(false)}
          className="h-12 rounded-md border border-border bg-white text-base text-destructive hover:border-destructive disabled:opacity-50"
        >
          退回
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => decide(true)}
          className="h-12 rounded-md bg-primary text-base font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          {pending ? "處理中…" : final ? "核准" : "通過"}
        </button>
      </div>
    </div>
  );
}

export function CancelForm({ id }: { id: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-11 items-center rounded-md border border-border bg-white px-5 text-sm text-foreground hover:border-destructive hover:text-destructive"
      >
        取消這張加班單
      </button>
      <ConfirmDialog
        open={open}
        title="取消這張加班單"
        description="取消後不能復原，要加班得重新送一張。"
        confirmText="取消加班單"
        cancelText="先不要"
        danger
        pending={pending}
        onCancel={() => setOpen(false)}
        onConfirm={() =>
          start(async () => {
            const res = await cancelOvertimeAction({ id });
            if (res.ok) toast.success("已取消");
            else toast.error(res.error);
            setOpen(false);
            router.refresh();
          })
        }
      />
    </>
  );
}
