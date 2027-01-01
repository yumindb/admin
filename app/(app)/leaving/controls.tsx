"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

/** 離職各表單共用的樣式與送出 */
export const area =
  "mt-1.5 block w-full resize-y rounded-md border border-border bg-white px-3 py-2.5 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";
export const field =
  "mt-1.5 block h-12 w-full rounded-md border border-border bg-white px-3 text-base tabular-nums outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";
export const quiet =
  "inline-flex h-11 items-center justify-center rounded-md border border-border bg-white px-5 text-sm text-foreground hover:border-copper disabled:opacity-50";
export const main =
  "h-12 rounded-md bg-primary px-5 text-base font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50";
export const label = "block text-sm font-medium text-foreground";
export const digits = (s: string) => s.replace(/[^0-9]/g, "").slice(0, 8);

/** 送出一個動作:成功提示、失敗寫在原地,兩種都重新讀一次 */
export function useRun() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = <T extends { ok: true } | { ok: false; error: string }>(
    action: () => Promise<T>,
    success: string,
    then?: (res: Extract<T, { ok: true }>) => void,
  ) =>
    start(async () => {
      setError(null);
      const res = await action();
      if (res.ok) {
        toast.success(success);
        then?.(res as Extract<T, { ok: true }>);
      } else setError(res.error);
      router.refresh();
    });
  return { run, pending, error, setError };
}
