"use client";

import { useMemo, useState } from "react";
import { Modal } from "@/components/payroll/modal";
import { area, label, main, quiet, useRun } from "@/app/(app)/leaving/controls";
import { askChangeAction, decidePlanAction, sendPlanAction } from "@/app/(app)/attendance/plan/actions";
import { dayLabel } from "@/lib/leaves/rules";
import { isoWeekday } from "@/lib/payroll/holidays";
import { CHANGE_REASON_MAX, checkPlan, monthDates, planKinds } from "@/lib/payroll/shift-plan";
import type { PlanDetail } from "@/lib/shift-plan/data";
import { ChangeList } from "./change-list";

const check = "mt-0.5 size-5 shrink-0 accent-primary";

/**
 * 一個人一個月的班表。
 *   本人(boss 沒給):還沒送出 → 點日期排、送出;確認後 → 點日期提出改班。
 *   主管(boss = 員工名字):等確認 → 確認 / 退回;確認後 → 點日期提出改班。
 */
export function PlanBoard({ plan, boss, canAct = true }: { plan: PlanDetail; boss?: string; canAct?: boolean }) {
  const { run, pending, error, setError } = useRun();
  const editing = !boss && plan.status === "open" && plan.inRange;
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(plan.days));
  const [dialog, setDialog] = useState<"send" | "return" | { date: string; toWork: boolean } | null>(null);
  const [holidayOk, setHolidayOk] = useState(false);
  const [own, setOwn] = useState(false);
  const [text, setText] = useState("");

  const holidays = useMemo(() => new Map(plan.holidays.map((h) => [h.date, h.name])), [plan.holidays]);
  const holidaySet = useMemo(() => new Set(holidays.keys()), [holidays]);
  const days = useMemo(() => (editing ? [...picked].sort() : plan.days), [editing, picked, plan.days]);
  const on = new Set([...days, ...plan.past]);
  const problem = editing ? checkPlan(days, { ...plan, holidays: holidaySet }) : null;
  const workHolidays = days.filter((d) => holidaySet.has(d));
  const kinds = boss ? planKinds(days, plan.around, holidaySet) : {};
  const extra = days.filter((d) => kinds[d] === "rest");
  const waiting = new Map(plan.changes.filter((c) => c.status === "pending").map((c) => [c.date, c]));
  const m = `${Number(plan.month.slice(5))} 月`;
  const dates = monthDates(plan.month);

  const open = (d: "send" | "return" | { date: string; toWork: boolean }) => {
    setError(null);
    setHolidayOk(false);
    setOwn(false);
    setText("");
    setDialog(d);
  };
  const canChange = (d: string) => canAct && plan.status === "confirmed" && d >= plan.today && d >= plan.from && !waiting.has(d);

  function tap(d: string) {
    if (editing) {
      const next = new Set(picked);
      if (!next.delete(d)) next.add(d);
      setPicked(next);
    } else open({ date: d, toWork: !on.has(d) });
  }

  return (
    <div className="lg:flex lg:items-start lg:gap-8">
      <section className="min-w-0 rounded-md border border-border bg-card p-3 sm:p-5 lg:flex-1">
        <div className="grid grid-cols-7 gap-1 pb-1 text-center text-sm text-muted-foreground sm:gap-2">
          {["一", "二", "三", "四", "五", "六", "日"].map((w) => (
            <span key={w}>{w}</span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1 sm:gap-2">
          {Array.from({ length: isoWeekday(dates[0]) - 1 }, (_, i) => (
            <span key={i} />
          ))}
          {dates.map((d) => {
            const work = on.has(d);
            const gone = d < (editing ? plan.from : plan.today);
            const active = editing ? d >= plan.from : canChange(d);
            const name = holidays.get(d);
            const ask = waiting.get(d);
            return (
              <button
                key={d}
                type="button"
                disabled={!active || pending}
                aria-pressed={work}
                aria-label={`${dayLabel(d)}${name ? ` ${name}` : ""}，${work ? "上班" : "不上班"}`}
                onClick={() => tap(d)}
                className={`flex min-h-16 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md border px-0.5 py-1.5 sm:min-h-[4.5rem] ${
                  work ? "border-primary/30 bg-secondary text-primary" : "border-dashed border-border bg-white text-muted-foreground"
                } ${active ? "hover:border-copper" : ""} ${gone ? "opacity-50" : ""} ${d === plan.today ? "ring-2 ring-copper" : ""}`}
              >
                <span className={`text-lg leading-none tabular-nums ${work ? "font-semibold" : ""}`}>{Number(d.slice(8))}</span>
                <span className={`text-xs leading-tight ${ask ? "font-semibold text-warning" : ""}`}>
                  {ask ? "等同意" : work ? "上班" : "休"}
                </span>
                {name && (
                  <span className="w-full text-center text-[11px] leading-tight text-destructive">
                    <span className="sm:hidden">假日</span>
                    <span className="hidden sm:inline">{name}</span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      <div className="mt-5 space-y-5 lg:mt-0 lg:w-[22rem] lg:shrink-0">
        <section className="rounded-md border border-border bg-card p-5">
          <p className="text-foreground">
            {m}上班 <span className="text-2xl font-semibold tabular-nums text-primary">{days.length + plan.past.length}</span> 天
          </p>
          {boss && plan.status === "sent" && (extra.length > 0 || workHolidays.length > 0) && (
            <ul className="mt-3 space-y-1 border-t border-divider pt-3 text-sm text-foreground">
              {extra.length > 0 && <li>休息日上班 {extra.length} 天：{extra.map(md).join("、")}</li>}
              {workHolidays.length > 0 && <li>國定假日上班 {workHolidays.length} 天：{workHolidays.map(md).join("、")}</li>}
              <li className="text-muted-foreground">這幾天的薪水要加給</li>
            </ul>
          )}
          {editing && (
            <>
              {plan.returned && (
                <p className="mt-3 border-l-4 border-destructive pl-3 text-sm text-foreground">主管退回：{plan.returned}</p>
              )}
              {problem && <p className="mt-3 border-l-4 border-warning-line pl-3 text-sm text-foreground">{problem}</p>}
              <button type="button" className={`${main} mt-4 w-full`} disabled={pending || !!problem} onClick={() => open("send")}>
                送出給主管
              </button>
              <p className="mt-3 text-sm text-muted-foreground">點日期切換上班或休。</p>
            </>
          )}
          {!editing && !boss && plan.status === "open" && <p className="mt-2 text-sm text-muted-foreground">這個月份現在不能排。</p>}
          {plan.status === "sent" && !boss && (
            <p className="mt-3 border-l-4 border-warning-line pl-3 text-sm text-foreground">已送出，等主管確認。要改請主管先退回。</p>
          )}
          {plan.status === "sent" && boss && canAct && (
            <div className="mt-4 flex gap-2">
              <button type="button" className={`${quiet} h-12 flex-1`} disabled={pending} onClick={() => open("return")}>
                退回
              </button>
              <button
                type="button"
                className={`${main} flex-1`}
                disabled={pending}
                onClick={() => run(() => decidePlanAction({ id: plan.id!, ok: true }), `已確認 ${boss} 的 ${m}班表`)}
              >
                確認
              </button>
            </div>
          )}
          {plan.status === "confirmed" && (
            <p className="mt-3 border-l-4 border-success-line pl-3 text-sm text-foreground">
              雙方已確認。{canAct && `要改的話點那一天，${boss ? "本人" : "主管"}同意才會改。`}
            </p>
          )}
          {error && !dialog && (
            <p role="alert" className="mt-3 border-l-4 border-destructive pl-3 text-sm text-destructive">
              {error}
            </p>
          )}
        </section>
        {plan.changes.length > 0 && <ChangeList changes={plan.changes} side={boss ? "company" : "employee"} canAct={canAct} />}
      </div>

      {dialog === "send" && (
        <Modal
          title={`送出 ${m}班表`}
          onClose={() => setDialog(null)}
          footer={
            <>
              <button type="button" className={quiet} onClick={() => setDialog(null)}>
                再看一下
              </button>
              <button
                type="button"
                className={main}
                disabled={pending || !own || (workHolidays.length > 0 && !holidayOk)}
                onClick={() => run(() => sendPlanAction({ month: plan.month, days, holidayOk, own }), "已送出，等主管確認", () => setDialog(null))}
              >
                送出
              </button>
            </>
          }
        >
          <p className="text-foreground">
            上班 <span className="text-xl font-semibold tabular-nums text-primary">{days.length}</span> 天
          </p>
          {workHolidays.length > 0 && (
            <label className="mt-4 flex gap-3 text-foreground">
              <input type="checkbox" className={check} checked={holidayOk} onChange={(e) => setHolidayOk(e.target.checked)} />
              <span>{workHolidays.map((d) => `${md(d)} ${holidays.get(d)}`).join("、")} 是國定假日，我同意上班</span>
            </label>
          )}
          <label className="mt-4 flex gap-3 text-foreground">
            <input type="checkbox" className={check} checked={own} onChange={(e) => setOwn(e.target.checked)} />
            <span>這是我自己排的，沒排的日子不上班、沒有薪水</span>
          </label>
          {error && <p className="mt-4 text-sm text-destructive">{error}</p>}
        </Modal>
      )}

      {dialog === "return" && (
        <Modal
          title={`退回 ${boss} 的 ${m}班表`}
          onClose={() => setDialog(null)}
          footer={
            <>
              <button type="button" className={quiet} onClick={() => setDialog(null)}>
                取消
              </button>
              <button
                type="button"
                className={main}
                disabled={pending || text.trim().length < 2}
                onClick={() => run(() => decidePlanAction({ id: plan.id!, ok: false, note: text }), "已退回", () => setDialog(null))}
              >
                退回
              </button>
            </>
          }
        >
          <label className={label}>
            原因（本人會看到）
            <textarea rows={3} maxLength={200} value={text} onChange={(e) => setText(e.target.value)} className={area} />
          </label>
          {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
        </Modal>
      )}

      {dialog && typeof dialog === "object" && (
        <Modal
          title={`${dayLabel(dialog.date)} 改成${dialog.toWork ? "上班" : "不上班"}`}
          onClose={() => setDialog(null)}
          footer={
            <>
              <button type="button" className={quiet} onClick={() => setDialog(null)}>
                取消
              </button>
              <button
                type="button"
                className={main}
                disabled={pending || text.trim().length < 2}
                onClick={() =>
                  run(
                    () => askChangeAction({ userId: boss ? plan.userId : undefined, date: dialog.date, toWork: dialog.toWork, reason: text }),
                    boss ? "已送出，等本人同意" : "已送出，等主管同意",
                    () => setDialog(null),
                  )
                }
              >
                送出
              </button>
            </>
          }
        >
          {dialog.toWork && holidays.has(dialog.date) && (
            <p className="mb-3 border-l-4 border-warning-line pl-3 text-sm text-foreground">
              那天是{holidays.get(dialog.date)}，{boss ? "要本人同意才能上班" : "送出就是同意那天上班"}。
            </p>
          )}
          <label className={label}>
            原因
            <textarea rows={3} maxLength={CHANGE_REASON_MAX} value={text} onChange={(e) => setText(e.target.value)} className={area} />
          </label>
          <p className="mt-2 text-sm text-muted-foreground">{boss ? "本人" : "主管"}同意才會改，在那之前照原本的班表。</p>
          {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
        </Modal>
      )}
    </div>
  );
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
