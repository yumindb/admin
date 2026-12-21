"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { toast } from "sonner";
import {
  dismissDashboardAlertAction,
  restoreDashboardAlertsAction,
} from "./actions";

export type AlertItem = {
  kind: "rejected" | "stale";
  /** 被忽略時記的對象:rejected = 日誌 id(同一位主任的合成一列,一起收)、stale = 案件 id */
  targetIds: string[];
  title: string;
  detail: string;
  /** 只有一件時點了直接開 */
  href?: string;
  /** 合成一列的,點開看每一件 */
  items?: { id: string; title: string; detail: string; href: string }[];
};

const keyOf = (a: AlertItem) => `${a.kind}:${a.targetIds.join(",")}`;

const VISIBLE_LIMIT = 10;

/**
 * 「需要你出手」清單 + 每項各自的「先不理」。
 *
 * 忽略是 per-user 且會在 N 天後自動再出現(見 actions.ts 說明):
 * 這些警示代表真的有東西卡住,永久隱藏等於把問題藏起來。
 */
export function AlertsSection({
  alerts,
  dismissedCount,
  snoozeDays,
}: {
  alerts: AlertItem[];
  dismissedCount: number;
  /** 按「先不理」之後幾天再提醒 */
  snoozeDays: number;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  // 樂觀移除:按下去就從畫面消失,不等 server round-trip
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const [open, setOpen] = useState<string | null>(null);

  const visible = alerts.filter((a) => !hidden.has(keyOf(a)));

  function dismiss(a: AlertItem) {
    const key = keyOf(a);
    setHidden((prev) => new Set(prev).add(key));
    startTransition(async () => {
      const res = await dismissDashboardAlertAction({
        kind: a.kind,
        targetIds: a.targetIds,
      });
      if (!res.ok) {
        // 失敗就放回來,不要讓使用者以為收起來了其實沒有
        setHidden((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
        toast.error(res.error);
        return;
      }
      toast.success(`先不理了，${snoozeDays} 天後會再提醒`);
      router.refresh();
    });
  }

  function restoreAll() {
    startTransition(async () => {
      const res = await restoreDashboardAlertsAction();
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setHidden(new Set());
      toast.success("已復原忽略的提醒");
      router.refresh();
    });
  }

  if (visible.length === 0) {
    // 全部處理完 / 全部忽略 — 只在有忽略時留一行回復入口
    return dismissedCount > 0 ? (
      <div className="mb-5 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
        <span>
          目前沒有要出手的事（有 {dismissedCount} 件先不理中，{snoozeDays} 天後會再提醒）
        </span>
        <button
          type="button"
          onClick={restoreAll}
          disabled={isPending}
          className="inline-flex min-h-9 items-center rounded-md px-2 text-accent underline underline-offset-2 hover:text-primary disabled:opacity-50"
        >
          立即復原
        </button>
      </div>
    ) : null;
  }

  return (
    <section className="relative mb-5 overflow-hidden rounded-lg border border-border bg-card p-4 pt-5">
      <span aria-hidden className="absolute inset-x-0 top-0 h-1 bg-destructive" />
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span aria-hidden className="inline-block size-2.5 rounded-full bg-destructive" />
        <h2 className="text-base font-semibold text-primary">
          需要你出手（{visible.length}）
        </h2>
        {dismissedCount > 0 && (
          <button
            type="button"
            onClick={restoreAll}
            disabled={isPending}
            className="ml-auto inline-flex min-h-9 items-center rounded-md px-2 text-xs text-muted-foreground underline underline-offset-2 hover:text-primary disabled:opacity-50"
          >
            另有 {dismissedCount} 件先不理中 · 復原
          </button>
        )}
      </div>
      <ul className="divide-y divide-divider">
        {visible.slice(0, VISIBLE_LIMIT).map((a) => {
          const key = keyOf(a);
          const expanded = open === key;
          const body = (
            <>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-medium text-foreground">{a.title}</span>
                <span className="shrink-0 text-xs text-destructive">
                  {a.kind === "rejected" ? "退回未重送" : "案件停滯"}
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                {a.detail}
                {a.items && (
                  <ChevronDown
                    aria-hidden
                    className={`size-4 transition-transform ${expanded ? "rotate-180" : ""}`}
                  />
                )}
              </div>
            </>
          );
          const rowClass =
            "-mx-2 block min-w-0 flex-1 rounded px-2 py-2 text-left transition-colors hover:bg-surface";
          return (
            <li key={key}>
              <div className="flex items-center gap-2">
                {a.items ? (
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setOpen(expanded ? null : key)}
                    className={rowClass}
                  >
                    {body}
                  </button>
                ) : (
                  <Link href={a.href ?? "/dashboard"} className={rowClass}>
                    {body}
                  </Link>
                )}
                <button
                  type="button"
                  onClick={() => dismiss(a)}
                  disabled={isPending}
                  title={`先收起來，${snoozeDays} 天後再提醒`}
                  className="inline-flex min-h-11 shrink-0 items-center rounded-md border border-border bg-card px-3 text-xs text-muted-foreground transition-colors hover:border-border-strong hover:bg-surface disabled:opacity-50"
                >
                  先不理
                </button>
              </div>
              {a.items && expanded && (
                <ul className="mb-3 mt-1 grid max-h-96 grid-cols-1 gap-x-4 overflow-y-auto rounded-md border border-border px-3 lg:grid-cols-2">
                  {a.items.map((i) => (
                    <li key={i.id}>
                      <Link href={i.href} className="block min-h-11 py-2 hover:text-accent">
                        <span className="block text-sm text-foreground">{i.title}</span>
                        <span className="block text-xs text-muted-foreground">{i.detail}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
        {visible.length > VISIBLE_LIMIT && (
          <li className="pt-2 text-xs text-muted-foreground">
            …共 {visible.length} 件，僅顯示前 {VISIBLE_LIMIT}
          </li>
        )}
      </ul>
    </section>
  );
}
