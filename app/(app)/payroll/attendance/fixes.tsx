"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FIX_REASONS } from "@/lib/day-check/rules";
import type { NeedReason } from "./actions";

/** 改了會影響薪水的出勤 → 問一次原因,這次存的都用同一個 */
export function ReasonDialog({
  list,
  pending,
  onSave,
  onCancel,
}: {
  list: NeedReason[];
  pending: boolean;
  onSave: (reason: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <ConfirmDialog
      open
      title={`為什麼改${list.length > 1 ? `這 ${list.length} 個人` : list[0].name}的出勤？`}
      confirmText={pending ? "儲存中…" : "儲存"}
      cancelText="回去看"
      pending={pending}
      confirmDisabled={reason.trim().length < 2}
      onConfirm={() => onSave(reason.trim())}
      onCancel={onCancel}
    >
      <ul className="mb-4 max-h-40 space-y-1 overflow-y-auto text-sm">
        {list.map((p) => (
          <li key={p.userId} className="break-words">
            <span className="font-medium text-primary">{p.name}</span>
            <span className="text-muted-foreground">：{p.why}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {FIX_REASONS.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={reason === r}
            onClick={() => setReason(r)}
            className={`min-h-11 rounded-md border px-3 text-sm transition-colors ${
              reason === r ? "border-accent bg-copper-soft text-accent" : "border-border bg-white text-foreground hover:border-accent"
            }`}
          >
            {r}
          </button>
        ))}
      </div>
      <label className="mt-4 block text-sm font-medium text-foreground">
        原因
        <input
          value={reason}
          maxLength={200}
          onChange={(e) => setReason(e.target.value)}
          className="mt-1 block h-11 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
        />
      </label>
    </ConfirmDialog>
  );
}

export type FixView = { id: string; name: string; date: string; text: string; reason: string; by: string; at: string; todo: boolean };

/** 這個月改過的出勤;還沒改好的(假單核准時已經鎖定)排前面 */
export function FixList({ month, fixes }: { month: string; fixes: FixView[] }) {
  if (fixes.length === 0) return null;
  const todo = fixes.filter((f) => f.todo).length;
  return (
    <details className="group mt-6 rounded-md border border-border bg-card" open={todo > 0}>
      <summary className="flex min-h-12 cursor-pointer items-center gap-2 px-5 py-2.5 text-sm font-semibold tracking-wider text-primary">
        {Number(month.slice(5))} 月改過的出勤（{fixes.length - todo} 筆{todo > 0 ? `，${todo} 筆還沒改` : ""}）
      </summary>
      <ul className="divide-y divide-divider border-t border-border">
        {fixes.map((f) => (
          <li key={f.id} className="grid gap-x-6 gap-y-1 px-5 py-3 text-sm md:grid-cols-[11rem_minmax(0,1fr)_minmax(0,1fr)_10rem]">
            <span className="font-medium text-primary">
              {f.date}　{f.name}
            </span>
            <span className={f.todo ? "text-warning-strong" : "text-foreground"}>{f.text}</span>
            <span className="break-words text-foreground">{f.reason}</span>
            <span className="text-muted-foreground md:text-right">
              {f.by}　{f.at}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
