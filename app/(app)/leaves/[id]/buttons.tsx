"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Modal } from "@/components/payroll/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { num, type LeaveKind, type LeaveStep } from "@/lib/leaves/rules";
import {
  cancelLeaveAction,
  classifyLeaveAction,
  cutLeaveAction,
  decideLeaveAction,
  returnLeaveAction,
  undoLeaveAction,
  type LeaveResult,
} from "../actions";

const area =
  "mt-1.5 block w-full resize-y rounded-md border border-border bg-white px-3 py-2.5 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";
const field =
  "mt-1.5 block h-12 w-full rounded-md border border-border bg-white px-3 text-base tabular-nums outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";
const quiet =
  "inline-flex h-11 items-center rounded-md border border-border bg-white px-5 text-sm text-foreground hover:border-copper disabled:opacity-50";
const main = "h-12 rounded-md bg-primary px-5 text-base font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50";
const back = "h-12 rounded-md border border-border bg-white px-5 text-base text-destructive hover:border-destructive disabled:opacity-50";
const box = "rounded-lg border border-border bg-card p-4 print:hidden";

/** 送出一個動作:成功提示(伺服器有話說就用伺服器的)、失敗寫在原地,兩種都重新讀一次 */
function useRun() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (action: () => Promise<LeaveResult>, success: string, then?: () => void) =>
    start(async () => {
      setError(null);
      const res = await action();
      if (res.ok) {
        toast.success(res.notice ?? success);
        then?.();
      } else setError(res.error);
      router.refresh();
    });
  return { run, pending, error, setError };
}

/** 通過 / 退回。意見共用一格:通過選填、退回必填。blocked = 只能退回的原因 */
export function DecideForm({ id, step, final, blocked }: { id: string; step: LeaveStep; final: boolean; blocked: string | null }) {
  const [comment, setComment] = useState("");
  const { run, pending, error, setError } = useRun();
  function decide(approve: boolean) {
    if (!approve && comment.trim().length < 2) return setError("退回要寫原因（至少 2 個字）");
    run(
      () => decideLeaveAction({ id, step, approve, comment: comment.trim() || undefined }),
      approve ? (final ? "已核准" : "已通過，送下一關") : "已退回",
    );
  }
  return (
    <div className={box}>
      {blocked && <p className="mb-3 text-sm font-medium text-destructive">{blocked}</p>}
      <label className="block text-sm font-medium text-foreground">
        意見（退回一定要寫）
        <textarea rows={2} value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} className={area} />
      </label>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      <div className={`mt-3 grid gap-3 ${blocked ? "" : "grid-cols-2"}`}>
        <button type="button" disabled={pending} onClick={() => decide(false)} className={back}>
          退回
        </button>
        {!blocked && (
          <button type="button" disabled={pending} onClick={() => decide(true)} className={main}>
            {pending ? "處理中…" : final ? "核准" : "通過"}
          </button>
        )}
      </div>
    </div>
  );
}

export function ClassifyForm({
  id,
  current,
  options,
}: {
  id: string;
  /** 已經判定過的;還沒有人簽之前可以改判 */
  current: string | null;
  options: { value: LeaveKind; text: string }[];
}) {
  const [kind, setKind] = useState(current ?? "");
  const { run, pending, error, setError } = useRun();
  return (
    <div className={box}>
      <label className="block text-sm font-medium text-foreground">
        {current ? "改判假別" : "這張是哪一種假"}
        <select value={kind} onChange={(e) => setKind(e.target.value)} className={field}>
          <option value="">選一種</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.text}
            </option>
          ))}
        </select>
      </label>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      <button
        type="button"
        disabled={pending || kind === current}
        onClick={() => (kind ? run(() => classifyLeaveAction({ id, kind: kind as LeaveKind }), "已判定") : setError("要選一種假別"))}
        className={`${main} mt-3 w-full`}
      >
        {pending ? "處理中…" : "確定"}
      </button>
    </div>
  );
}

