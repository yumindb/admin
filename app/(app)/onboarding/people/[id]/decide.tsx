"use client";

import { useState } from "react";
import { Modal } from "@/components/payroll/modal";
import { area, label, main, quiet, useRun } from "../../../leaving/controls";
import { decideDetailEditAction } from "../../actions";

/** 確認或退回員工送的更新。換薪水帳戶要先勾「打過電話了」 */
export function DecideEdit({ employeeId, editId, own, bank }: { employeeId: string; editId: string; own: boolean; bank: boolean }) {
  const ok = useRun();
  const back = useRun();
  const [called, setCalled] = useState(false);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (own) return <p className="mt-4 text-sm text-muted-foreground">自己的資料要請別人確認。</p>;
  return (
    <div className="mt-4">
      {bank && (
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
          <input type="checkbox" checked={called} onChange={(e) => setCalled(e.target.checked)} className="size-6 shrink-0 accent-primary" />
          打過電話，是本人要換
        </label>
      )}
      {ok.error && <p className="mt-2 text-sm text-destructive">{ok.error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={() => setOpen(true)} disabled={ok.pending} className={`${quiet} h-12`}>
          退回
        </button>
        <button
          type="button"
          disabled={ok.pending || (bank && !called)}
          onClick={() => ok.run(() => decideDetailEditAction(employeeId, editId, null), "已更新")}
          className={`${main} flex-1`}
        >
          {ok.pending ? "更新中…" : "確認更新"}
        </button>
      </div>
      {open && (
        <Modal
          title="退回請本人改"
          onClose={() => !back.pending && setOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setOpen(false)} disabled={back.pending} className={quiet}>
                取消
              </button>
              <button
                type="button"
                disabled={back.pending || !reason.trim()}
                onClick={() => back.run(() => decideDetailEditAction(employeeId, editId, reason), "已退回", () => setOpen(false))}
                className={main}
              >
                退回
              </button>
            </>
          }
        >
          <label className={label}>
            原因（本人會看到）
            <textarea value={reason} maxLength={100} rows={3} onChange={(e) => setReason(e.target.value)} className={area} />
          </label>
          {back.error && <p className="mt-3 text-sm text-destructive">{back.error}</p>}
        </Modal>
      )}
    </div>
  );
}
