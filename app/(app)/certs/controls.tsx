"use client";

import { useRef, useState } from "react";
import { Modal } from "@/components/payroll/modal";
import { SignPad, type SignPadHandle } from "@/components/sign-pad";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  CERT_KIND_LABEL,
  CERT_NAMES,
  CERT_NAME_MAX,
  CERT_NO_MAX,
  TRAINING_TYPES,
  type Cert,
  type CertKind,
  type TrainingType,
} from "@/lib/certs/rules";
import { compressPhoto } from "@/lib/compress-photo";
import { useBodyScrollLock } from "@/lib/use-modal-behavior";
import { digits, field, label, main, quiet, useRun } from "../leaving/controls";
import {
  confirmCertAction,
  enterCertAction,
  paperSignHandbookAction,
  registerTrainingAction,
  rejectCertAction,
  removeCertAction,
  signAgreementAction,
  signHandbookAction,
  uploadCertAction,
} from "./actions";

type Person = { id: string; name: string };
const MAX_BYTES = 3.5 * 1024 * 1024;
const KINDS = Object.keys(CERT_KIND_LABEL) as CertKind[];
const GOT_LABEL: Record<CertKind, string> = { cert: "發證日", course: "結訓日", health: "檢查日" };

function PersonSelect({ people, value, onChange }: { people: readonly Person[]; value: string; onChange: (id: string) => void }) {
  return (
    <label className={label}>
      員工
      <select value={value} onChange={(e) => onChange(e.target.value)} className={field}>
        <option value="">選一個人</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function FilePick({ text, file, onPick }: { text: string; file: File | null; onPick: (f: File | null) => void }) {
  return (
    <div className={label}>
      {text}
      <label className="mt-1.5 flex min-h-12 cursor-pointer items-center rounded-md border border-border bg-white px-3 text-base font-normal focus-within:border-accent hover:border-copper">
        <span className={`min-w-0 break-all ${file ? "text-foreground" : "text-muted-foreground"}`}>{file ? file.name : "拍照或選檔案"}</span>
        <input
          type="file"
          aria-label={text}
          accept="image/*,application/pdf"
          className="sr-only"
          onChange={(e) => onPick(e.target.files?.[0] ?? null)}
        />
      </label>
    </div>
  );
}

/**
 * 上傳證照。沒給 cert = 新的一張;people 有給 = 會計幫員工登記或修改(直接歸檔)。
 */
export function CertButton({
  text,
  cert,
  people,
  today,
  primary,
}: {
  text: string;
  cert?: Cert;
  people?: readonly Person[];
  today: string;
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={primary ? main : quiet}>
        {text}
      </button>
      {open && <CertDialog title={cert ? `${text}：${cert.name}` : text} cert={cert} people={people} today={today} onClose={() => setOpen(false)} />}
    </>
  );
}

function CertDialog({
  title,
  cert,
  people,
  today,
  onClose,
}: {
  title: string;
  cert?: Cert;
  people?: readonly Person[];
  today: string;
  onClose: () => void;
}) {
  const office = people !== undefined;
  const [employeeId, setEmployeeId] = useState("");
  const [kind, setKind] = useState<CertKind>(cert?.kind ?? "cert");
  const [name, setName] = useState(cert?.kind === "health" ? "" : (cert?.name ?? ""));
  const [no, setNo] = useState(cert?.cert_no ?? "");
  const [gotOn, setGotOn] = useState(cert?.got_on ?? "");
  const [expOn, setExpOn] = useState(cert?.exp_on ?? "");
  const [front, setFront] = useState<File | null>(null);
  const [back, setBack] = useState<File | null>(null);
  const { run, pending, error, setError } = useRun();
  useBodyScrollLock(true);
  // 公司送訓登記好的種類和名稱,本人不能改
  const fixed = Boolean(cert?.trained) && !office;
  const keepFile = office && (cert?.files ?? 0) > 0;

  function submit() {
    if (office && !cert && !employeeId) return setError("要選員工");
    if (kind !== "health" && !name.trim()) return setError("要寫名稱");
    if (!gotOn) return setError(`要填${GOT_LABEL[kind]}`);
    if (expOn && expOn < gotOn) return setError("有效期限比發證日早");
    if (!front && !(keepFile && !back)) return setError(keepFile ? "換檔案要從正面開始選" : "要附照片或掃描檔");
    run(
      async () => {
        const form = new FormData();
        if (cert) form.set("id", cert.id);
        if (employeeId) form.set("employeeId", employeeId);
        form.set("kind", kind);
        form.set("name", name.trim());
        form.set("no", no.trim());
        form.set("gotOn", gotOn);
        form.set("expOn", expOn);
        const files = await Promise.all([front, back].map((f) => f && compressPhoto(f)));
        if (files.reduce((t, f) => t + (f?.size ?? 0), 0) > MAX_BYTES) {
          return { ok: false as const, error: "檔案太大，正反面加起來要在 3 MB 以內" };
        }
        if (files[0]) form.set("front", files[0]);
        if (files[1]) form.set("back", files[1]);
        return office ? enterCertAction(form) : uploadCertAction(form);
      },
      office ? "已歸檔" : "已上傳，等會計確認",
      onClose,
    );
  }

  return (
    <Modal
      wide
      title={title}
      onClose={pending ? () => {} : onClose}
      footer={
        <div className="w-full">
          {error && <p className="mb-2 text-sm text-destructive">{error}</p>}
          <button type="button" onClick={submit} disabled={pending} className={`${main} w-full`}>
            {pending ? "處理中…" : office ? "儲存" : "送出"}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {office && !cert && <PersonSelect people={people} value={employeeId} onChange={setEmployeeId} />}
        {!fixed && (
          <>
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="種類">
              {KINDS.map((k) => (
                <label
                  key={k}
                  className={`flex min-h-12 cursor-pointer items-center justify-center rounded-md border px-2 text-center text-sm ${
                    kind === k ? "border-accent bg-copper-soft font-semibold text-primary" : "border-border bg-white text-foreground hover:border-copper"
                  }`}
                >
                  <input type="radio" name="cert-kind" checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
                  {CERT_KIND_LABEL[k]}
                </label>
              ))}
            </div>
            {kind !== "health" && (
              <label className={label}>
                名稱
                <input list="cert-names" value={name} maxLength={CERT_NAME_MAX} onChange={(e) => setName(e.target.value)} className={field} />
                <datalist id="cert-names">
                  {CERT_NAMES.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
              </label>
            )}
          </>
        )}
        {kind !== "health" && (
          <label className={label}>
            號碼（沒有就空白）
            <input value={no} maxLength={CERT_NO_MAX} onChange={(e) => setNo(e.target.value)} className={field} />
          </label>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className={label}>
            {GOT_LABEL[kind]}
            <input type="date" max={today} value={gotOn} onChange={(e) => setGotOn(e.target.value)} className={field} />
          </label>
          <label className={label}>
            有效期限（沒有就空白）
            <input type="date" min={gotOn || undefined} value={expOn} onChange={(e) => setExpOn(e.target.value)} className={field} />
          </label>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FilePick text={keepFile ? "正面（不換就空白）" : "正面"} file={front} onPick={setFront} />
          <FilePick text="反面（沒有就空白）" file={back} onPick={setBack} />
        </div>
        {!office && (
          <p className="text-sm text-muted-foreground">{kind === "health" ? "只有會計和核定人看得到" : "只有會計、協理、核定人看得到"}</p>
        )}
      </div>
    </Modal>
  );
}

/** 會計:確認歸檔 / 退回 */
export function ReviewButtons({ id, name }: { id: string; name: string }) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const { run, pending, error } = useRun();
  return (
    <div>
      <div className="flex gap-2">
        <button type="button" disabled={pending} onClick={() => setRejecting(true)} className={quiet}>
          退回
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => run(() => confirmCertAction({ id }), "已歸檔")}
          className="h-11 rounded-md bg-primary px-5 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          確認歸檔
        </button>
      </div>
      {error && !rejecting && <p className="mt-2 text-sm text-destructive">{error}</p>}
      <ConfirmDialog
        open={rejecting}
        title={`退回：${name}`}
        confirmText="退回"
        pending={pending}
        confirmDisabled={reason.trim().length < 2}
        onConfirm={() => run(() => rejectCertAction({ id, reason }), "已退回", () => setRejecting(false))}
        onCancel={() => setRejecting(false)}
      >
        <label className={label}>
          原因（本人看得到）
          <input value={reason} maxLength={100} placeholder="例：照片看不清楚" onChange={(e) => setReason(e.target.value)} className={field} />
        </label>
        {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      </ConfirmDialog>
    </div>
  );
}

export function RemoveButton({ cert }: { cert: Cert }) {
  const [open, setOpen] = useState(false);
  const { run, pending, error } = useRun();
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={quiet}>
        刪除
      </button>
      <ConfirmDialog
        open={open}
        danger
        title={`刪除「${cert.name}」？`}
        description={
          cert.agreed_on
            ? "檔案和簽過的約定書會一起刪掉，之後離職不會再算要繳回的費用。刪掉就找不回來。"
            : "檔案會一起刪掉，刪掉就找不回來。"
        }
        confirmText="刪除"
        pending={pending}
        onConfirm={() => run(() => removeCertAction({ id: cert.id }), "已刪除", () => setOpen(false))}
        onCancel={() => setOpen(false)}
      >
        {error && <p className="text-sm text-destructive">{error}</p>}
      </ConfirmDialog>
    </>
  );
}

/** 會計登記送訓 */
export function TrainingButton({ people, today, dueOn }: { people: readonly Person[]; today: string; dueOn: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={quiet}>
        登記送訓
      </button>
      {open && <TrainingDialog people={people} today={today} dueOn={dueOn} onClose={() => setOpen(false)} />}
    </>
  );
}

function TrainingDialog({
  people,
  today,
  dueOn: initialDue,
  onClose,
}: {
  people: readonly Person[];
  today: string;
  dueOn: string;
  onClose: () => void;
}) {
  const [employeeId, setEmployeeId] = useState("");
  const [kind, setKind] = useState<"cert" | "course">("cert");
  const [name, setName] = useState("");
  const [type, setType] = useState<TrainingType | "">("");
  const [cost, setCost] = useState("");
  const [dueOn, setDueOn] = useState(initialDue);
  const { run, pending, error, setError } = useRun();
  useBodyScrollLock(true);

  function submit() {
    if (!employeeId) return setError("要選員工");
    if (!name.trim()) return setError("要寫課程或檢定名稱");
    if (!type) return setError("要選課程種類");
    run(
      () => registerTrainingAction({ employeeId, kind, name, type, cost: Number(cost || 0), dueOn }),
      type === "pro" && Number(cost) > 0 ? "已登記，等本人簽約定書" : "已登記，等本人上傳",
      onClose,
    );
  }

  return (
    <Modal
      wide
      title="登記送訓"
      onClose={pending ? () => {} : onClose}
      footer={
        <div className="w-full">
          {error && <p className="mb-2 text-sm text-destructive">{error}</p>}
          <button type="button" onClick={submit} disabled={pending} className={`${main} w-full`}>
            {pending ? "處理中…" : "登記"}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <PersonSelect people={people} value={employeeId} onChange={setEmployeeId} />
        <label className={label}>
          課程或檢定名稱
          <input list="training-names" value={name} maxLength={CERT_NAME_MAX} onChange={(e) => setName(e.target.value)} className={field} />
          <datalist id="training-names">
            {CERT_NAMES.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </label>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className={label}>
            會拿到什麼
            <select value={kind} onChange={(e) => setKind(e.target.value as "cert" | "course")} className={field}>
              <option value="cert">{CERT_KIND_LABEL.cert}</option>
              <option value="course">{CERT_KIND_LABEL.course}</option>
            </select>
          </label>
          <label className={label}>
            最晚哪天要上傳
            <input type="date" min={today} value={dueOn} onChange={(e) => setDueOn(e.target.value)} className={field} />
          </label>
        </div>
        <fieldset>
          <legend className="text-sm font-medium text-foreground">課程種類</legend>
          <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {TRAINING_TYPES.map((t) => (
              <label
                key={t.key}
                className={`flex min-h-12 cursor-pointer items-center rounded-md border px-3 text-sm ${
                  type === t.key ? "border-accent bg-copper-soft font-semibold text-primary" : "border-border bg-white text-foreground hover:border-copper"
                }`}
              >
                <input type="radio" name="training-type" checked={type === t.key} onChange={() => setType(t.key)} className="sr-only" />
                {t.label}
              </label>
            ))}
          </div>
        </fieldset>
        <label className={label}>
          公司付的費用（沒有就空白）
          <input inputMode="numeric" value={cost} onChange={(e) => setCost(digits(e.target.value))} className={field} />
        </label>
        {type && Number(cost) > 0 && (
          <p className="text-sm text-muted-foreground">
            {type === "pro"
              ? "本人要先簽訓練服務約定書，服務沒滿就離職，照還沒做滿的比例繳回。"
              : "法定和一般在職訓練，依規定不能約定服務期間，也不能要求繳回費用。"}
          </p>
        )}
      </div>
    </Modal>
  );
}

/** 看完勾同意 + 簽名,約定書與守則共用 */
export function AgreeAndSign({ accountId, what, id, text }: { accountId: string; what: "agreement" | "handbook"; id: string; text: string }) {
  const sig = useRef<SignPadHandle>(null);
  const [agree, setAgree] = useState(false);
  const { run, pending, error, setError } = useRun();

  function submit() {
    if (!agree) return setError("看完要先勾同意");
    const signature = sig.current?.read();
    if (!signature) return setError("還沒簽名");
    run(
      () =>
        what === "agreement"
          ? signAgreementAction({ id, signature, agree: true })
          : signHandbookAction({ handbookId: id, signature, agree: true }),
      "已簽名",
    );
  }

  return (
    <div className="space-y-4 print:hidden">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base font-medium">
        <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="size-6 shrink-0 accent-primary" />
        {text}
      </label>
      <SignPad ref={sig} accountId={accountId} disabled={pending} />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <button type="button" onClick={submit} disabled={pending} className={`${main} w-full`}>
        {pending ? "送出中…" : "簽名送出"}
      </button>
    </div>
  );
}

/** 沒有帳號的人簽紙本 */
export function PaperSignButton({ handbookId, employeeId, name }: { handbookId: string; employeeId: string; name: string }) {
  const { run, pending, error } = useRun();
  const [asking, setAsking] = useState(false);
  return (
    <span className="inline-flex flex-wrap items-center gap-3 print:hidden">
      <button
        type="button"
        disabled={pending}
        onClick={() => setAsking(true)}
        className={quiet}
      >
        紙本簽好了
      </button>
      <ConfirmDialog
        open={asking}
        title={`${name} 的紙本簽好了？`}
        description="登記之後就算簽過這一版守則，不能取消。"
        confirmText="登記"
        onConfirm={() => {
          setAsking(false);
          run(() => paperSignHandbookAction({ handbookId, employeeId }), "已登記");
        }}
        onCancel={() => setAsking(false)}
      />
      {error && <span className="text-sm text-destructive">{error}</span>}
    </span>
  );
}
