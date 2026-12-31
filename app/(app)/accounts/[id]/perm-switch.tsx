"use client";

import { useOptimistic, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { setPersonPermAction } from "@/app/(app)/admin/actions";

/** 一個功能一個開關 — 按了立刻存、立刻生效 */
export function PermSwitch({
  userId,
  userName,
  permKey,
  label,
  open,
  disabled,
}: {
  userId: string;
  userName: string;
  permKey: string;
  label: string;
  open: boolean;
  disabled: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [shown, setShown] = useOptimistic(open);

  const toggle = () =>
    start(async () => {
      const next = !open;
      setShown(next);
      const res = await setPersonPermAction({ userId, permKey, open: next });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(`${userName}：「${label}」${next ? "打開了" : "關掉了"}`);
      router.refresh();
    });

  return (
    <button
      type="button"
      role="switch"
      aria-checked={shown}
      aria-label={label}
      disabled={disabled || pending}
      onClick={toggle}
      className="-my-1 -mr-2 inline-flex min-h-11 shrink-0 items-center px-2 disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span
        aria-hidden
        className={`relative inline-block h-7 w-12 rounded-full transition-colors ${shown ? "bg-primary" : "bg-border-strong"}`}
      >
        <span
          className={`absolute top-1 left-1 size-5 rounded-full bg-white transition-transform ${shown ? "translate-x-5" : ""}`}
        />
      </span>
    </button>
  );
}
