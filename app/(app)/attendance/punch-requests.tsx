"use client";

import { useState } from "react";
import { CasePicker, type CasePickerExtraOption, type CasePickerOption } from "@/components/case-picker";
import { Modal } from "@/components/payroll/modal";
import { taipeiClock } from "@/lib/attendance/punch";
import type { PunchRequest } from "@/lib/day-check/data";
import { PUNCH_MISSING_LABEL, PUNCH_REQUEST_DAYS, type PunchMissing } from "@/lib/day-check/rules";
import { dayLabel } from "@/lib/leaves/rules";
import { addDays } from "@/lib/payroll/schedule";
import { field, label, main, quiet, useRun } from "../leaving/controls";
import { cancelPunchRequestAction, requestPunchAction } from "./punch-request-actions";

const REASONS = ["忘記打卡", "手機沒電", "沒有訊號", "收工後又回來"];
const PLACE_PREFIX = "place:";
const STATUS: Record<PunchRequest["status"], { text: string; cls: string }> = {
  pending: { text: "等主管確認", cls: "text-warning" },
  approved: { text: "已補上", cls: "text-success" },
  rejected: { text: "被退回", cls: "text-destructive" },
  cancelled: { text: "已取消", cls: "text-muted-foreground" },
};
const choice = (on: boolean) =>
  `inline-flex min-h-12 items-center justify-center rounded-md border px-4 text-base ${
    on ? "border-accent bg-copper-soft font-semibold text-accent" : "border-border bg-white text-foreground hover:border-copper"
  }`;

export type AskFor = { missing?: PunchMissing; date: string };

/** 漏打卡:自己送申請,下面列出最近送過的 */
export function PunchRequests({
  requests,
  cases,
  places,
  today,
  ask,
  onAsk,
}: {
  requests: PunchRequest[];
  cases: CasePickerOption[];
  places: { id: string; name: string }[];
  today: string;
  /** 表單開著沒;由外面控制,「昨天沒有打下班」那一行也可以直接打開 */
  ask: AskFor | null;
  onAsk: (a: AskFor | null) => void;
}) {
  const { run, pending, error } = useRun();
  return (
    <section className="rounded-md border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <h2 className="text-base font-semibold text-primary">漏打卡</h2>
        <button type="button" className={quiet} onClick={() => onAsk({ date: today })}>
          申請補打卡
        </button>
      </div>
      {error && <p className="border-t border-divider px-4 py-3 text-sm text-destructive">{error}</p>}
      {requests.length > 0 && (
        <ul className="divide-y divide-divider border-t border-divider">
          {requests.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-foreground">
                  {dayLabel(r.work_date)}
                  {r.in_at && ` 上班 ${taipeiClock(r.in_at)}`}
                  {r.out_at && ` 下班 ${taipeiClock(r.out_at)}`}
                </p>
                <p className="break-words text-sm text-muted-foreground">
                  {r.place}
                  {r.status === "rejected" && r.decided_note ? `。${r.decided_note}` : ""}
                </p>
              </div>
              <span className={`text-sm ${STATUS[r.status].cls}`}>{STATUS[r.status].text}</span>
              {r.status === "pending" && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => run(() => cancelPunchRequestAction(r.id), "已取消")}
                  className="inline-flex min-h-11 items-center px-1 text-sm text-accent underline-offset-2 hover:underline disabled:opacity-50"
                >
                  取消
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {ask && <AskForm key={`${ask.date}|${ask.missing ?? ""}`} ask={ask} cases={cases} places={places} today={today} onClose={() => onAsk(null)} />}
    </section>
  );
}

function AskForm({
  ask,
  cases,
  places,
  today,
  onClose,
}: {
  ask: AskFor;
  cases: CasePickerOption[];
  places: { id: string; name: string }[];
  today: string;
  onClose: () => void;
}) {
  const { run, pending, error, setError } = useRun();
  const [missing, setMissing] = useState<PunchMissing | null>(ask.missing ?? null);
  const [date, setDate] = useState(ask.date);
  const [inAt, setIn] = useState("");
  const [outAt, setOut] = useState("");
  const [site, setSite] = useState("");
  const [reason, setReason] = useState("");
  const extra: CasePickerExtraOption[] = places.map((p) => ({ id: PLACE_PREFIX + p.id, label: p.name }));

  const lacks = !missing
    ? "選哪一張沒打"
    : missing !== "out" && !inAt
      ? "填幾點上班"
      : missing !== "in" && !outAt
        ? "填幾點下班"
        : missing !== "out" && !site
          ? "選在哪裡"
          : !reason
            ? "選原因"
            : null;

  function send() {
    if (lacks || !missing) {
      setError(`還沒${lacks}`);
      return;
    }
    run(
      () =>
        requestPunchAction({
          missing,
          date,
          in: missing === "out" ? "" : inAt,
          out: missing === "in" ? "" : outAt,
          caseId: missing === "out" || !site || site.startsWith(PLACE_PREFIX) ? null : site,
          placeId: missing !== "out" && site.startsWith(PLACE_PREFIX) ? site.slice(PLACE_PREFIX.length) : null,
          reason,
        }),
      "送出了，等主管確認",
      onClose,
    );
  }

  return (
    <Modal
      title="申請補打卡"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={quiet} onClick={onClose}>
            取消
          </button>
          <button type="button" className={main} disabled={pending} onClick={send}>
            {pending ? "送出中…" : "送出"}
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <div>
          <p className={label}>哪一張沒打</p>
          <div className="mt-1.5 grid grid-cols-3 gap-2">
            {(["in", "out", "both"] as PunchMissing[]).map((m) => (
              <button key={m} type="button" aria-pressed={missing === m} className={choice(missing === m)} onClick={() => setMissing(m)}>
                {m === "both" ? "兩張" : PUNCH_MISSING_LABEL[m]}
              </button>
            ))}
          </div>
        </div>
        <label className={label}>
          哪一天
          <input type="date" value={date} min={addDays(today, -PUNCH_REQUEST_DAYS)} max={today} onChange={(e) => setDate(e.target.value)} className={field} />
        </label>
        {missing && (
          <div className="grid grid-cols-2 gap-3">
            {missing !== "out" && (
              <label className={label}>
                幾點上班
                <input type="time" value={inAt} onChange={(e) => setIn(e.target.value)} className={field} />
              </label>
            )}
            {missing !== "in" && (
              <label className={label}>
                幾點下班
                <input type="time" value={outAt} onChange={(e) => setOut(e.target.value)} className={field} />
              </label>
            )}
          </div>
        )}
        {missing && missing !== "out" && (
          <div>
            <p className={`${label} mb-1.5`}>在哪裡</p>
            <CasePicker cases={cases} value={site} onChange={setSite} extraOptions={extra} placeholder="點這裡選工地" />
          </div>
        )}
        <div>
          <p className={label}>原因</p>
          <div className="mt-1.5 grid grid-cols-3 gap-2">
            {REASONS.map((r) => (
              <button key={r} type="button" aria-pressed={reason === r} className={choice(reason === r)} onClick={() => setReason(r)}>
                {r}
              </button>
            ))}
          </div>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
