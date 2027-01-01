"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Modal } from "@/components/payroll/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { movePlan, planText, type PlanRow } from "@/lib/requests/advance";
import type { RequestStep } from "@/lib/requests/types";
import {
  cancelRequestAction,
  clearDueAction,
  decideRequestAction,
  moveDeductionAction,
  payAdvanceAction,
  returnAdvanceAction,
  undoAllowanceAction,
  type RequestResult,
} from "../actions";

const area =
  "mt-1.5 block w-full resize-y rounded-md border border-border bg-white px-3 py-2.5 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";
const field =
  "mt-1.5 block h-12 w-full rounded-md border border-border bg-white px-3 text-base tabular-nums outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";
const quiet =
  "inline-flex h-11 items-center rounded-md border border-border bg-white px-5 text-sm text-foreground hover:border-copper disabled:opacity-50";
const main = "h-12 rounded-md bg-primary px-5 text-base font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50";
const back = "h-12 rounded-md border border-border bg-white px-5 text-base text-destructive hover:border-destructive disabled:opacity-50";

/** 送出一個動作:成功提示、失敗寫在原地,兩種都重新讀一次 */
function useRun() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (action: () => Promise<RequestResult>, success: string, then?: () => void) =>
    start(async () => {
      setError(null);
      const res = await action();
      if (res.ok) {
        toast.success(success);
        then?.();
      } else setError(res.error);
      router.refresh();
    });
  return { run, pending, error, setError };
}

/** 通過 / 退回。意見共用一格:通過選填、退回必填 */
export function DecideForm({ id, step, final }: { id: string; step: RequestStep; final: boolean }) {
  const [comment, setComment] = useState("");
  const { run, pending, error, setError } = useRun();
  function decide(approve: boolean) {
    if (!approve && comment.trim().length < 2) return setError("退回要寫原因（至少 2 個字）");
    run(
      () => decideRequestAction({ id, step, approve, comment: comment.trim() || undefined }),
      approve ? (final ? "已核准" : "已通過，送下一關") : "已退回",
    );
  }
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <label className="block text-sm font-medium text-foreground">
        意見（退回一定要寫，申請人看得到）
        <textarea rows={2} value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} className={area} />
      </label>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      <div className="mt-3 grid grid-cols-2 gap-3">
        <button type="button" disabled={pending} onClick={() => decide(false)} className={back}>
          退回
        </button>
        <button type="button" disabled={pending} onClick={() => decide(true)} className={main}>
          {pending ? "處理中…" : final ? "核准" : "通過"}
        </button>
      </div>
    </div>
  );
}

/** 核准後:會計匯完錢按這裡,扣款就排進薪水 */
export function PayForm({ id, today, plan, transfer }: { id: string; today: string; plan: string; /** 從哪裡匯多少 */ transfer: string }) {
  const [paidOn, setPaidOn] = useState(today);
  const [returning, setReturning] = useState(false);
  const [comment, setComment] = useState("");
  const { run, pending, error, setError } = useRun();
  return (
    <section className="rounded-lg border border-border bg-card p-4 print:hidden">
      <p className="mb-3 text-base font-medium tabular-nums text-primary">{transfer}</p>
      <label className="block text-sm font-medium text-foreground">
        匯款日期
        <input type="date" value={paidOn} max={today} onChange={(e) => setPaidOn(e.target.value)} className={field} />
      </label>
      <p className="mt-3 text-sm text-muted-foreground">按了之後會排進薪水：{plan}</p>
      {error && !returning && <p className="mt-2 text-sm text-destructive">{error}</p>}
      <div className="mt-3 grid grid-cols-2 gap-3">
        <button type="button" disabled={pending} onClick={() => setReturning(true)} className={back}>
          退回
        </button>
        <button
          type="button"
          disabled={pending || !paidOn}
          onClick={() => run(() => payAdvanceAction({ id, paidOn }), "已記錄匯款，扣款排進薪水了")}
          className={main}
        >
          {pending ? "處理中…" : "已匯款"}
        </button>
      </div>
      <ConfirmDialog
        open={returning}
        title="退回這張預支"
        description="還沒匯款才能退回。申請人看得到原因。"
        confirmText="退回"
        cancelText="先不要"
        danger
        pending={pending}
        confirmDisabled={comment.trim().length < 2}
        onCancel={() => {
          setError(null);
          setReturning(false);
        }}
        onConfirm={() => run(() => returnAdvanceAction({ id, comment: comment.trim() }), "已退回", () => setReturning(false))}
      >
        <label className="block text-sm font-medium text-foreground">
          退回原因
          <textarea rows={2} value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} className={area} />
        </label>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </ConfirmDialog>
    </section>
  );
}

const monthName = (m: string) => `${Number(m.slice(5))} 月`;

