"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ContactFields, FileField, HealthFields, OshField, TextField } from "@/components/hr-fields";
import { compressPhoto } from "@/lib/compress-photo";
import { EDIT_KEYS, FILES, FIRST_KEYS, changedFields, checkEdit, cleanField, isHealth, tidy, type Fields, type FileKey } from "@/lib/onboarding/rules";
import { main, useRun } from "../../leaving/controls";
import { submitMyDetailsAction } from "./actions";

/** 伺服器一次最多收 4 MB */
const TOTAL_MAX = 3.7 * 1024 * 1024;

export function ProfileForm({ first, today, now }: { first: boolean; today: string; now: Fields }) {
  const router = useRouter();
  const [v, setV] = useState<Fields>({ ...now, health_ok: "" });
  const [files, setFiles] = useState<Partial<Record<FileKey, File>>>({});
  const { run, pending, error, setError } = useRun();
  const set = (next: Partial<Fields>) => setV((old) => ({ ...old, ...next }));
  const keys = first ? [...FIRST_KEYS, ...EDIT_KEYS] : EDIT_KEYS;
  const next = tidy({ ...now, ...(Object.fromEntries(keys.map((k) => [k, cleanField(k, v[k] ?? "")])) as Fields), health_ok: v.health_ok });
  // 第一次填:帳號是名冊帶來的手機,其他都算新的
  const diff = changedFields(first ? {} : now, next, keys);
  const healthChanged = Object.keys(diff).some(isHealth);
  const bankChanged = diff.bank !== undefined || diff.account !== undefined;

  async function send() {
    const bad = checkEdit(now, next, diff, { book: files.book, osh: files.osh }, first, today, Object.keys(files).length > 0);
    if (bad) return setError(bad);
    const form = new FormData();
    form.set("values", JSON.stringify(next));
    let total = 0;
    for (const [k, f] of Object.entries(files)) {
      const small = await compressPhoto(f, { small: true });
      total += small.size;
      form.set(k, small);
    }
    if (total > TOTAL_MAX) return setError("檔案加起來太大。PDF 換成用手機拍照，再送一次");
    run(
      () => submitMyDetailsAction(form),
      "送出了，會計確認後生效",
      () => router.push("/me/profile"),
    );
  }
  const file = (k: FileKey, optional = false) => (
    <FileField key={k} text={FILES[k]} optional={optional} state={files[k] ? "done" : "none"} onPick={(f) => setFiles((old) => ({ ...old, [k]: f }))} />
  );
  const h2 = "mb-3 text-lg font-semibold text-primary";

  return (
    <div className="space-y-9">
      <section className="space-y-4">
        <h2 className={h2}>{first ? "基本資料" : "聯絡方式"}</h2>
        {first && (
          <>
            <TextField k="idno" text="身分證號碼" v={v} set={set} autoCapitalize="characters" />
            <TextField k="birth" text="生日" type="date" v={v} set={set} />
          </>
        )}
        <TextField k="phone" text="手機" type="tel" v={v} set={set} />
        <TextField k="tel" text="家裡電話" type="tel" optional v={v} set={set} />
        <TextField k="addr" text="地址" v={v} set={set} />
        {first && <TextField k="edu" text="學歷" placeholder="例：高工電機科畢業" v={v} set={set} />}
      </section>
      <ContactFields v={v} set={set} />
      <section>
        <h2 className={h2}>健康</h2>
        <HealthFields v={v} set={set} consent={healthChanged} />
      </section>
      <section className="space-y-4">
        <h2 className={h2}>薪水帳戶</h2>
        <TextField k="bank" text="銀行和分行" placeholder="例：台灣銀行 彰化分行" v={v} set={set} />
        <TextField k="account" text="帳號" inputMode="numeric" v={v} set={set} />
        {bankChanged && <div className="rounded-md border border-border bg-card px-4">{file("book")}</div>}
      </section>
      <OshField v={v} set={set}>
        {(diff.osh !== undefined || files.osh) && <div className="rounded-md border border-border bg-card px-4">{file("osh")}</div>}
      </OshField>
      <section>
        <h2 className={h2}>{first ? "證件" : "換證件照片"}</h2>
        <div className="rounded-md border border-border bg-card px-4">
          {file("photo", true)}
          {file("id1", true)}
          {file("id2", true)}
          {file("id3", true)}
        </div>
      </section>
      <div>
        {error && <p className="mb-3 text-base text-destructive">{error}</p>}
        <button type="button" onClick={send} disabled={pending} className={`${main} w-full`}>
          {pending ? "送出中…" : "送出"}
        </button>
      </div>
    </div>
  );
}
