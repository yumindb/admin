"use client";

import { useState } from "react";
import { area, field, label } from "@/app/(app)/leaving/controls";
import { Modal } from "@/components/payroll/modal";
import { compressPhoto } from "@/lib/compress-photo";
import {
  BLOODS,
  FIELD_MAX,
  HEALTH_CONSENT,
  OSH_CONVERT_URL,
  OSH_OPTIONS,
  type FieldKey,
  type Fields,
} from "@/lib/onboarding/rules";

/** 新人報到和「我的基本資料」共用的欄位 */

export type FieldsProps = { v: Fields; set: (next: Partial<Fields>) => void };

export function TextField({
  k,
  text,
  v,
  set,
  optional = false,
  ...input
}: FieldsProps & { k: FieldKey; text: string; optional?: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  return (
    <label className={label}>
      {text}
      {optional && <span className="font-normal text-muted-foreground">（選填）</span>}
      <input autoComplete="off" maxLength={FIELD_MAX[k] ?? 60} {...input} value={v[k] ?? ""} onChange={(e) => set({ [k]: e.target.value })} className={field} />
    </label>
  );
}

export function TextArea({ k, text, v, set, optional = false, rows = 3 }: FieldsProps & { k: FieldKey; text: string; optional?: boolean; rows?: number }) {
  return (
    <label className={label}>
      {text}
      {optional && <span className="font-normal text-muted-foreground">（選填）</span>}
      <textarea value={v[k] ?? ""} rows={rows} maxLength={FIELD_MAX[k] ?? 200} onChange={(e) => set({ [k]: e.target.value })} className={area} />
    </label>
  );
}

/** 一排大按鈕選一個 */
export function Choice({ legend, options, value, onPick }: { legend: string; options: readonly { value: string; label: string }[]; value: string; onPick: (v: string) => void }) {
  return (
    <fieldset>
      <legend className={label}>{legend}</legend>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={value === o.value}
            onClick={() => onPick(o.value)}
            className={`min-h-12 min-w-16 rounded-md border px-4 text-base ${
              value === o.value ? "border-primary bg-primary text-primary-foreground" : "border-border bg-white text-foreground hover:border-copper"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
const same = (list: readonly string[]) => list.map((x) => ({ value: x, label: x }));

/** 血型、重大疾病(勞工傷害只有報到時問) */
export function HealthFields({ v, set, injury = false, consent }: FieldsProps & { injury?: boolean; consent: boolean }) {
  return (
    <div className="space-y-5">
      <Choice legend="血型" options={same(BLOODS)} value={v.blood ?? ""} onPick={(blood) => set({ blood })} />
      <Choice legend="有沒有重大疾病" options={same(["無", "有"])} value={v.ill ?? ""} onPick={(ill) => set({ ill })} />
      {v.ill === "有" && <TextArea k="ill_note" text="病名、固定吃的藥" v={v} set={set} rows={2} />}
      {injury && (
        <>
          <Choice
            legend="有沒有勞工傷害（自願填）"
            options={[{ value: "", label: "不填" }, ...same(["無", "有"])]}
            value={v.injury ?? ""}
            onPick={(x) => set({ injury: x })}
          />
          {v.injury === "有" && <TextArea k="injury_note" text="簡單說明" v={v} set={set} rows={2} />}
        </>
      )}
      {consent && (
        <label className="flex min-h-11 cursor-pointer items-start gap-3 text-base">
          <input
            type="checkbox"
            checked={Boolean(v.health_ok)}
            onChange={(e) => set({ health_ok: e.target.checked ? "1" : "" })}
            className="mt-0.5 size-6 shrink-0 accent-primary"
          />
          {HEALTH_CONSENT}
        </label>
      )}
    </div>
  );
}

export function ContactFields({ v, set }: FieldsProps) {
  return (
    <div className="space-y-6">
      {([1, 2] as const).map((n) => (
        <fieldset key={n} className="space-y-4">
          <legend className="mb-2 text-base font-semibold text-primary">
            緊急聯絡人 {n}
            {n === 2 && <span className="font-normal text-muted-foreground">（選填）</span>}
          </legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField k={`c${n}_name`} text="姓名" v={v} set={set} />
            <TextField k={`c${n}_rel`} text="關係" placeholder="例：太太、爸爸" v={v} set={set} />
          </div>
          <TextField k={`c${n}_phone`} text="電話" type="tel" v={v} set={set} />
        </fieldset>
      ))}
    </div>
  );
}

/** 職安卡。選台北職安卡會跳出轉換的說明,關掉之後表單上還看得到 */
export function OshField({ v, set, children }: FieldsProps & { children?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-4">
      <Choice
        legend="職安卡"
        options={same(OSH_OPTIONS)}
        value={v.osh ?? ""}
        onPick={(osh) => {
          set({ osh });
          if (osh === "台北職安卡") setOpen(true);
        }}
      />
      {v.osh === "台北職安卡" && (
        <div className="rounded-md border border-border border-l-4 border-l-warning bg-card px-4 py-3">
          <ConvertSteps />
        </div>
      )}
      {v.osh && v.osh !== "沒有" && children}
      {open && (
        <Modal
          title="台北職安卡要轉換成台灣職安卡"
          onClose={() => setOpen(false)}
          footer={
            <button type="button" onClick={() => setOpen(false)} className="ml-auto inline-flex h-11 items-center rounded-md bg-primary px-5 text-sm font-semibold text-primary-foreground">
              知道了
            </button>
          }
        >
          <ConvertSteps />
        </Modal>
      )}
    </div>
  );
}

function ConvertSteps() {
  return (
    <div className="space-y-2 text-base text-foreground">
      <p>未來一般安全衛生訓練（6 小時）和回訓（3 小時），只認「台灣職安卡」。</p>
      <p>
        有台北職安卡或回訓過的，請到
        <a href={OSH_CONVERT_URL} target="_blank" rel="noopener noreferrer" className="mx-1 text-accent underline underline-offset-4">
          轉換網站
        </a>
        辦理：
      </p>
      <ol className="list-decimal space-y-1 pl-6">
        <li>用手機或筆電的 Chrome 打開網站，現場拍大頭照。</li>
        <li>轉換完下載「台灣職安卡」APP，勞檢時出示。</li>
        <li>可以轉換的人，到期只要回訓 3 小時。</li>
      </ol>
    </div>
  );
}

/** 選一個檔案(手機可以直接拍);太大的照片先縮小 */
export function FileField({
  text,
  state,
  optional = false,
  onPick,
  onClear,
}: {
  text: string;
  /** done 已附、busy 上傳中 */
  state: "none" | "busy" | "done";
  optional?: boolean;
  onPick: (f: File) => void;
  onClear?: () => void;
}) {
  return (
    <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 border-b border-divider py-2 last:border-b-0">
      <span className="min-w-0 flex-1 text-base text-foreground">
        {text}
        {optional && <span className="text-muted-foreground">（選填）</span>}
      </span>
      {state === "done" && <span className="text-sm font-medium text-success">已附</span>}
      {state === "done" && onClear && (
        <button type="button" onClick={onClear} className="min-h-11 px-2 text-sm text-muted-foreground hover:text-destructive">
          拿掉
        </button>
      )}
      <label
        className={`inline-flex min-h-11 cursor-pointer items-center rounded-md border px-4 text-sm focus-within:border-accent hover:border-copper ${
          state === "none" ? "border-primary bg-card font-medium text-primary" : "border-border bg-card text-foreground"
        } ${state === "busy" ? "pointer-events-none opacity-60" : ""}`}
      >
        {state === "busy" ? "上傳中…" : state === "done" ? "換一張" : "拍照或選檔案"}
        <input
          type="file"
          aria-label={text}
          accept="image/*,application/pdf"
          className="sr-only"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) onPick(await compressPhoto(f));
          }}
        />
      </label>
    </div>
  );
}