export function CutForm({ id, rows }: { id: string; rows: { month: string; label: string; days: number; max: number }[] }) {
  const [amounts, setAmounts] = useState(() => Object.fromEntries(rows.map((r) => [r.month, String(r.max)])));
  const { run, pending, error, setError } = useRun();
  function submit() {
    const list = rows.map((r) => ({ month: r.month, amount: Number(amounts[r.month]) || 0, max: r.max, label: r.label }));
    const over = list.find((r) => r.amount > r.max);
    if (over) return setError(`${over.label}照法令最多可扣 ${over.max.toLocaleString("zh-TW")} 元`);
    const send = list.filter((r) => r.amount > 0);
    if (send.length === 0) return setError("要填金額");
    run(() => cutLeaveAction({ id, rows: send.map(({ month, amount }) => ({ month, amount })) }), "已記進加減項");
  }
  return (
    <div className="mt-3 space-y-3">
      {rows.map((r) => (
        <label key={r.month} className="block text-sm font-medium text-foreground">
          {r.label}，{num(r.days)} 天
          <input
            inputMode="numeric"
            value={amounts[r.month] ?? ""}
            onChange={(e) => setAmounts({ ...amounts, [r.month]: e.target.value.replace(/[^0-9]/g, "").slice(0, 7) })}
            className={field}
          />
          <span className="mt-1 block font-normal tabular-nums text-muted-foreground">
            照法令最多可扣 {r.max.toLocaleString("zh-TW")} 元
          </span>
        </label>
      ))}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <button type="button" disabled={pending} onClick={submit} className={`${main} w-full`}>
        {pending ? "處理中…" : "記扣項"}
      </button>
    </div>
  );
}

export function ReturnForm({ id, min, max, today }: { id: string; min: string; max: string; today: string }) {
  const [on, setOn] = useState(today >= min && today <= max ? today : "");
  const [asking, setAsking] = useState(false);
  const { run, pending, error, setError } = useRun();
  return (
    <div className={box}>
      <label className="block text-sm font-medium text-foreground">
        提前復職，哪天回來上班
        <input type="date" min={min} max={max} value={on} onChange={(e) => setOn(e.target.value)} className={field} />
      </label>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      <button type="button" disabled={pending} onClick={() => (on ? setAsking(true) : setError("要選復職日"))} className={`${quiet} mt-3`}>
        存復職日
      </button>
      <ConfirmDialog
        open={asking}
        title={`${on.replaceAll("-", "/")} 起復職`}
        description="留職停薪到前一天為止，底薪從復職那天開始算。"
        confirmText="確定復職"
        cancelText="先不要"
        pending={pending}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          run(() => returnLeaveAction({ id, back: on }), "已存復職日");
          setAsking(false);
        }}
      />
    </div>
  );
}

export function UndoLeave({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const { run, pending, error, setError } = useRun();
  return (
    <div className="print:hidden">
      <button type="button" onClick={() => setOpen(true)} className={quiet}>
        撤銷核准
      </button>
      {open && (
        <Modal
          title="撤銷核准"
          subtitle="寫進出勤登記的那幾天、記過的扣項會一起拿掉。"
          onClose={pending ? () => {} : () => setOpen(false)}
          footer={
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                note.trim().length < 2
                  ? setError("撤銷要寫原因（至少 2 個字）")
                  : run(() => undoLeaveAction({ id, note: note.trim() }), "已撤銷", () => setOpen(false))
              }
              className={`${back} w-full`}
            >
              {pending ? "處理中…" : "撤銷核准"}
            </button>
          }
        >
          <label className="block text-sm font-medium text-foreground">
            原因
            <textarea rows={2} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} className={area} />
          </label>
          {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
        </Modal>
      )}
    </div>
  );
}

export function CancelLeave({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const { run, pending, error } = useRun();
  return (
    <div className="print:hidden">
      <button type="button" onClick={() => setOpen(true)} className={quiet}>
        取消這張假單
      </button>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      <ConfirmDialog
        open={open}
        title="取消這張假單"
        description="取消後不能復原，要請假得重新送一張。"
        confirmText="取消假單"
        cancelText="先不要"
        danger
        pending={pending}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          run(() => cancelLeaveAction({ id }), "已取消");
          setOpen(false);
        }}
      />
    </div>
  );
}
