"use client";

import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FEATURES } from "./content";
import { saveRoadmapRankingAction } from "./actions";
import { forecastMonths, formatSavedAt } from "./ranking";

const BY_KEY = new Map(FEATURES.map((f) => [f.key, f]));
const DEFAULT_ORDER = FEATURES.map((f) => f.key);

/**
 * Evelyn 先給建議順序，核定人有意見再調：↑ ↓ 調順序（手機也好按，不用拖曳），按「儲存」存進 app_settings。
 * 不是核定人（例如之後開給助理看）只顯示目前存的順序，不能改。
 */
export function RankingBoard({
  initialOrder,
  initialNote,
  savedBy,
  savedAt,
  canEdit,
}: {
  initialOrder: string[] | null;
  initialNote: string;
  savedBy: string;
  savedAt: string;
  canEdit: boolean;
}) {
  const [order, setOrder] = useState<string[]>(initialOrder ?? DEFAULT_ORDER);
  const [note, setNote] = useState(initialNote);
  const [last, setLast] = useState({ by: savedBy, at: savedAt });
  const [dirty, setDirty] = useState(false);
  const [isPending, startTransition] = useTransition();
  const forecast = useMemo(() => forecastMonths(order), [order]);

  function move(i: number, d: -1 | 1) {
    const j = i + d;
    if (j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    setOrder(next);
    setDirty(true);
    // 讓同一個按鈕跟著那一列移動後仍有焦點，連按不用重新找
    requestAnimationFrame(() => {
      document.getElementById(`mv-${order[i]}-${d}`)?.focus();
    });
  }

  function save() {
    startTransition(async () => {
      const res = await saveRoadmapRankingAction({ order, note });
      if (res.ok) {
        setLast({ by: "你", at: res.savedAt });
        setDirty(false);
        toast.success("已儲存，Evelyn 會照這個順序排");
      } else toast.error(res.error);
    });
  }

  return (
    <div>
      <ol className="divide-y divide-border border-y border-border">
        {order.map((key, i) => {
          const f = BY_KEY.get(key);
          if (!f) return null;
          return (
            <li key={key} className="grid grid-cols-[2.25rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 py-3 sm:grid-cols-[2.5rem_minmax(0,1fr)_auto]">
              <span
                className={`text-center font-serif text-2xl font-bold tabular-nums ${i < 3 ? "text-accent" : "text-primary"}`}
              >
                {i + 1}
              </span>
              <div>
                <p className="font-medium text-primary">{f.title}</p>
                <p className="text-sm leading-relaxed text-muted-foreground">{f.desc}</p>
                {f.why && <p className="text-sm leading-relaxed text-foreground/80">建議：{f.why}</p>}
                <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs">
                  <ForecastLabel at={forecast.get(key)} doing={f.doing} />
                  {f.need && <span className="text-muted-foreground">需要：{f.need}</span>}
                  {f.after && order.indexOf(f.after) > i && (
                    <span className="text-destructive">要先做「{BY_KEY.get(f.after)?.title}」，請把它排到前面</span>
                  )}
                </p>
              </div>
              {canEdit && (
                <div className="col-start-2 flex gap-2 sm:col-start-auto">
                  <Button
                    id={`mv-${key}--1`}
                    type="button"
                    variant="outline"
                    size="icon-lg"
                    className="size-11"
                    disabled={i === 0}
                    aria-label={`${f.title} 往上`}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    id={`mv-${key}-1`}
                    type="button"
                    variant="outline"
                    size="icon-lg"
                    className="size-11"
                    disabled={i === order.length - 1}
                    aria-label={`${f.title} 往下`}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDown />
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      <label htmlFor="roadmap-note" className="mt-5 block font-medium text-primary">
        還想要什麼、或其他想法
      </label>
      {canEdit ? (
        <textarea
          id="roadmap-note"
          rows={3}
          maxLength={1000}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            setDirty(true);
          }}
          placeholder="例如：想先能在現場用手機看圖說"
          className="mt-1.5 w-full max-w-2xl rounded-md border border-border bg-card px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-accent"
        />
      ) : (
        <p className="mt-1.5 whitespace-pre-wrap text-sm">{note || "（沒有）"}</p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {canEdit && (
          <>
            <Button type="button" size="xl" onClick={save} disabled={isPending}>
              {isPending ? "儲存中…" : "儲存排序"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xl"
              disabled={isPending}
              onClick={() => {
                setOrder(DEFAULT_ORDER);
                setDirty(true);
              }}
            >
              回到建議順序
            </Button>
          </>
        )}
        <span className="text-sm text-muted-foreground" role="status">
          {dirty
            ? "有改動還沒儲存"
            : last.at
              ? `上次儲存：${formatSavedAt(last.at)}${last.by ? `（${last.by}）` : ""}`
              : "目前是 Evelyn 建議的順序"}
        </span>
      </div>
    </div>
  );
}

function ForecastLabel({ at, doing }: { at?: { year: number; month: number }; doing?: string }) {
  if (doing) return <span className="font-medium text-accent">進行中 · {doing}</span>;
  if (!at) return null;
  return (
    <span className="font-medium text-accent">
      預計 {at.year === 2027 ? "" : `${at.year} 年 `}
      {at.month} 月完成
    </span>
  );
}
