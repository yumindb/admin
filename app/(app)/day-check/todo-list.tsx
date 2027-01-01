"use client";

import { useState } from "react";
import Link from "next/link";
import { Modal } from "@/components/payroll/modal";
import { ChangeButtons } from "@/components/shift-plan/change-list";
import { taipeiClock } from "@/lib/attendance/punch";
import { dayLabel } from "@/lib/leaves/rules";
import type { AlertView, RequestView } from "@/lib/day-check/data";
import { links } from "@/lib/links";
import type { ChangeTodo, PlanTodo } from "@/lib/shift-plan/rows";
import { area, label, main, quiet, useRun } from "../leaving/controls";
import { decideDutyAction, decidePunchRequestAction } from "./actions";

const act =
  "inline-flex h-11 items-center justify-center whitespace-nowrap rounded-md border border-border bg-white px-4 text-sm text-foreground hover:border-copper disabled:opacity-50";
const go =
  "inline-flex h-11 items-center justify-center whitespace-nowrap rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50";

type Props = { alerts: AlertView[]; requests: RequestView[]; plans: PlanTodo[]; changes: ChangeTodo[]; date: string };

/** 要處理的:每月班表、改班、補打卡申請、例假或沒排班來上班、該來沒來。沒有就整塊不出現 */
export function TodoList({ alerts, requests, plans, changes, date }: Props) {
  const { run, pending, error } = useRun();
  const [reject, setReject] = useState<RequestView | null>(null);
  const [note, setNote] = useState("");
  if ([alerts, requests, plans, changes].every((l) => l.length === 0)) return null;

  const duty = (a: AlertView & { kind: "weekly" | "unscheduled" }, decision: "ok" | "swap", text: string) =>
    run(() => decideDutyAction({ userId: a.id, date: a.date, kind: a.kind, decision }), text);

  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold text-primary">要處理的</h2>
      {error && (
        <p role="alert" className="mb-3 border-l-4 border-destructive bg-card px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <ul className="divide-y divide-divider rounded-md border border-border bg-card">
        {plans.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
            <p className="min-w-0 flex-1 basis-64 text-foreground">
              <span className="font-semibold text-primary">{p.name}</span> 送出 {Number(p.month.slice(5))} 月班表，上班 {p.days} 天
            </p>
            <Link href={links.shiftPlan(p.userId, p.month)} className={go}>
              看班表
            </Link>
          </li>
        ))}
        {changes.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-4 px-4 py-3">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-foreground">
                <span className="font-semibold text-primary">{c.name}</span> 要改班：{dayLabel(c.date)} 改成{c.toWork ? "上班" : "不上班"}
              </p>
              <p className="mt-0.5 break-words text-sm text-muted-foreground">{c.reason}</p>
            </div>
            <div>
              <ChangeButtons change={c} side="company" />
            </div>
          </li>
        ))}
        {requests.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-foreground">
                <span className="font-semibold text-primary">{r.name}</span> 申請補打卡
              </p>
              <p className="mt-0.5 break-words text-sm text-muted-foreground">
                {dayLabel(r.work_date)}
                {r.in_at && ` 上班 ${taipeiClock(r.in_at)}`}
                {r.out_at && ` 下班 ${taipeiClock(r.out_at)}`}，{r.place}。{r.reason}
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                className={act}
                disabled={pending}
                onClick={() => {
                  setNote("");
                  setReject(r);
                }}
              >
                退回
              </button>
              <button
                type="button"
                className={go}
                disabled={pending}
                onClick={() => run(() => decidePunchRequestAction({ id: r.id, ok: true }), `已核准 ${r.name} 的補打卡`)}
              >
                核准
              </button>
            </div>
          </li>
        ))}
        {alerts.map((a) => (
          <li key={`${a.kind}|${a.id}|${a.date}`} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-foreground">
                <span className="font-semibold text-primary">{a.name}</span>{" "}
                {a.kind === "absent" ? (a.date === date ? "該來沒來" : "沒來") : a.kind === "weekly" ? "例假來上班" : "沒有排班，來上班"}
              </p>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {a.kind === "absent"
                  ? `${dayLabel(a.date)} 沒打卡也沒請假${a.run > 1 ? `，已經連續 ${a.run} 個上班日` : ""}。會計會聯絡本人`
                  : `${dayLabel(a.date)} ${a.clock}${a.kind === "weekly" ? "。例假不能排班，請確認為什麼來。薪水照休息日的加給算" : ""}`}
              </p>
            </div>
            {a.kind === "weekly" && (
              <button type="button" className={act} disabled={pending} onClick={() => duty(a, "ok", "記下來了")}>
                知道了
              </button>
            )}
            {a.kind === "unscheduled" && (
              <div className="flex gap-2">
                <button type="button" className={act} disabled={pending} onClick={() => duty(a, "swap", `已把 ${dayLabel(a.date)} 排進 ${a.name} 的班表`)}>
                  改班，排進班表
                </button>
                <button type="button" className={go} disabled={pending} onClick={() => duty(a, "ok", "已核准那天上班")}>
                  核准上班
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>

      {reject && (
        <Modal
          title={`退回 ${reject.name} 的補打卡`}
          onClose={() => setReject(null)}
          footer={
            <>
              <button type="button" className={quiet} onClick={() => setReject(null)}>
                取消
              </button>
              <button
                type="button"
                className={main}
                disabled={pending || note.trim().length < 2}
                onClick={() => run(() => decidePunchRequestAction({ id: reject.id, ok: false, note }), "已退回", () => setReject(null))}
              >
                退回
              </button>
            </>
          }
        >
          <label className={label}>
            原因（本人會看到）
            <textarea rows={3} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} className={area} />
          </label>
          {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
        </Modal>
      )}
    </section>
  );
}
