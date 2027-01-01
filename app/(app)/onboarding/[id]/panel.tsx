"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Modal } from "@/components/payroll/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { getCompanyShort } from "@/lib/companies";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { accountMessage, type InsuranceKey } from "@/lib/onboarding/rules";
import { GRADES, gradeName } from "@/lib/payroll/grades";
import { INSURED_COMPANIES } from "@/lib/payroll/insured";
import { area, digits, field, label, main, quiet, useRun } from "../../leaving/controls";
import {
  approveOnboardingAction,
  arriveOnboardingAction,
  dropFilesAgainAction,
  giveAccountAction,
  insuranceDoneAction,
  noShowAction,
  proposeOnboardingAction,
  renewLinkAction,
  returnOnboardingAction,
  sendBackOnboardingAction,
} from "../actions";

const box = "rounded-lg border border-border bg-card p-5";

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what}複製好了`);
  } catch {
    toast.error("沒有複製成功，請自己選起來複製");
  }
}

/** 等本人填:把訊息傳給他 */
export function LinkBox({ id, url, message, until, problem }: { id: string; url: string; message: string; until: string; problem: string | null }) {
  const { run, pending, error } = useRun();
  const [asking, setAsking] = useState(false);
  return (
    <section className={box}>
      <h2 className="text-lg font-semibold text-primary">傳給新人</h2>
      {problem ? (
        <p className="mt-1 text-base text-destructive">{problem}</p>
      ) : (
        <>
          <p className="mt-1 text-sm tabular-nums text-muted-foreground">連結到 {until}，打開要輸手機末 4 碼</p>
          <textarea readOnly value={message} rows={8} aria-label="要傳的訊息" className={`${area} text-sm leading-6`} onFocus={(e) => e.target.select()} />
          <button type="button" onClick={() => copy(message, "訊息")} className={`${main} mt-3 w-full`}>
            複製訊息
          </button>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => copy(url, "連結")} className={quiet}>
              只複製連結
            </button>
            <a href={url} target="_blank" rel="noopener" className={quiet}>
              在這裡填
            </a>
          </div>
        </>
      )}
      <button type="button" onClick={() => setAsking(true)} disabled={pending} className={problem ? `${main} mt-3 w-full` : "mt-2 min-h-11 text-sm text-muted-foreground hover:text-accent"}>
        換一個連結
      </button>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <ConfirmDialog
        open={asking}
        title="換一個報到連結？"
        description="原本的連結馬上不能用，新的要再傳給他一次。已經填的會留著。"
        confirmText="換連結"
        pending={pending}
        onConfirm={() => run(() => renewLinkAction(id), "換好了，記得再傳一次", () => setAsking(false))}
        onCancel={() => setAsking(false)}
      />
    </section>
  );
}

type Proposal = { amount: number | null; role: string; grade: number | null; insuredCompany: string | null; username: string };
const ROLES = ["field_assistant", "site_supervisor", "office_staff", "reviewer"] as const;

/** 審核:核薪、職等、權限,送核定;資料不對就退回 */
export function ProposeBox({ id, daily, initial, company }: { id: string; daily: boolean; initial: Proposal; company: string }) {
  const [amount, setAmount] = useState(initial.amount ? String(initial.amount) : "");
  const [role, setRole] = useState(initial.role);
  const [grade, setGrade] = useState(initial.grade ? String(initial.grade) : "");
  const [insured, setInsured] = useState(initial.insuredCompany ?? ((INSURED_COMPANIES as readonly string[]).includes(company) ? company : ""));
  const [username, setUsername] = useState(initial.username);
  const { run, pending, error } = useRun();
  const send = () =>
    run(
      () =>
        proposeOnboardingAction({
          id,
          employmentType: daily ? "daily" : "monthly",
          amount: Number(amount),
          role: role as (typeof ROLES)[number],
          grade: daily && grade ? Number(grade) : null,
          insuredCompany: insured,
          username,
        }),
      "已送核定",
    );
  return (
    <section className={box}>
      <h2 className="text-lg font-semibold text-primary">審核、核薪</h2>
      <div className="mt-4 space-y-4">
        <label className={label}>
          {daily ? "日薪" : "月薪"}（元）
          <input value={amount} inputMode="numeric" autoComplete="off" onChange={(e) => setAmount(digits(e.target.value))} className={field} />
        </label>
        {daily && (
          <label className={label}>
            職等
            <select value={grade} onChange={(e) => setGrade(e.target.value)} className={field}>
              <option value="">請選</option>
              {GRADES.map((g) => (
                <option key={g.no} value={g.no}>
                  {gradeName(g.no)}（{g.alias}）
                </option>
              ))}
            </select>
          </label>
        )}
        <label className={label}>
          系統權限
          <select value={role} onChange={(e) => setRole(e.target.value)} className={field}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          登入帳號
          <input value={username} maxLength={30} autoComplete="off" onChange={(e) => setUsername(e.target.value.toLowerCase())} className={field} />
        </label>
        <label className={label}>
          勞健保保在
          <select value={insured} onChange={(e) => setInsured(e.target.value)} className={field}>
            <option value="">請選</option>
            {INSURED_COMPANIES.map((c) => (
              <option key={c} value={c}>
                {getCompanyShort(c)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
      <button type="button" onClick={send} disabled={pending} className={`${main} mt-5 w-full`}>
        {pending ? "送出中…" : "送核定"}
      </button>
      <ReasonButton text="資料不對，退回請本人改" title="退回請本人改" hint="本人打開連結會看到" done="已退回，記得跟他說" action={(r) => returnOnboardingAction(id, r)} />
    </section>
  );
}

/** 要寫原因的那種按鈕 */
function ReasonButton({
  text,
  title,
  hint,
  done,
  action,
}: {
  text: string;
  title: string;
  hint: string;
  done: string;
  action: (reason: string) => Promise<{ ok: true } | { ok: false; error: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const { run, pending, error } = useRun();
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`${quiet} mt-2 w-full`}>
        {text}
      </button>
      {open && (
        <Modal
          title={title}
          onClose={() => !pending && setOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setOpen(false)} disabled={pending} className={quiet}>
                取消
              </button>
              <button type="button" disabled={pending || !reason.trim()} onClick={() => run(() => action(reason), done, () => setOpen(false))} className={main}>
                {pending ? "退回中…" : "退回"}
              </button>
            </>
          }
        >
          <label className={label}>
            原因（{hint}）
            <textarea value={reason} maxLength={200} rows={3} onChange={(e) => setReason(e.target.value)} className={area} />
          </label>
          {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
        </Modal>
      )}
    </>
  );
}

export function ApproveBox({ id, name }: { id: string; name: string }) {
  const { run, pending, error } = useRun();
  const [asking, setAsking] = useState(false);
  return (
    <section>
      <button type="button" onClick={() => setAsking(true)} disabled={pending} className={`${main} w-full`}>
        核定
      </button>
      <ReasonButton text="退回審核" title="退回審核" hint="審核的人會看到" done="已退回審核" action={(r) => sendBackOnboardingAction(id, r)} />
      <ConfirmDialog
        open={asking}
        title={`核定${name}？`}
        description="核定後會開好帳號，到職那天確認人來了才開始算薪水、才能打卡。"
        confirmText="核定"
        pending={pending}
        onConfirm={() => run(() => approveOnboardingAction(id), "已核定", () => setAsking(false))}
        onCancel={() => setAsking(false)}
      >
        {error && <p className="text-sm text-destructive">{error}</p>}
      </ConfirmDialog>
    </section>
  );
}

/** 等到職:傳帳號、人來了確認 */
export function ArriveBox({ id, name, site, planOn, today, canArrive }: { id: string; name: string; site: string; planOn: string; today: string; canArrive: boolean }) {
  const [on, setOn] = useState(planOn);
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const arrive = useRun();
  const give = useRun();
  const early = planOn > today;
  return (
    <section className={box}>
      <h2 className="text-lg font-semibold text-primary">等到職</h2>
      <button
        type="button"
        disabled={give.pending}
        onClick={() => give.run(() => giveAccountAction(id), "密碼產生了", (r) => setText(accountMessage({ name, username: r.username, password: r.password, planOn, site })))}
        className={`${quiet} mt-4 w-full`}
      >
        {give.pending ? "產生中…" : "傳帳號給新人"}
      </button>
      {give.error && <p className="mt-2 text-sm text-destructive">{give.error}</p>}
      {canArrive && (
        <div className="mt-5 border-t border-divider pt-5">
          <label className={label}>
            到職日
            <input type="date" value={on} min={planOn} max={today > planOn ? today : planOn} disabled={early} onChange={(e) => setOn(e.target.value)} className={`${field} disabled:opacity-60`} />
          </label>
          <button type="button" onClick={() => setAsking(true)} disabled={early || arrive.pending} className={`${main} mt-3 w-full`}>
            {early ? "到職日還沒到" : "人來了，確認到職"}
          </button>
        </div>
      )}
      <ConfirmDialog
        open={asking}
        title={`${name} ${on.replaceAll("-", "/")} 到職？`}
        description="會加進員工名冊，從這天開始算薪水。當天要辦勞保加保。"
        confirmText="確認到職"
        pending={arrive.pending}
        onConfirm={() => arrive.run(() => arriveOnboardingAction(id, on), "已到職，今天要辦勞保加保", () => setAsking(false))}
        onCancel={() => setAsking(false)}
      >
        {arrive.error && <p className="text-sm text-destructive">{arrive.error}</p>}
      </ConfirmDialog>
      {text && (
        <Modal
          title="傳給新人"
          subtitle="密碼只顯示這一次，關掉要重新產生"
          onClose={() => setText(null)}
          footer={
            <button type="button" onClick={() => copy(text, "訊息")} className={`${main} w-full`}>
              複製訊息
            </button>
          }
        >
          <textarea readOnly value={text} rows={8} aria-label="要傳的訊息" className={`${area} leading-7`} onFocus={(e) => e.target.select()} />
        </Modal>
      )}
    </section>
  );
}

type InsuranceRow = { key: InsuranceKey; label: string; due: string; doneOn: string | null; late: boolean };

export function InsuranceBox({ id, rows, today, canMark }: { id: string; rows: InsuranceRow[]; today: string; canMark: boolean }) {
  const { run, pending, error } = useRun();
  return (
    <section className={box}>
      <h2 className="text-lg font-semibold text-primary">到職要辦的</h2>
      <ul className="mt-2 divide-y divide-divider">
        {rows.map((r) => (
          <li key={r.key}>
            <label className="flex min-h-14 items-center gap-3 py-2">
              <input
                type="checkbox"
                checked={r.doneOn !== null}
                disabled={!canMark || pending}
                onChange={(e) => {
                  const on = e.target.checked;
                  run(() => insuranceDoneAction(id, r.key, on), on ? "記好了" : "取消了");
                }}
                className="size-6 shrink-0 accent-primary"
              />
              <span className="min-w-0 flex-1 text-base">{r.label}</span>
              <span className={`text-sm tabular-nums ${r.late ? "font-semibold text-destructive" : "text-muted-foreground"}`}>
                {r.doneOn ? `${r.doneOn.slice(5).replace("-", "/")} 辦好` : r.late ? "過期了" : r.due === today ? "今天要辦" : `${r.due.slice(5).replace("-", "/")} 前`}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </section>
  );
}

/** 沒來報到、取消錄取(或上次檔案沒刪乾淨再刪一次) */
export function CancelLine({ id, name, again }: { id: string; name: string; again: boolean }) {
  const { run, pending, error } = useRun();
  const [asking, setAsking] = useState(false);
  if (again) {
    return (
      <div>
        <button type="button" onClick={() => run(() => dropFilesAgainAction(id), "刪掉了")} disabled={pending} className={`${quiet} w-full`}>
          刪掉還留著的檔案
        </button>
        {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      </div>
    );
  }
  return (
    <div className="text-center">
      <button type="button" onClick={() => setAsking(true)} className="min-h-11 px-3 text-sm text-muted-foreground hover:text-destructive">
        沒來報到、取消錄取
      </button>
      <ConfirmDialog
        open={asking}
        danger
        title={`${name}沒來報到？`}
        description="他填的資料、證件照片、簽名和帳號都會刪掉，救不回來。名單上只留名字。"
        confirmText="刪掉資料"
        pending={pending}
        onConfirm={() => run(() => noShowAction(id), "已取消，資料刪掉了", () => setAsking(false))}
        onCancel={() => setAsking(false)}
      >
        {error && <p className="text-sm text-destructive">{error}</p>}
      </ConfirmDialog>
    </div>
  );
}
