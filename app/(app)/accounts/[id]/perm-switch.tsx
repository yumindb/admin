"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { PermChoice } from "@/lib/admin/perm-view";
import { setPersonPermAction } from "@/app/(app)/admin/actions";

const TEXT = (c: PermChoice) => (c === "grant" ? "開通" : c === "deny" ? "關閉" : "照角色");

/** 照角色／開通／關閉 — 選了先確認再存,存了立刻生效 */
export function PermSwitch({
  userId,
  userName,
  permKey,
  label,
  byRole,
  current,
  choices,
}: {
  userId: string;
  userName: string;
  permKey: string;
  label: string;
  byRole: boolean;
  current: PermChoice;
  choices: PermChoice[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState<{ to: PermChoice } | null>(null);
  const opens = (c: PermChoice) => (c === null ? byRole : c === "grant");

  const save = (to: PermChoice) =>
    start(async () => {
      const res = await setPersonPermAction({ userId, permKey, effect: to });
      setAsking(null);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(`${userName}：「${label}」${opens(to) ? "可以用了" : "已經不能用"}`);
      router.refresh();
    });

  return (
    <>
      <div
        className="inline-flex shrink-0 overflow-hidden rounded-md border border-border"
        role="group"
        aria-label={`${label}的個人設定`}
      >
        {choices.map((c) => (
          <button
            key={String(c)}
            type="button"
            aria-pressed={c === current}
            disabled={pending}
            onClick={() => c !== current && setAsking({ to: c })}
            className={`min-h-11 border-r border-border px-4 text-sm transition-colors last:border-r-0 disabled:opacity-60 ${
              c === current
                ? "bg-primary text-primary-foreground"
                : "bg-card text-muted-foreground hover:bg-surface-hover"
            }`}
          >
            {TEXT(c)}
          </button>
        ))}
      </div>
      <ConfirmDialog
        open={asking !== null}
        title={asking ? `「${label}」改成「${TEXT(asking.to)}」？` : ""}
        description={
          asking ? `${userName}${opens(asking.to) ? "馬上就能使用" : "馬上就不能使用"}「${label}」。` : undefined
        }
        confirmText="確認"
        pending={pending}
        onConfirm={() => asking && save(asking.to)}
        onCancel={() => setAsking(null)}
      />
    </>
  );
}
