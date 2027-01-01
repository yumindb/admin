"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { main } from "@/app/(app)/leaving/controls";
import { openJoinAction } from "../actions";

/** 先確認是本人:輸手機末 4 碼 */
export function AskLast4({ token }: { token: string }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(null);
      const res = await openJoinAction(token, code);
      if (res.ok) router.refresh();
      else {
        setError(res.error);
        setCode("");
      }
    });
  };
  return (
    <form onSubmit={submit} className="rounded-md border border-border bg-card px-5 py-8">
      <h1 className="text-xl font-semibold">輸入你的手機末 4 碼</h1>
      <p className="mt-1 text-base text-muted-foreground">給公司的那一支手機。</p>
      <input
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))}
        inputMode="numeric"
        autoComplete="off"
        aria-label="手機末 4 碼"
        className="mt-5 block h-14 w-full rounded-md border border-border bg-white text-center text-2xl tracking-[0.5em] tabular-nums outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
      />
      {error && <p className="mt-3 text-base text-destructive">{error}</p>}
      <button type="submit" disabled={pending || code.length !== 4} className={`${main} mt-5 w-full`}>
        {pending ? "確認中…" : "開始填寫"}
      </button>
    </form>
  );
}
