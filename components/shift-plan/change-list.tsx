"use client";

import { useRun } from "@/app/(app)/leaving/controls";
import { cancelChangeAction, decideChangeAction } from "@/app/(app)/attendance/plan/actions";
import { dayLabel } from "@/lib/leaves/rules";
import type { ChangeView } from "@/lib/shift-plan/rows";

const act =
  "inline-flex h-11 items-center justify-center whitespace-nowrap rounded-md border border-border bg-white px-4 text-sm text-foreground hover:border-copper disabled:opacity-50";
const go =
  "inline-flex h-11 items-center justify-center whitespace-nowrap rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50";

const STATUS: Record<Exclude<ChangeView["status"], "pending">, { text: string; tone: string }> = {
  done: { text: "已改", tone: "text-success" },
  declined: { text: "不同意", tone: "text-destructive" },
  cancelled: { text: "已收回", tone: "text-muted-foreground" },
};

/** 改班紀錄:等我回覆的有同意 / 不同意,我提出還沒回覆的可以收回。side = 看的人是哪一邊 */
export function ChangeList({ changes, side, canAct }: { changes: ChangeView[]; side: ChangeView["side"]; canAct: boolean }) {
  return (
    <section className="rounded-md border border-border bg-card">
      <h2 className="border-b border-divider px-5 py-3 text-base font-semibold text-primary">改班</h2>
      <ul className="divide-y divide-divider">
        {changes.map((c) => (
          <li key={c.id} className="px-5 py-3">
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-foreground">
                {dayLabel(c.date)} 改成<span className="font-semibold text-primary">{c.toWork ? "上班" : "不上班"}</span>
              </p>
              {c.status !== "pending" && <span className={`whitespace-nowrap text-sm ${STATUS[c.status].tone}`}>{STATUS[c.status].text}</span>}
            </div>
            <p className="mt-0.5 break-words text-sm text-muted-foreground">
              {c.side === "employee" ? "員工提出" : "公司提出"}：{c.reason}
              {c.note && `。回覆：${c.note}`}
            </p>
            {c.status === "pending" && <ChangeButtons change={c} side={side} canAct={canAct} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ChangeButtons({ change: c, side, canAct = true }: { change: ChangeView; side: ChangeView["side"]; canAct?: boolean }) {
  const { run, pending, error } = useRun();
  const mine = c.side === side;
  return (
    <>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {mine || !canAct ? (
          <span className="mr-auto text-sm text-warning">等{c.side === "employee" ? "主管" : "本人"}同意</span>
        ) : (
          <>
            <button type="button" className={act} disabled={pending} onClick={() => run(() => decideChangeAction({ id: c.id, ok: false }), "已回覆不同意")}>
              不同意
            </button>
            <button
              type="button"
              className={go}
              disabled={pending}
              onClick={() => run(() => decideChangeAction({ id: c.id, ok: true }), `已同意，${dayLabel(c.date)} 改成${c.toWork ? "上班" : "不上班"}`)}
            >
              同意
            </button>
          </>
        )}
        {mine && canAct && (
          <button type="button" className={act} disabled={pending} onClick={() => run(() => cancelChangeAction({ id: c.id }), "已收回")}>
            收回
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
