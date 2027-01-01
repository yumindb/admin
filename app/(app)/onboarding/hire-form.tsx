"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/payroll/modal";
import { COMPANIES, getCompanyShort, type Company } from "@/lib/companies";
import { LEAVING_UNITS } from "@/lib/leaving/types";
import { links } from "@/lib/links";
import { RANKS, RANK_LABEL, type Rank } from "@/lib/requests/allowance";
import { JOB_LABEL, JOB_ROLES, type JobRole } from "@/lib/staff/employees";
import { field, label, main, quiet, useRun } from "../leaving/controls";
import { saveOnboardingAction } from "./actions";

export type HireValues = {
  name: string;
  company: string;
  unit: string;
  title: string;
  jobRole: JobRole;
  rank: Rank;
  employmentType: "daily" | "monthly";
  phone: string;
  planOn: string;
};

/** 「新增錄取」按鈕,或在報到那一頁「改錄取資料」 */
export function HireButton({ id = null, initial, today }: { id?: string | null; initial: HireValues; today: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const { run, pending, error, setError } = useRun();
  const set = (next: Partial<HireValues>) => setV((old) => ({ ...old, ...next }));
  const show = () => {
    setV(initial);
    setError(null);
    setOpen(true);
  };
  const save = () =>
    run(
      () => saveOnboardingAction({ id, ...v, company: v.company as Company }),
      id ? "已存" : "連結產生了，傳給新人",
      (res) => {
        setOpen(false);
        if (!id) router.push(links.onboarding(res.id));
      },
    );

  return (
    <>
      <button type="button" onClick={show} className={id ? quiet : "inline-flex h-11 items-center rounded-md bg-primary px-5 text-sm font-semibold text-primary-foreground hover:bg-primary/90"}>
        {id ? "改錄取資料" : "新增錄取"}
      </button>
      {open && (
        <Modal
          wide
          title={id ? "改錄取資料" : "新增錄取"}
          onClose={() => !pending && setOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setOpen(false)} disabled={pending} className={quiet}>
                取消
              </button>
              <button type="button" onClick={save} disabled={pending} className={main}>
                {pending ? "儲存中…" : id ? "儲存" : "產生報到連結"}
              </button>
            </>
          }
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={label}>
              姓名
              <input value={v.name} maxLength={60} autoComplete="off" onChange={(e) => set({ name: e.target.value })} className={field} />
            </label>
            <label className={label}>
              手機
              <input value={v.phone} type="tel" maxLength={20} autoComplete="off" onChange={(e) => set({ phone: e.target.value })} className={field} />
            </label>
            <Pick text="公司" value={v.company} onPick={(company) => set({ company })} options={COMPANIES.map((c) => [c, getCompanyShort(c)])} />
            <Pick text="單位" value={v.unit} onPick={(unit) => set({ unit })} options={[["", "請選"], ...LEAVING_UNITS.map((u) => [u, u] as const)]} />
            <label className={label}>
              職稱（寫在契約上）
              <input value={v.title} maxLength={40} placeholder="例：水電技術員" autoComplete="off" onChange={(e) => set({ title: e.target.value })} className={field} />
            </label>
            <Pick text="職務" value={v.jobRole} onPick={(x) => set({ jobRole: x as JobRole })} options={JOB_ROLES.map((r) => [r, JOB_LABEL[r]])} />
            <Pick text="薪制" value={v.employmentType} onPick={(x) => set({ employmentType: x as "daily" | "monthly" })} options={[["daily", "日薪"], ["monthly", "月薪"]]} />
            <Pick text="身分（預支、津貼用）" value={v.rank} onPick={(x) => set({ rank: x as Rank })} options={RANKS.map((r) => [r, RANK_LABEL[r]])} />
            <label className={label}>
              預定到職日
              <input type="date" value={v.planOn} min={id ? undefined : today} onChange={(e) => set({ planOn: e.target.value })} className={field} />
            </label>
          </div>
          {error && <p className="mt-4 text-sm text-destructive">{error}</p>}
        </Modal>
      )}
    </>
  );
}

function Pick({ text, value, options, onPick }: { text: string; value: string; options: readonly (readonly [string, string])[]; onPick: (v: string) => void }) {
  return (
    <label className={label}>
      {text}
      <select value={value} onChange={(e) => onPick(e.target.value)} className={field}>
        {options.map(([k, t]) => (
          <option key={k} value={k}>
            {t}
          </option>
        ))}
      </select>
    </label>
  );
}
