"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CopyPlus, Trash2 } from "lucide-react";
import { links } from "@/lib/links";
import { addDays } from "@/lib/payroll/schedule";
import {
  LATE_REASON_MIN,
  MAX_DAYS_AHEAD,
  MAX_OVERTIME_ROWS,
  OVERTIME_KIND_LABEL,
  OVERTIME_REASON_MAX,
  checkOvertime,
  defaultRange,
  formatHm,
  overtimeDayKind,
  type OvertimeContext,
} from "@/lib/overtime/form";
import { submitOvertimeAction } from "../actions";

type Row = { key: number; date: string; start: number; end: number; reason: string };

const TIMES = Array.from({ length: 49 }, (_, i) => i * 30);
const field =
  "block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";

export function OvertimeRequestForm({ context, comp }: { context: OvertimeContext; comp: boolean }) {
  const router = useRouter();
  /** 平日 = 下班後兩小時;放假的日子 = 整天 */
  const rangeOf = (date: string) => {
    const kind = overtimeDayKind(date, context.payType, context);
    return kind === "weekday" ? defaultRange(context.workDay) : ([context.workDay.start, context.workDay.end] as const);
  };
  const [rows, setRows] = useState<Row[]>(() => {
    const [start, end] = rangeOf(context.today);
    return [{ key: 1, date: context.today, start, end, reason: "" }];
  });
  const [note, setNote] = useState("");
  /** 按過送出才把「還沒填」標紅,不要一打開就一片紅字 */
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<(string | null)[]>([]);
  const [pending, start] = useTransition();

  const checked = useMemo(() => checkOvertime(rows, context), [rows, context]);
  const total = checked.reduce((t, c) => t + (c.error ? 0 : c.hours), 0);

  function change(key: number, patch: Partial<Row>) {
    setServerErrors([]);
    setError(null);
    setRows((list) =>
      list.map((r) => {
        if (r.key !== key) return r;
        const next = { ...r, ...patch };
        if (patch.date && patch.date !== r.date) {
          // 時間還是預設的才跟著換(平日 ↔ 放假的日子)
          const [s, e] = rangeOf(r.date);
          if (r.start === s && r.end === e) [next.start, next.end] = rangeOf(patch.date);
        }
        return next;
      }),
    );
  }
  function add() {
    setServerErrors([]);
    setRows((list) => {
      const last = list[list.length - 1];
      return [...list, { ...last, key: Math.max(...list.map((r) => r.key)) + 1, date: last.date ? addDays(last.date, 1) : context.today }];
    });
  }
  function submit() {
    setTried(true);
    const bad = checked.findIndex((c) => c.error);
    if (bad >= 0) {
      setError(rows.length > 1 ? `第 ${bad + 1} 列：${checked[bad].error}` : checked[bad].error);
      return;
    }
    setError(null);
    start(async () => {
      const res = await submitOvertimeAction({
        note: note.trim() || undefined,
        rows: rows.map(({ date, start, end, reason }) => ({ date, start, end, reason })),
      });
      if (res.ok) router.push(links.overtime(res.id));
      else {
        setError(res.error);
        setServerErrors(res.rowErrors ?? []);
      }
    });
  }

  return (
    <div className="space-y-4 lg:max-w-5xl">
      <ol className="space-y-4">
        {rows.map((r, i) => {
          const c = checked[i];
          const untouched = !tried && r.reason.trim().length === 0;
          const rowError = serverErrors[i] ?? (untouched && c.error?.includes("請寫") ? null : c.error);
          const late = c.late;
          return (
            <li key={r.key} className="rounded-lg border border-border bg-card p-4">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-[11rem_8rem_8rem_minmax(0,1fr)_auto] md:items-end">
                <label className="col-span-2 block text-sm font-medium text-foreground md:col-span-1">
                  日期
                  <input
                    type="date"
                    value={r.date}
                    min={addDays(context.today, -context.rules.lateDays)}
                    max={addDays(context.today, MAX_DAYS_AHEAD)}
                    onChange={(e) => change(r.key, { date: e.target.value })}
                    className={`mt-1.5 ${field}`}
                  />
                </label>
                <label className="block text-sm font-medium text-foreground">
                  開始
                  <select value={r.start} onChange={(e) => change(r.key, { start: Number(e.target.value) })} className={`mt-1.5 ${field}`}>
                    {TIMES.slice(0, -1).map((t) => (
                      <option key={t} value={t}>
                        {formatHm(t)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm font-medium text-foreground">
                  結束
                  <select value={r.end} onChange={(e) => change(r.key, { end: Number(e.target.value) })} className={`mt-1.5 ${field}`}>
                    {TIMES.slice(1).map((t) => (
                      <option key={t} value={t}>
                        {formatHm(t)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="col-span-2 block text-sm font-medium text-foreground md:col-span-1">
                  {late ? "補單原因" : "要做什麼"}
                  <input
                    value={r.reason}
                    maxLength={OVERTIME_REASON_MAX}
                    onChange={(e) => change(r.key, { reason: e.target.value })}
                    placeholder={late ? `誰臨時要求的、做了什麼（至少 ${LATE_REASON_MIN} 個字）` : "例：三樓配管趕進度"}
                    className={`mt-1.5 ${field}`}
                  />
                </label>
                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}
                    aria-label={`刪掉第 ${i + 1} 列`}
                    className="col-span-2 inline-flex h-12 items-center justify-center gap-2 rounded-md border border-border bg-white px-3 text-sm text-muted-foreground hover:border-destructive hover:text-destructive md:col-span-1"
                  >
                    <Trash2 className="size-5" aria-hidden />
                    <span className="md:sr-only">刪掉這一列</span>
                  </button>
                )}
              </div>
              <p className="mt-2.5 text-sm" aria-live="polite">
                {rowError ? (
                  <span className="text-destructive">{rowError}</span>
                ) : (
                  <span className="tabular-nums text-muted-foreground">
                    {c.kind && c.kind !== "weekly" && `${OVERTIME_KIND_LABEL[c.kind]}，`}
                    {c.hours} 小時
                    {late && <span className="ml-2 font-medium text-warning-strong">會標「未事先申請」</span>}
                  </span>
                )}
              </p>
            </li>
          );
        })}
      </ol>

      {rows.length < MAX_OVERTIME_ROWS && (
        <button
          type="button"
          onClick={add}
          className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-md border border-dashed border-border bg-white px-4 text-base text-foreground hover:border-accent md:w-auto"
        >
          <CopyPlus className="size-5" aria-hidden />
          再加一天（照上一列）
        </button>
      )}

      <label className="block text-sm font-medium text-foreground">
        備註（選填）
        <input value={note} maxLength={60} onChange={(e) => setNote(e.target.value)} className={`mt-1.5 ${field}`} />
      </label>

      <div className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
        <span className="text-muted-foreground">合計</span>
        <span className="ml-2 text-base font-semibold tabular-nums text-primary">{total} 小時</span>
        <span className="ml-3 text-muted-foreground">
          {comp ? "月薪人員的加班換補休，1 小時換 1 小時" : "照加班費算"}；實際時數以打卡為準
        </span>
      </div>

      {error && (
        <p className="rounded-md border border-border border-l-4 border-l-destructive bg-card px-3 py-2 text-sm text-destructive">{error}</p>
      )}
      <button
        type="button"
        onClick={submit}
        disabled={pending}
        className="block h-14 w-full rounded-md bg-primary text-lg font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary/90 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 md:w-72"
      >
        {pending ? "送出中…" : "送出"}
      </button>
    </div>
  );
}
