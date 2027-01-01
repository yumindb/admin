"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Modal } from "@/components/payroll/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { NOTE_AWOL } from "@/lib/payroll/attendance-days";
import type { AwolPerson, NoShowPerson } from "@/lib/leaving/data";
import { FIRE_HOW, FIRE_REASONS, FIRE_WITHIN_DAYS, LEAVING_NOTE_MAX, fireDays, fireMessage } from "@/lib/leaving/types";
import { links } from "@/lib/links";
import { excuseAwolAction, fireAction, markNoShowAction, setAwolAccountAction } from "./actions";
import { area, field, label, main, quiet, useRun } from "./controls";

const short = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;

/** 一個曠職的人:哪幾天、最晚哪天前要處理、三個動作 */
export function AwolCard({ person: p, today }: { person: AwolPerson; today: string }) {
  const [open, setOpen] = useState<"excuse" | "account" | "fire" | null>(null);
  return (
    <div className={`h-full rounded-lg border border-border border-l-4 bg-card p-4 ${p.hit ? "border-l-destructive" : "border-l-warning"}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-base font-semibold text-primary">{p.name}</h2>
        {p.phone ? (
          <a href={`tel:${p.phone}`} className="text-sm tabular-nums text-accent underline underline-offset-4">
            {p.phone}
          </a>
        ) : (
          <span className="text-sm text-muted-foreground">沒有電話</span>
        )}
      </div>
      <p className="mt-1 text-base tabular-nums text-foreground">
        曠職 {p.dates.length} 天：{p.dates.map(short).join("、")}
      </p>
      {p.blank.length > 0 && (
        <p className="text-sm tabular-nums text-muted-foreground">之後還有 {p.blank.length} 個上班日沒登記出勤</p>
      )}
      <p className={`mt-1 text-sm ${p.hit ? "text-destructive" : "text-muted-foreground"}`}>
        {p.hit
          ? `${p.hit.reason === "streak" ? "已經連續 3 個工作日" : "一個月內已經 6 天"}，最晚 ${short(p.hit.before)} 前要列為離職；超過 ${FIRE_WITHIN_DAYS} 天就不能用曠職當理由`
          : "先聯絡本人。連續 3 個工作日、或一個月內 6 天，就可以列為離職"}
      </p>
      {p.accountActive === false && <p className="mt-1 text-sm text-warning-strong">登入帳號停用中</p>}
      <div className="mt-3 flex gap-2 max-sm:*:flex-1 max-sm:*:px-1">
        <button type="button" onClick={() => setOpen("excuse")} className={quiet}>
          有正當理由
        </button>
        {p.accountActive !== null && (
          <button type="button" onClick={() => setOpen("account")} className={quiet}>
            {p.accountActive ? "停用帳號" : "恢復帳號"}
          </button>
        )}
        <button type="button" onClick={() => setOpen("fire")} className={`${quiet} text-destructive hover:border-destructive`}>
          列為離職
        </button>
      </div>
      {open === "excuse" && <Excuse person={p} onClose={() => setOpen(null)} />}
      {open === "account" && <Account person={p} onClose={() => setOpen(null)} />}
      {open === "fire" && <Fire person={p} today={today} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** 該來沒來、還沒登記的人:第 1 天就列出來,會計聯絡過再按 */
export function NoShowCard({ person: p }: { person: NoShowPerson }) {
  const [open, setOpen] = useState<"awol" | "excuse" | null>(null);
  const { run, pending, error } = useRun();
  const close = () => setOpen(null);
  return (
    <div className="h-full rounded-lg border border-border border-l-4 border-l-warning bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-base font-semibold text-primary">{p.name}</h3>
        {p.phone ? (
          <a href={`tel:${p.phone}`} className="text-sm tabular-nums text-accent underline underline-offset-4">
            {p.phone}
          </a>
        ) : (
          <span className="text-sm text-muted-foreground">沒有電話</span>
        )}
      </div>
      <p className="mt-1 text-base tabular-nums text-foreground">
        {p.dates.length} 天：{p.dates.map(short).join("、")}
      </p>
      <div className="mt-3 flex gap-2 max-sm:*:flex-1 max-sm:*:px-1">
        <button type="button" onClick={() => setOpen("excuse")} className={quiet}>
          有正當理由
        </button>
        <button type="button" onClick={() => setOpen("awol")} className={quiet}>
          記成曠職
        </button>
      </div>
      {open === "awol" && (
        <ConfirmDialog
          open
          title={`把${p.name}這 ${p.dates.length} 天記成曠職？`}
          description={`${p.dates.map(short).join("、")}。曠職沒有薪水，那一季也沒有績效獎金。`}
          confirmText="記成曠職"
          cancelText="先不要"
          danger
          pending={pending}
          onCancel={close}
          onConfirm={() => run(() => markNoShowAction({ employeeId: p.id, days: p.dates, reason: "" }), "已記成曠職", close)}
        >
          {error && <p className="text-sm text-destructive">{error}</p>}
        </ConfirmDialog>
      )}
      {open === "excuse" && <Excuse person={p} fresh onClose={close} />}
    </div>
  );
}

/** fresh = 出勤登記還沒寫的日子(寫一筆沒來加原因);不是 = 已經記成曠職,把備註改掉 */
function Excuse({ person: p, fresh = false, onClose }: { person: Pick<AwolPerson, "id" | "name" | "dates">; fresh?: boolean; onClose: () => void }) {
  const [days, setDays] = useState<string[]>(p.dates);
  const [reason, setReason] = useState("");
  const { run, pending, error, setError } = useRun();
  function save() {
    if (days.length === 0) return setError("要選哪幾天");
    if (reason.trim().length < 2) return setError("要寫原因（至少 2 個字）");
    run(
      () => (fresh ? markNoShowAction : excuseAwolAction)({ employeeId: p.id, days, reason }),
      fresh ? "已登記" : "已改好，請本人補請假單",
      onClose,
    );
  }
  return (
    <Modal
      title={`${p.name}有正當理由`}
      subtitle={fresh ? "出勤登記會記那幾天沒來，並寫上這個原因" : `出勤登記的「${NOTE_AWOL}」會改成這個原因`}
      onClose={pending ? () => {} : onClose}
      footer={
        <button type="button" disabled={pending} onClick={save} className={`${main} w-full`}>
          {pending ? "處理中…" : "儲存"}
        </button>
      }
    >
      <fieldset>
        <legend className={label}>哪幾天</legend>
        <div className="mt-1.5 flex flex-wrap gap-2">
          {p.dates.map((d) => {
            const on = days.includes(d);
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                onClick={() => setDays(on ? days.filter((x) => x !== d) : [...days, d])}
                className={`h-11 rounded-md border px-4 text-base tabular-nums ${
                  on ? "border-accent bg-copper-soft text-accent" : "border-border bg-white text-muted-foreground"
                }`}
              >
                {short(d)}
              </button>
            );
          })}
        </div>
      </fieldset>
      <label className={`${label} mt-4`}>
        原因
        <input value={reason} maxLength={60} placeholder="例：住院、家人過世" onChange={(e) => setReason(e.target.value)} className={field} />
      </label>
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
    </Modal>
  );
}

function Account({ person: p, onClose }: { person: AwolPerson; onClose: () => void }) {
  const { run, pending, error } = useRun();
  const on = p.accountActive === false;
  return (
    <ConfirmDialog
      open
      title={on ? `恢復${p.name}的帳號` : `停用${p.name}的帳號`}
      description={on ? "本人可以再登入。" : "本人馬上不能登入，還沒有列為離職。之後可以再恢復。"}
      confirmText={on ? "恢復帳號" : "停用帳號"}
      cancelText="先不要"
      danger={!on}
      pending={pending}
      onCancel={onClose}
      onConfirm={() => run(() => setAwolAccountAction({ employeeId: p.id, on }), on ? "已恢復帳號" : "已停用帳號", onClose)}
    >
      {error && <p className="text-sm text-destructive">{error}</p>}
    </ConfirmDialog>
  );
}

function Fire({ person: p, today, onClose }: { person: AwolPerson; today: string; onClose: () => void }) {
  const router = useRouter();
  const reasons = p.hit ? FIRE_REASONS : FIRE_REASONS.filter((r) => !r.includes("曠職"));
  const [reason, setReason] = useState<(typeof FIRE_REASONS)[number]>(
    p.hit ? (p.hit.reason === "streak" ? FIRE_REASONS[0] : FIRE_REASONS[1]) : reasons[0],
  );
  const [note, setNote] = useState("");
  const [on, setOn] = useState(today);
  const [how, setHow] = useState<(typeof FIRE_HOW)[number] | "">("");
  const [told, setTold] = useState(false);
  /** null = 照上面選的自動寫;改過就用改過的 */
  const [edited, setEdited] = useState<string | null>(null);
  const { run, pending, error, setError } = useRun();
  const last = p.hit ? p.hit.dates[p.hit.dates.length - 1] : p.dates[p.dates.length - 1];
  const days = fireDays(p, on);
  const message = edited ?? fireMessage({ name: p.name, company: p.company, days: days.length ? days : p.dates, reason, on, today });

  async function copy() {
    try {
      await navigator.clipboard.writeText(message);
      toast.success("已複製，貼到 LINE 或簡訊傳給本人");
    } catch {
      setError("這個瀏覽器不能自動複製，請自己選取文字");
    }
  }
  function save() {
    if (reason === "其他" && !note.trim()) return setError("選「其他」要寫說明");
    if (!on || on < last || on > today) return setError(`通知日期要在 ${short(last)} 到今天之間`);
    if (!how) return setError("要選怎麼通知的");
    if (!told) return setError("要先通知本人，再列為離職");
    run(
      () => fireAction({ employeeId: p.id, reason, note, how, on, told: true }),
      "已列為離職",
      (res) => router.push(links.leaving(res.id)),
    );
  }

  return (
    <Modal
      wide
      title={`${p.name}列為離職`}
      subtitle="按下去會停用帳號、結清薪水。通知本人的那天就是離職日"
      onClose={pending ? () => {} : onClose}
      footer={
        <button type="button" disabled={pending} onClick={save} className={`${main} w-full`}>
          {pending ? "處理中…" : "列為離職"}
        </button>
      }
    >
      <div className="space-y-4">
        <label className={label}>
          退職原因
          <select value={reason} onChange={(e) => setReason(e.target.value as typeof reason)} className={field}>
            {reasons.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        {reason === "其他" && (
          <label className={label}>
            說明
            <textarea rows={2} value={note} maxLength={LEAVING_NOTE_MAX} onChange={(e) => setNote(e.target.value)} className={area} />
          </label>
        )}
        <div>
          <label className={label}>
            傳給本人的訊息
            <textarea rows={7} value={message} onChange={(e) => setEdited(e.target.value)} className={area} />
          </label>
          <button type="button" onClick={copy} className={`${quiet} mt-2`}>
            複製訊息
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className={label}>
            怎麼通知的
            <select value={how} onChange={(e) => {
                setError(null);
                setHow(e.target.value as typeof how);
              }} className={field}>
              <option value="">選一個</option>
              {FIRE_HOW.map((h) => (
                <option key={h}>{h}</option>
              ))}
            </select>
          </label>
          <label className={label}>
            通知日期
            <input type="date" value={on} min={last} max={today} onChange={(e) => setOn(e.target.value)} className={field} />
          </label>
        </div>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
          <input type="checkbox" checked={told} onChange={(e) => {
              setError(null);
              setTold(e.target.checked);
            }} className="size-6 shrink-0 accent-primary" />
          已經通知本人
        </label>
        {days.length > 0 && (
          <p className="text-sm tabular-nums text-muted-foreground">
            不給薪的日子：{days.map(short).join("、")}，共 {days.length} 天
          </p>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    </Modal>
  );
}