/** 改最近這一期扣多少,剩下的從下個月重排 */
export function MoveDeduction({
  id,
  open: rows,
  per,
  active,
}: {
  id: string;
  open: readonly PlanRow[];
  per: number;
  active: boolean;
}) {
  const now = rows[0];
  const left = rows.reduce((t, r) => t + r.amount, 0);
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [agreed, setAgreed] = useState(false);
  const { run, pending, error, setError } = useRun();
  const amount = to === "" ? null : Number(to);
  const more = amount !== null && amount > now.amount;
  const next = amount !== null && amount <= left ? movePlan({ open: rows, per, to: amount, active }) : null;
  const rest = next?.rows.filter((r) => r.month !== now.month) ?? [];

  function save() {
    if (amount === null) return setError("要填這個月扣多少");
    if (amount > left) return setError(`最多 ${left.toLocaleString("zh-TW")} 元`);
    if (!reason.trim()) return setError("要寫原因");
    if (more && !agreed) return setError("扣得比原本多，要本人書面同意");
    run(() => moveDeductionAction({ id, to: amount, reason: reason.trim(), agreed, left }), "已改好", () => setOpen(false));
  }

  return (
    <div className="print:hidden">
      <button
        type="button"
        onClick={() => {
          setTo("");
          setReason("");
          setAgreed(false);
          setError(null);
          setOpen(true);
        }}
        className={quiet}
      >
        改 {monthName(now.month)}扣款
      </button>
      {open && (
        <Modal
          title={`改 ${monthName(now.month)}扣款`}
          subtitle={`原本扣 ${now.amount.toLocaleString("zh-TW")} 元，還沒扣的共 ${left.toLocaleString("zh-TW")} 元`}
          onClose={() => !pending && setOpen(false)}
          footer={
            <button type="button" disabled={pending} onClick={save} className={`${main} w-full`}>
              {pending ? "處理中…" : "儲存"}
            </button>
          }
        >
          <div className="space-y-4">
            <label className="block text-sm font-medium text-foreground">
              {monthName(now.month)}改扣多少（0 = 這個月不扣）
              <input
                inputMode="numeric"
                value={to}
                onChange={(e) => setTo(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
                className={field}
              />
            </label>
            {next && (
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {next.due > 0
                  ? `已離職，剩下的 ${next.due.toLocaleString("zh-TW")} 元改成要本人另外還`
                  : rest.length > 0
                    ? `剩下的：${planText(rest)}`
                    : "這個月扣完就還清"}
              </p>
            )}
            <label className="block text-sm font-medium text-foreground">
              原因
              <textarea rows={2} value={reason} maxLength={120} onChange={(e) => setReason(e.target.value)} className={area} />
            </label>
            {more && (
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="size-6 shrink-0 accent-primary" />
                扣得比原本多，本人已經書面同意
              </label>
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>
        </Modal>
      )}
    </div>
  );
}

/** 一顆按鈕 + 確認框 */
function Confirmed({
  button,
  title,
  description,
  confirm,
  success,
  danger,
  action,
}: {
  button: string;
  title: string;
  description: string;
  confirm: string;
  success: string;
  danger?: boolean;
  action: () => Promise<RequestResult>;
}) {
  const [open, setOpen] = useState(false);
  const { run, pending, error, setError } = useRun();
  return (
    <div className="print:hidden">
      <button type="button" onClick={() => setOpen(true)} className={quiet}>
        {button}
      </button>
      <ConfirmDialog
        open={open}
        title={title}
        description={description}
        confirmText={confirm}
        cancelText="先不要"
        danger={danger}
        pending={pending}
        onCancel={() => {
          setError(null);
          setOpen(false);
        }}
        onConfirm={() => run(action, success, () => setOpen(false))}
      >
        {error && <p className="text-sm text-destructive">{error}</p>}
      </ConfirmDialog>
    </div>
  );
}

export function CancelRequest({ id }: { id: string }) {
  return (
    <Confirmed
      button="取消申請"
      title="取消這張申請"
      description="取消後不能復原，要申請得重新送一張。"
      confirm="取消申請"
      success="已取消"
      danger
      action={() => cancelRequestAction({ id })}
    />
  );
}

export function ClearDue({ id, due }: { id: string; due: number }) {
  return (
    <Confirmed
      button="本人已還清"
      title="本人已經還清了嗎"
      description={`確認已經收到 ${due.toLocaleString("zh-TW")} 元。`}
      confirm="已還清"
      success="已記錄還清"
      action={() => clearDueAction({ id })}
    />
  );
}

export function UndoAllowance({ id }: { id: string }) {
  return (
    <Confirmed
      button="取消核准"
      title="取消核准"
      description="薪水裡的這筆加項會拿掉，申請單回到核定人那一關，可以重新核准或退回。"
      confirm="取消核准"
      success="已取消核准"
      danger
      action={() => undoAllowanceAction({ id })}
    />
  );
}
