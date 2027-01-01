"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronRight } from "lucide-react";
import { label, main, quiet } from "@/app/(app)/leaving/controls";
import { ContactFields, FileField, HealthFields, OshField, TextArea, TextField } from "@/components/hr-fields";
import { SignPad, type SignPadHandle } from "@/components/sign-pad";
import {
  CERTS_MAX,
  FILES,
  JOIN_STEPS,
  REQUIRED_FILES,
  STEP_KEYS,
  checkStep,
  cleanField,
  tidy,
  type DocKind,
  type Fields,
  type FileKey,
  type JoinCert,
} from "@/lib/onboarding/rules";
import { useBodyScrollLock } from "@/lib/use-modal-behavior";
import { dropJoinFileAction, saveJoinStepAction, submitJoinAction, uploadJoinFileAction } from "../actions";

type Doc = { kind: DocKind; id: string; title: string; text: React.ReactNode };

export function JoinForm({
  token,
  today,
  returned,
  values,
  certs: savedCerts,
  files: savedFiles,
  docs,
}: {
  token: string;
  today: string;
  returned: boolean;
  values: Fields;
  certs: JoinCert[];
  files: FileKey[];
  docs: Doc[];
}) {
  const router = useRouter();
  const [v, setV] = useState<Fields>(values);
  const [certs, setCerts] = useState<JoinCert[]>(Array.from({ length: CERTS_MAX }, (_, i) => savedCerts[i] ?? { name: "", exp: "" }));
  const [files, setFiles] = useState<Set<FileKey>>(new Set(savedFiles));
  const [busy, setBusy] = useState<Set<FileKey>>(new Set());
  const has = Object.fromEntries([...files].map((k) => [k, true]));
  // 上次填到哪就從哪開始;被退回的從頭看一遍
  const [step, setStep] = useState(() => {
    if (returned) return 0;
    const i = [0, 1, 2].find((n) => checkStep(n, values, savedCerts, Object.fromEntries(savedFiles.map((k) => [k, true])), today) !== null);
    return i ?? 3;
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (next: Partial<Fields>) => setV((old) => ({ ...old, ...next }));
  const top = useRef<HTMLDivElement>(null);

  function go(n: number) {
    setError(null);
    setStep(n);
    top.current?.scrollIntoView({ block: "start" });
  }

  async function next() {
    const clean = tidy(Object.fromEntries(STEP_KEYS[step].map((k) => [k, cleanField(k, v[k] ?? "")])) as Fields);
    const bad = checkStep(step, clean, certs, has, today);
    if (bad) return setError(bad);
    setV((old) => ({ ...old, ...clean }));
    setSaving(true);
    setError(null);
    const res = await saveJoinStepAction(token, step, clean, certs).catch(() => ({ ok: false as const, error: "網路不穩，請再按一次" }));
    setSaving(false);
    if (res.ok) go(step + 1);
    else setError(res.error);
  }

  const mark = (which: typeof setBusy, k: FileKey, on: boolean) =>
    which((old) => {
      const s = new Set(old);
      if (on) s.add(k);
      else s.delete(k);
      return s;
    });
  async function upload(k: FileKey, file: File) {
    setError(null);
    mark(setBusy, k, true);
    const form = new FormData();
    form.set("token", token);
    form.set("key", k);
    form.set("file", file);
    const res = await uploadJoinFileAction(form).catch(() => ({ ok: false as const, error: "傳不上去，請看一下網路再試一次" }));
    mark(setBusy, k, false);
    if (res.ok) mark(setFiles, k, true);
    else setError(`${FILES[k]}：${res.error}`);
  }
  async function clear(k: FileKey) {
    setError(null);
    mark(setBusy, k, true);
    const res = await dropJoinFileAction(token, k).catch(() => ({ ok: false as const, error: "沒有成功，請再試一次" }));
    mark(setBusy, k, false);
    if (res.ok) mark(setFiles, k, false);
    else setError(res.error);
  }
  const file = (k: FileKey, text: string = FILES[k], optional = false) => (
    <FileField
      key={k}
      text={text}
      optional={optional}
      state={busy.has(k) ? "busy" : files.has(k) ? "done" : "none"}
      onPick={(f) => upload(k, f)}
      onClear={optional ? () => clear(k) : undefined}
    />
  );

  return (
    <div ref={top} className="mt-6 scroll-mt-4">
      <ol className="mb-6 grid grid-cols-4 gap-2" aria-label="填寫進度">
        {JOIN_STEPS.map((t, i) => (
          <li key={t}>
            <button type="button" onClick={() => i < step && go(i)} disabled={i >= step} aria-current={i === step ? "step" : undefined} className="block min-h-11 w-full text-left">
              <span className={`block h-1.5 rounded-full ${i <= step ? "bg-copper" : "bg-divider"}`} />
              <span className={`mt-1.5 block text-sm leading-5 ${i === step ? "font-semibold text-primary" : "text-muted-foreground"}`}>{t}</span>
            </button>
          </li>
        ))}
      </ol>

      {step === 0 && (
        <div className="space-y-5">
          <TextField k="idno" text="身分證號碼" v={v} set={set} autoCapitalize="characters" />
          <TextField k="birth" text="生日" type="date" v={v} set={set} />
          <TextField k="phone" text="手機" type="tel" v={v} set={set} />
          <TextField k="tel" text="家裡電話" type="tel" optional v={v} set={set} />
          <TextField k="addr" text="地址" v={v} set={set} />
          <TextField k="edu" text="學歷" placeholder="例：高工電機科畢業" v={v} set={set} />
          <TextArea k="work" text="工作經驗" optional v={v} set={set} />
        </div>
      )}
      {step === 1 && (
        <div className="space-y-8">
          <HealthFields v={v} set={set} injury consent />
          <ContactFields v={v} set={set} />
        </div>
      )}
      {step === 2 && (
        <div className="space-y-8">
          <section>
            <h2 className="mb-1 text-lg font-semibold">證件</h2>
            <div className="rounded-md border border-border bg-card px-4">{REQUIRED_FILES.map((k) => file(k))}</div>
          </section>
          <section className="space-y-4">
            <h2 className="text-lg font-semibold">薪水帳戶</h2>
            <TextField k="bank" text="銀行和分行" placeholder="例：台灣銀行 彰化分行" v={v} set={set} />
            <TextField k="account" text="帳號" inputMode="numeric" v={v} set={set} />
          </section>
          <section className="space-y-4">
            <OshField v={v} set={set}>
              <div className="rounded-md border border-border bg-card px-4">{file("osh", "職安卡照片")}</div>
            </OshField>
          </section>
          <section>
            <h2 className="mb-1 text-lg font-semibold">其他（有的再附）</h2>
            <div className="rounded-md border border-border bg-card px-4">{file("health", FILES.health, true)}</div>
            <div className="mt-4 space-y-4">
              {certs.map((c, i) => {
                const k = `cert${i + 1}` as FileKey;
                // 前一張有了才出現下一張,不要一次列三張空的
                if (i > 0 && !certs[i - 1].name && !files.has(`cert${i}` as FileKey) && !c.name && !files.has(k)) return null;
                const put = (next: Partial<JoinCert>) => setCerts((old) => old.map((x, j) => (j === i ? { ...x, ...next } : x)));
                return (
                  <div key={k} className="rounded-md border border-border bg-card px-4 py-3">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <label className={label}>
                        證照 {i + 1} 名稱
                        <input value={c.name} maxLength={60} placeholder="例：室內配線乙級技術士" onChange={(e) => put({ name: e.target.value })} className={input} />
                      </label>
                      <label className={label}>
                        有效期限<span className="font-normal text-muted-foreground">（沒有就空白）</span>
                        <input type="date" value={c.exp} onChange={(e) => put({ exp: e.target.value })} className={input} />
                      </label>
                    </div>
                    {file(k, "照片", true)}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}
      {step === 3 && <ReadAndSign token={token} docs={docs} onSent={() => router.refresh()} />}

      {step < 3 && (
        <div className="mt-8">
          {error && <p className="mb-3 text-base text-destructive">{error}</p>}
          <div className="flex gap-3">
            {step > 0 && (
              <button type="button" onClick={() => go(step - 1)} disabled={saving} className={`${quiet} h-12`}>
                上一步
              </button>
            )}
            <button type="button" onClick={next} disabled={saving || busy.size > 0} className={`${main} flex-1`}>
              {saving ? "儲存中…" : busy.size > 0 ? "等檔案傳完…" : "下一步"}
            </button>
          </div>
        </div>
      )}
      {step === 3 && (
        <button type="button" onClick={() => go(2)} className={`${quiet} mt-3 w-full`}>
          上一步
        </button>
      )}
    </div>
  );
}
const input =
  "mt-1.5 block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";

/** 四份文件:每份打開看到最後,才能打勾;全部勾了才能簽名送出 */
function ReadAndSign({ token, docs, onSent }: { token: string; docs: Doc[]; onSent: () => void }) {
  const [read, setRead] = useState<Partial<Record<DocKind, string>>>({});
  /** 打勾的時間;沒勾 = 空的 */
  const [agreed, setAgreed] = useState<Partial<Record<DocKind, string>>>({});
  const [open, setOpen] = useState<Doc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const sig = useRef<SignPadHandle>(null);
  const all = docs.every((d) => agreed[d.kind]);

  async function send() {
    const signature = sig.current?.read();
    if (!signature) return setError("還沒簽名");
    setSending(true);
    setError(null);
    const res = await submitJoinAction(token, {
      docs: docs.map((d) => ({ kind: d.kind, id: d.id, readAt: read[d.kind]!, checkedAt: agreed[d.kind]! })),
      signature,
    }).catch(() => ({ ok: false as const, error: "網路不穩，請再按一次" }));
    setSending(false);
    if (res.ok) onSent();
    else setError(res.error);
  }

  return (
    <div>
      <p className="mb-3 text-base text-foreground">每一份打開看到最後，再打勾。</p>
      <ul className="divide-y divide-divider rounded-md border border-border bg-card">
        {docs.map((d) => (
          <li key={d.kind} className="flex items-center gap-3 px-4 py-2">
            <label className="flex min-h-12 min-w-0 flex-1 items-center gap-3 text-base">
              <input
                type="checkbox"
                checked={Boolean(agreed[d.kind])}
                disabled={!read[d.kind]}
                onChange={(e) => {
                  const at = e.target.checked ? new Date().toISOString() : undefined;
                  setAgreed((old) => ({ ...old, [d.kind]: at }));
                }}
                className="size-6 shrink-0 accent-primary disabled:opacity-40"
              />
              <span>
                {d.title}
                <span className="block text-sm text-muted-foreground">{read[d.kind] ? "我已經看完，同意" : "還沒看"}</span>
              </span>
            </label>
            <button type="button" onClick={() => setOpen(d)} className={`${quiet} shrink-0 gap-1`}>
              {read[d.kind] ? "再看一次" : "打開看"}
              <ChevronRight className="size-4" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {all && (
        <div className="mt-6">
          <SignPad ref={sig} accountId={`join-${token.slice(0, 12)}`} disabled={sending} />
        </div>
      )}
      {error && <p className="mt-3 text-base text-destructive">{error}</p>}
      <button type="button" onClick={send} disabled={!all || sending} className={`${main} mt-5 w-full`}>
        {sending ? "送出中…" : all ? "簽名送出" : "四份都打勾才能簽名"}
      </button>
      {open && (
        <Reader
          doc={open}
          onClose={() => setOpen(null)}
          onDone={() => {
            setRead((old) => ({ ...old, [open.kind]: old[open.kind] ?? new Date().toISOString() }));
            setOpen(null);
          }}
        />
      )}
    </div>
  );
}

/** 整個畫面看一份文件;捲到最後按鈕才能按 */
function Reader({ doc, onClose, onDone }: { doc: Doc; onClose: () => void; onDone: () => void }) {
  useBodyScrollLock(true);
  const box = useRef<HTMLDivElement>(null);
  const [end, setEnd] = useState(false);
  const look = useCallback(() => {
    const e = box.current;
    if (e && e.scrollTop + e.clientHeight >= e.scrollHeight - 24) setEnd(true);
  }, []);
  useEffect(() => {
    // 一頁就看得完的,打開就算看到最後
    const id = requestAnimationFrame(look);
    return () => cancelAnimationFrame(id);
  }, [look]);
  return (
    <div role="dialog" aria-modal="true" aria-label={doc.title} className="fixed inset-0 z-50 flex flex-col bg-card">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2">
        <h2 className="min-w-0 text-lg font-semibold">{doc.title}</h2>
        <button type="button" onClick={onClose} className="min-h-11 shrink-0 px-2 text-sm text-muted-foreground hover:text-foreground">
          先關掉
        </button>
      </div>
      <div ref={box} onScroll={look} className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
        <div className="mx-auto max-w-2xl">{doc.text}</div>
      </div>
      <div className="border-t border-border px-4 py-3">
        <button type="button" onClick={onDone} disabled={!end} className={`${main} mx-auto flex w-full max-w-2xl items-center justify-center gap-2`}>
          {end && <Check className="size-5" aria-hidden />}
          {end ? "看完了，回去打勾" : "請往下看到最後"}
        </button>
      </div>
    </div>
  );
}
