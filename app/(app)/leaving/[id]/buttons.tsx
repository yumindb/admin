"use client";

import { useState } from "react";
import { Modal } from "@/components/payroll/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { SettledTrain } from "@/lib/certs/rules";
import type { PersonOption } from "@/lib/leaving/data";
import { LEAVING_TASKS, type Handover, type LeavingTasks, type LeavingUnit } from "@/lib/leaving/types";
import type { RequestStep } from "@/lib/requests/types";
import {
  checkLeavingTaskAction,
  cutDebtAction,
  saveHandoverAction,
  setLastDayAction,
  setLeavingTrainAction,
  signLeavingAction,
  undoLeavingAction,
} from "../actions";
import { area, digits, field, label, main, quiet, useRun } from "../controls";

const day = (d: string) => d.replaceAll("-", "/");

export function SignButton({ id, step }: { id: string; step: RequestStep }) {
  const { run, pending, error } = useRun();
  return (
    <div className="print:hidden">
      <button
        type="button"
        disabled={pending}
        onClick={() => run(() => signLeavingAction({ id, step }), "已簽收")}
        className={`${main} w-full`}
      >
        {pending ? "處理中…" : "簽收"}
      </button>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** 一個單位的移交 */
export function HandoverEdit({
  id,
  unit,
  value = {},
  people,
  debtLocked,
}: {
  id: string;
  unit: LeavingUnit;
  value?: Handover;
  people: readonly PersonOption[];
  /** 未清物已經記成扣項,金額不能再改 */
  debtLocked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [h, setH] = useState<Handover>(value);
  const { run, pending, error, setError } = useRun();
  const set = <K extends keyof Handover>(k: K) => (v: Handover[K]) => setH({ ...h, [k]: v });
  const save = () =>
    run(
      () =>
        saveHandoverAction({
          id,
          unit,
          skip: h.skip ?? false,
          items: h.items ?? "",
          note: h.note ?? "",
          debt: h.debt ?? 0,
          receiver: h.receiver ?? "",
          boss: h.boss ?? "",
        }),
      "已儲存",
      () => setOpen(false),
    );
  const who = (key: "receiver" | "boss", text: string) => (
    <label className={label}>
      {text}
      <select value={h[key] ?? ""} onChange={(e) => set(key)(e.target.value)} className={field}>
        <option value="">還沒</option>
        {h[key] && !people.some((p) => p.name === h[key]) && <option>{h[key]}</option>}
        {people.map((p) => (
          <option key={p.id}>{p.name}</option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="shrink-0 print:hidden">
      <button
        type="button"
        onClick={() => {
          setH(value);
          setError(null);
          setOpen(true);
        }}
        className={quiet}
        aria-label={`填${unit}的移交`}
      >
        {Object.keys(value).length ? "修改" : "填寫"}
      </button>
      {open && (
        <Modal
          wide
          title={unit}
          onClose={pending ? () => {} : () => setOpen(false)}
          footer={
            <button type="button" disabled={pending} onClick={save} className={`${main} w-full`}>
              {pending ? "處理中…" : "儲存"}
            </button>
          }
        >
          <div className="space-y-4">
            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
              <input
                type="checkbox"
                checked={h.skip ?? false}
                disabled={debtLocked && (value.debt ?? 0) > 0}
                onChange={(e) => set("skip")(e.target.checked)}
                className="size-6 shrink-0 accent-primary"
              />
              這個單位不用移交
            </label>
            {!h.skip && (
              <>
                <label className={label}>
                  應移交事項
                  <textarea
                    rows={3}
                    value={h.items ?? ""}
                    maxLength={300}
                    placeholder="例：公務車鑰匙、安全帽、圖說"
                    onChange={(e) => set("items")(e.target.value)}
                    className={area}
                  />
                </label>
                <label className={label}>
                  說明（選填）
                  <textarea rows={2} value={h.note ?? ""} maxLength={300} onChange={(e) => set("note")(e.target.value)} className={area} />
                </label>
                <label className={label}>
                  未清物金額（沒有就空白）
                  <input
                    inputMode="numeric"
                    value={h.debt ? String(h.debt) : ""}
                    disabled={debtLocked}
                    onChange={(e) => set("debt")(Number(digits(e.target.value)))}
                    className={`${field} disabled:bg-muted`}
                  />
                </label>
                <div className="grid grid-cols-2 gap-3">
                  {who("receiver", "接收人")}
                  {who("boss", "主管")}
                </div>
              </>
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>
        </Modal>
      )}
    </div>
  );
}

/** 未清物:本人書面同意之後才能從薪水扣 */
export function CutDebt({ id, today, total }: { id: string; today: string; total: number }) {
  const [on, setOn] = useState(today);
  const [agreed, setAgreed] = useState(false);
  const { run, pending, error } = useRun();
  return (
    <div className="mt-3 border-t border-divider pt-3 print:hidden">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="size-6 shrink-0 accent-primary" />
        本人已經書面同意從薪水扣
      </label>
      {agreed && (
        <div className="mt-2 flex flex-wrap items-end gap-3">
          <label className={label}>
            同意的日期
            <input type="date" value={on} max={today} onChange={(e) => setOn(e.target.value)} className={`${field} w-44`} />
          </label>
          <button type="button" disabled={pending || !on} onClick={() => run(() => cutDebtAction({ id, agreedOn: on }), "已記扣項")} className={main}>
            {pending ? "處理中…" : `從薪水扣 ${total.toLocaleString("zh-TW")} 元`}
          </button>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  );
}

const WAIVE = "公司的原因離職（例如資遣），不用繳回進修費用";

/** 還沒離職:進修費用要不要繳回 */
export function TrainWaive({ id, waived }: { id: string; waived: boolean }) {
  const { run, pending, error } = useRun();
  return (
    <div className="print:hidden">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
        <input
          type="checkbox"
          checked={waived}
          disabled={pending}
          onChange={(e) => {
            const on = e.target.checked;
            run(() => setLeavingTrainAction({ id, waived: on, cut: null, repaidOn: null }), on ? "不用繳回" : "照約定繳回");
          }}
          className="size-6 shrink-0 accent-primary"
        />
        {WAIVE}
      </label>
      {error && <p className="mt-1 text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** 已經離職:改從薪水扣多少、其餘的哪天還清 */
export function TrainEdit({ id, train, waived: initial, today }: { id: string; train: SettledTrain; waived: boolean; today: string }) {
  const [open, setOpen] = useState(false);
  const [waived, setWaived] = useState(initial);
  const [cut, setCut] = useState(String(initial ? train.total : train.cut));
  const [repaidOn, setRepaidOn] = useState(train.repaid_on ?? "");
  const { run, pending, error } = useRun();
  const rest = train.total - Number(cut || 0);
  return (
    <span className="print:hidden">
      <button type="button" onClick={() => setOpen(true)} className={quiet}>
        改進修扣款
      </button>
      <ConfirmDialog
        open={open}
        title={`進修費用要繳回 ${train.total.toLocaleString("zh-TW")} 元`}
        confirmText="儲存"
        pending={pending}
        confirmDisabled={!waived && (cut === "" || rest < 0)}
        onConfirm={() =>
          run(
            () =>
              setLeavingTrainAction({
                id,
                waived,
                cut: waived ? 0 : Number(cut),
                repaidOn: !waived && rest > 0 && repaidOn ? repaidOn : null,
              }),
            "已儲存",
            () => setOpen(false),
          )
        }
        onCancel={() => setOpen(false)}
      >
        <div className="space-y-4">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
            <input type="checkbox" checked={waived} onChange={(e) => setWaived(e.target.checked)} className="size-6 shrink-0 accent-primary" />
            {WAIVE}
          </label>
          {!waived && (
            <>
              <label className={label}>
                從最後的薪水扣（元）
                <input inputMode="numeric" value={cut} onChange={(e) => setCut(digits(e.target.value))} className={field} />
              </label>
              {rest < 0 && <p className="text-sm text-destructive">不能超過要繳回的金額</p>}
              {rest > 0 && (
                <label className={label}>
                  其餘 {rest.toLocaleString("zh-TW")} 元，本人哪天還清（還沒還就空白）
                  <input type="date" max={today} value={repaidOn} onChange={(e) => setRepaidOn(e.target.value)} className={field} />
                </label>
              )}
            </>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
      </ConfirmDialog>
    </span>
  );
}

/** 退保、薪資單、服務證明書 */
export function TaskList({ id, tasks, canEdit }: { id: string; tasks: LeavingTasks; canEdit: boolean }) {
  const { run, pending, error } = useRun();
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold text-primary">要辦的事</h2>
      <ul className="divide-y divide-divider rounded-lg border border-border bg-card">
        {LEAVING_TASKS.map((t) => (
          <li key={t.key}>
            <label className={`flex min-h-12 items-center gap-3 px-4 py-2 text-base ${canEdit ? "cursor-pointer" : ""}`}>
              <input
                type="checkbox"
                checked={Boolean(tasks[t.key])}
                disabled={!canEdit || pending}
                onChange={(e) => {
                  const on = e.target.checked;
                  run(() => checkLeavingTaskAction({ id, task: t.key, on }), on ? "已記錄" : "已取消");
                }}
                className="size-6 shrink-0 accent-primary"
              />
              <span className="min-w-0 flex-1">{t.label}</span>
              {tasks[t.key] && <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{day(tasks[t.key]!)}</span>}
            </label>
          </li>
        ))}
      </ul>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </section>
  );
}

/** 雙方講好的最後上班日 */
export function LastDay({ id, lastOn, appliedOn, today }: { id: string; lastOn: string; appliedOn: string; today: string }) {
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState(lastOn);
  const { run, pending, error, setError } = useRun();
  return (
    <div className="print:hidden">
      <button
        type="button"
        onClick={() => {
          setOn(lastOn);
          setError(null);
          setOpen(true);
        }}
        className={quiet}
      >
        改最後上班日
      </button>
      <ConfirmDialog
        open={open}
        title="改最後上班日"
        description="雙方講好的日期。存檔後會通知本人；過了這天，系統自動結清並停用帳號。"
        confirmText="儲存"
        cancelText="先不要"
        pending={pending}
        confirmDisabled={!on || on === lastOn}
        onCancel={() => setOpen(false)}
        onConfirm={() => run(() => setLastDayAction({ id, lastOn: on }), "已改好", () => setOpen(false))}
      >
        <input type="date" aria-label="最後上班日" value={on} min={appliedOn} onChange={(e) => setOn(e.target.value)} className={field} />
        {on && on < today && <p className="text-sm text-warning-strong">這天已經過了，存檔後會馬上結清。</p>}
        {error && <p className="text-sm text-destructive">{error}</p>}
      </ConfirmDialog>
    </div>
  );
}

/** 還沒離職 = 雙方同意撤回;已經離職 = 撤銷,恢復在職 */
export function UndoLeaving({ id, left }: { id: string; left: boolean }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const { run, pending, error, setError } = useRun();
  const text = left ? "撤銷離職，恢復在職" : "雙方同意撤回";
  return (
    <div className="print:hidden">
      <button
        type="button"
        onClick={() => {
          setNote("");
          setError(null);
          setOpen(true);
        }}
        className={quiet}
      >
        {text}
      </button>
      <ConfirmDialog
        open={open}
        title={text}
        description={
          left
            ? "恢復在職，帳號可以登入。結清時加的特休、補休、曠職扣薪、未清物會拿掉，預支照原本每月扣；已經鎖定的月份不會動。離職時退回的申請要本人重送，勞健保要重新加保。"
            : "這張離職單作廢，本人繼續上班。會通知本人。"
        }
        confirmText={left ? "恢復在職" : "撤回"}
        cancelText="先不要"
        danger
        pending={pending}
        confirmDisabled={note.trim().length < 2}
        onCancel={() => setOpen(false)}
        onConfirm={() => run(() => undoLeavingAction({ id, note }), left ? "已恢復在職" : "已撤回", () => setOpen(false))}
      >
        <label className={label}>
          原因
          <textarea rows={2} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} className={area} />
        </label>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </ConfirmDialog>
    </div>
  );
}
