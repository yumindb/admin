"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { INSURED_COMPANIES } from "@/lib/payroll/insured";
import { shiftMonth } from "@/lib/payroll/pay-items";
import { setInsuredCompanyAction } from "./actions";

const field = "h-11 w-full rounded-md border border-border bg-white px-3 text-base text-foreground focus:border-primary focus:outline-none";

/** 勞健保保在哪一家;薪水由那一家付。換公司都從某個月的 1 日起 */
export function InsuredCompany({
  person,
  now,
  history,
  thisMonth,
}: {
  person: { id: string; name: string };
  now: string | null;
  /** 由新到舊 */
  history: { from: string; company: string }[];
  thisMonth: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [company, setCompany] = useState(INSURED_COMPANIES.find((c) => c !== now) ?? INSURED_COMPANIES[0]);
  const [month, setMonth] = useState(shiftMonth(thisMonth, 1));
  const [pending, start] = useTransition();
  const months = Array.from({ length: 8 }, (_, i) => shiftMonth(thisMonth, i - 1));

  const save = () =>
    start(async () => {
      const res = await setInsuredCompanyAction({ userId: person.id, company, month });
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${Number(month.slice(5))} 月起改保在${company}`);
      setOpen(false);
      router.refresh();
    });

  return (
    <section className="border-t border-divider pt-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div>
          <p className="text-sm font-medium text-foreground">投保公司</p>
          <p className="text-base text-primary">{now ?? "還沒填"}</p>
        </div>
        {!open && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex h-11 items-center rounded-md border border-border bg-white px-4 text-sm text-foreground hover:border-copper"
          >
            換公司
          </button>
        )}
      </div>
      {history.length > 1 && (
        <ul className="mt-2 text-sm tabular-nums text-muted-foreground">
          {history.map((h) => (
            <li key={h.from}>
              {h.from <= "2000-01-01" ? "一開始" : `${h.from.replaceAll("-", "/")} 起`}　{h.company}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="mt-3 space-y-3">
          <div className="grid gap-3">
            <div>
              <Label htmlFor="ins-company" className="mb-1.5 block">改保到</Label>
              <select id="ins-company" value={company} onChange={(e) => setCompany(e.target.value as typeof company)} className={field}>
                {INSURED_COMPANIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="ins-from" className="mb-1.5 block">哪一天起</Label>
              <select id="ins-from" value={month} onChange={(e) => setMonth(e.target.value)} className={field}>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {m.replace("-", "/")}/01
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="text-sm text-muted-foreground">從那個月的薪水開始由新公司付。勞保局的加退保要另外辦。</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={save}
              disabled={pending}
              className="inline-flex h-11 items-center rounded-md bg-primary px-5 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              {pending ? "儲存中…" : "確定換公司"}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="inline-flex h-11 items-center px-3 text-sm text-muted-foreground hover:text-foreground">
              先不換
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
