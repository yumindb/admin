"use client";

import Link from "next/link";
import { ArrowRight, MapPin } from "lucide-react";
import { punchStatusText, type PunchEvent } from "@/lib/attendance/punch";
import { usePunches } from "../attendance/use-punches";

/** 首頁最大的那一格:直接寫今天打卡的狀態(手機裡還沒送出的也算) */
export function PunchTile({
  accountId,
  initialEvents,
  serverNow,
}: {
  accountId: string;
  initialEvents: PunchEvent[];
  serverNow: number;
}) {
  const { state, pending } = usePunches({ accountId, initial: initialEvents, serverNow });
  return (
    <Link
      href="/attendance"
      data-module="attendance"
      data-state="open"
      className="flex min-h-40 items-center gap-4 rounded-2xl bg-primary p-5 text-primary-foreground transition-colors hover:bg-primary/90 active:bg-primary/85"
    >
      <span className="flex size-16 shrink-0 items-center justify-center rounded-2xl bg-white/10 text-copper">
        <MapPin className="size-9" strokeWidth={1.75} aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-base text-secondary">打卡</span>
        <span className="block text-2xl font-semibold leading-snug" aria-live="polite">
          {punchStatusText(state)}
        </span>
        {state.current && <span className="mt-1 line-clamp-2 text-sm text-secondary">{state.current.label}</span>}
        {pending.length > 0 && (
          <span className="mt-1 block text-sm text-secondary">{pending.length} 張卡還沒送出</span>
        )}
      </span>
      <ArrowRight className="size-6 shrink-0 text-copper" aria-hidden />
    </Link>
  );
}
