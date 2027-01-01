"use client";

import { useState, useTransition } from "react";
import { Phone } from "lucide-react";
import { quiet } from "../../leaving/controls";
import { firstAidAction, type FirstAid } from "./actions";

export function FirstAidPicker({ people }: { people: { id: string; name: string }[] }) {
  const [q, setQ] = useState("");
  const [got, setGot] = useState<FirstAid | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const list = people.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const show = (id: string) =>
    start(async () => {
      setError(null);
      const res = await firstAidAction(id);
      if (res.ok) setGot(res.person);
      else setError(res.error);
    });

  if (got) {
    return (
      <section>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="min-w-0 break-words text-2xl font-semibold text-primary">{got.name}</h2>
          <button type="button" onClick={() => setGot(null)} className={quiet}>
            換一個人
          </button>
        </div>
        {!got.filled && <p className="mb-3 text-base text-warning-strong">他還沒填基本資料，沒有血型和緊急聯絡人。</p>}
        <dl className="divide-y divide-divider rounded-lg border border-border border-l-4 border-l-destructive bg-card">
          <div className="px-4 py-3">
            <dt className="text-sm text-muted-foreground">血型</dt>
            <dd className="text-2xl font-semibold">{got.blood || "—"}</dd>
          </div>
          <div className="px-4 py-3">
            <dt className="text-sm text-muted-foreground">重大疾病、固定吃的藥</dt>
            <dd className="whitespace-pre-line break-words text-xl font-semibold">{got.ill || "—"}</dd>
          </div>
        </dl>
        <ul className="mt-4 space-y-3">
          {got.contacts.map((c, i) => (
            <li key={i}>
              <Call text={`打給${c.name}（${c.rel}）`} phone={c.phone} main />
            </li>
          ))}
          {got.phone && (
            <li>
              <Call text="本人的手機" phone={got.phone} />
            </li>
          )}
        </ul>
      </section>
    );
  }
  return (
    <div>
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="找姓名"
        aria-label="找姓名"
        className="block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
      />
      {error && <p className="mt-3 text-base text-destructive">{error}</p>}
      <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {list.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              disabled={pending}
              onClick={() => show(p.id)}
              className="min-h-14 w-full break-words rounded-md border border-border bg-card px-3 py-2 text-left text-base font-medium text-primary hover:border-copper disabled:opacity-60"
            >
              {p.name}
            </button>
          </li>
        ))}
      </ul>
      {list.length === 0 && <p className="mt-4 text-base text-muted-foreground">找不到這個名字</p>}
    </div>
  );
}

function Call({ text, phone, main = false }: { text: string; phone: string; main?: boolean }) {
  return (
    <a
      href={`tel:${phone.replace(/[^\d+]/g, "")}`}
      className={`flex min-h-14 items-center gap-3 rounded-md border px-4 py-2 text-base font-semibold ${
        main ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-primary"
      }`}
    >
      <Phone className="size-5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 break-words">{text}</span>
      <span className="tabular-nums">{phone}</span>
    </a>
  );
}
