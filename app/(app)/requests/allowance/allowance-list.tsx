"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/payroll/modal";
import { compressPhoto } from "@/lib/compress-photo";
import { links } from "@/lib/links";
import type { AllowanceKey } from "@/lib/requests/allowance";
import { useBodyScrollLock } from "@/lib/use-modal-behavior";
import { submitAllowanceAction } from "../actions";

export type AllowanceOption = {
  key: AllowanceKey;
  name: string;
  docs: string | null;
  date: string | null;
  /** 要填收據金額 */
  receipt: boolean;
  /** 不能申請時給員工看的那一句;null = 可以 */
  blocked: string | null;
  amount: string | null;
};
type Friend = { id: string; name: string };

const field =
  "mt-1.5 block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";

export function AllowanceList({ options, friends, today }: { options: AllowanceOption[]; friends: Friend[]; today: string }) {
  const [applying, setApplying] = useState<AllowanceOption | null>(null);
  return (
    <>
      <ul className="divide-y divide-border rounded-lg border border-border bg-card lg:max-w-3xl">
        {options.map((o) => (
          <li key={o.key} className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span className={`text-base font-semibold ${o.blocked ? "text-muted-foreground" : "text-primary"}`}>{o.name}</span>
                {o.amount && <span className="text-sm tabular-nums text-foreground">{o.amount}</span>}
              </div>
              <p className="text-sm text-muted-foreground">
                {o.blocked ?? (o.docs ? `要附：${o.docs}` : "選被介紹的人，不用附證明")}
              </p>
            </div>
            {!o.blocked && (
              <button
                type="button"
                onClick={() => setApplying(o)}
                className="inline-flex h-11 shrink-0 items-center rounded-md border border-border bg-white px-5 text-sm font-semibold text-primary hover:border-copper"
              >
                申請
              </button>
            )}
          </li>
        ))}
      </ul>
      {applying && <ApplyDialog option={applying} friends={friends} today={today} onClose={() => setApplying(null)} />}
    </>
  );
}

const MAX_MB = 3.5;

function ApplyDialog({
  option: o,
  friends,
  today,
  onClose,
}: {
  option: AllowanceOption;
  friends: Friend[];
  today: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [friendId, setFriendId] = useState("");
  const [eventOn, setEventOn] = useState("");
  const [receipt, setReceipt] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useBodyScrollLock(true);

  function submit() {
    if (!o.date && !friendId) return setError("要選介紹誰");
    if (o.date && !eventOn) return setError("要填日期");
    if (o.receipt && !Number(receipt)) return setError("要填收據金額");
    if (o.docs && !file) return setError("要附證明");
    setError(null);
    start(async () => {
      const form = new FormData();
      form.set("key", o.key);
      if (note.trim()) form.set("note", note.trim());
      if (o.date) form.set("eventOn", eventOn);
      else form.set("friendId", friendId);
      if (o.receipt) form.set("receipt", receipt);
      if (file) {
        const small = await compressPhoto(file);
        if (small.size > MAX_MB * 1024 * 1024) return setError("檔案太大，請用 3 MB 以內的照片或 PDF");
        form.set("file", small);
      }
      const res = await submitAllowanceAction(form);
      if (res.ok) router.push(links.request(res.id));
      else setError(res.error);
    });
  }

  return (
    <Modal
      title={`申請${o.name}`}
      subtitle={o.amount ?? undefined}
      onClose={pending ? () => {} : onClose}
      footer={
        <button
          type="button"
          onClick={submit}
          disabled={pending}
          className="block h-14 w-full rounded-md bg-primary text-lg font-semibold text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? "送出中…" : "送出申請"}
        </button>
      }
    >
      <div className="space-y-4">
        {o.date ? (
          <label className="block text-sm font-medium text-foreground">
            {o.date}
            <input type="date" max={today} value={eventOn} onChange={(e) => setEventOn(e.target.value)} className={field} />
          </label>
        ) : (
          <label className="block text-sm font-medium text-foreground">
            介紹誰進公司
            <select value={friendId} onChange={(e) => setFriendId(e.target.value)} className={field}>
              <option value="">選一個人</option>
              {friends.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {o.receipt && (
          <label className="block text-sm font-medium text-foreground">
            收據金額
            <input
              inputMode="numeric"
              value={receipt}
              onChange={(e) => setReceipt(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
              className={`${field} tabular-nums`}
            />
          </label>
        )}
        {o.docs && (
          <div className="text-sm font-medium text-foreground">
            {o.docs}
            <label className="mt-1.5 flex min-h-12 cursor-pointer items-center rounded-md border border-border bg-white px-3 text-base font-normal focus-within:border-accent hover:border-copper">
              <span className={`min-w-0 break-all ${file ? "text-foreground" : "text-muted-foreground"}`}>
                {file ? file.name : "拍照或選檔案（照片、PDF）"}
              </span>
              <input type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
            <p className="mt-1 font-normal text-muted-foreground">只有會計和簽核的人看得到</p>
          </div>
        )}
        <label className="block text-sm font-medium text-foreground">
          備註（可以不填）
          <input value={note} maxLength={60} onChange={(e) => setNote(e.target.value)} className={field} />
        </label>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    </Modal>
  );
}
