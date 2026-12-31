"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, Search } from "lucide-react";
import { ExcelDownloadButton } from "@/components/excel-download-button";
import { MONITOR_DAY_OPTIONS } from "@/lib/monitor/shared";
import { exportActivityXlsxAction } from "./actions";
import { activityQuery, type ActivityParams } from "./params";

const FIELD =
  "h-10 min-w-0 rounded-md border border-border bg-card px-2.5 text-sm text-foreground outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";

/** 篩選都寫在網址上(重新整理還在、從選單進來一律預設) */
export function FilterBar({
  params,
  modules,
  people,
  count,
}: {
  params: ActivityParams;
  modules: { key: string; title: string }[];
  people: { id: string; name: string }[];
  count: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [q, setQ] = useState(params.q);

  const go = (patch: Partial<ActivityParams>) =>
    start(() => {
      const qs = new URLSearchParams(activityQuery({ ...params, q, ...patch })).toString();
      router.replace(`/admin/activity${qs ? `?${qs}` : ""}`, { scroll: false });
    });

  return (
    <div className="mb-3 space-y-2.5" aria-busy={pending}>
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="inline-flex overflow-hidden rounded-md border border-border" role="group" aria-label="期間">
          {MONITOR_DAY_OPTIONS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={params.days === d}
              onClick={() => go({ days: d })}
              className={`h-10 border-r border-border px-3 text-sm whitespace-nowrap last:border-r-0 ${
                params.days === d
                  ? "bg-primary text-primary-foreground"
                  : "bg-card text-muted-foreground hover:bg-surface-hover"
              }`}
            >
              {d === 1 ? "今天" : `${d} 天`}
            </button>
          ))}
        </div>
        <form
          className="relative min-w-0 flex-1 basis-56"
          onSubmit={(e) => {
            e.preventDefault();
            go({});
          }}
        >
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              // 按 ✕ 清掉 = 馬上回到沒有搜尋
              if (e.target.value === "" && params.q) go({ q: "" });
            }}
            placeholder="搜尋人、動作、對象、內容，按 Enter"
            aria-label="搜尋"
            className={`${FIELD} w-full pl-9`}
          />
        </form>
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <select aria-label="誰" value={params.user} onChange={(e) => go({ user: e.target.value })} className={FIELD}>
          <option value="">全部的人</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select
          aria-label="功能"
          value={params.module}
          onChange={(e) => go({ module: e.target.value })}
          className={FIELD}
        >
          <option value="">全部功能</option>
          {modules.map((m) => (
            <option key={m.key} value={m.key}>
              {m.title}
            </option>
          ))}
        </select>
        <select
          aria-label="要看什麼"
          value={params.show}
          onChange={(e) => go({ show: e.target.value === "all" ? "all" : "actions" })}
          className={FIELD}
        >
          <option value="actions">只看操作</option>
          <option value="all">操作＋看過的頁面</option>
        </select>
        <span className="text-sm text-muted-foreground tabular-nums">{pending ? "讀取中…" : count}</span>
        <div className="ml-auto flex items-start gap-2">
          <button
            type="button"
            aria-label="重新整理"
            title="重新整理"
            onClick={() => start(() => router.refresh())}
            className="inline-flex size-10 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-surface-hover"
          >
            <RefreshCw className={`size-4 ${pending ? "animate-spin" : ""}`} />
          </button>
          <ExcelDownloadButton
            label="下載 Excel"
            size="default"
            className="h-10"
            onFetch={() => exportActivityXlsxAction(activityQuery(params))}
          />
        </div>
      </div>
    </div>
  );
}
