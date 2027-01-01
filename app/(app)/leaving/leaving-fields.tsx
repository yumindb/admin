"use client";

import { LEAVING_JOB_MAX, LEAVING_NOTE_MAX, LEAVING_REASONS } from "@/lib/leaving/types";
import { area, field, label } from "./controls";

export type LeavingValues = { planOn: string; job: string; reason: string; note: string };
export const EMPTY_LEAVING: LeavingValues = { planOn: "", job: "", reason: "", note: "" };

/** 離職單要填的幾格:本人線上送、會計登記紙本共用 */
export function LeavingFields({
  value,
  min,
  onChange,
}: {
  value: LeavingValues;
  min?: string;
  onChange: (v: LeavingValues) => void;
}) {
  const set = (k: keyof LeavingValues) => (v: string) => onChange({ ...value, [k]: v });
  return (
    <>
      <label className={label}>
        最後上班日
        <input type="date" value={value.planOn} min={min} onChange={(e) => set("planOn")(e.target.value)} className={field} />
      </label>
      <label className={label}>
        擔任工作（選填）
        <input value={value.job} maxLength={LEAVING_JOB_MAX} onChange={(e) => set("job")(e.target.value)} className={field} />
      </label>
      <fieldset>
        <legend className={label}>離職原因</legend>
        <div className="mt-1.5 grid grid-cols-2 gap-2">
          {LEAVING_REASONS.map((r) => (
            <label
              key={r}
              className={`flex min-h-12 cursor-pointer items-center gap-2.5 rounded-md border bg-white px-3 py-1.5 text-base ${
                value.reason === r ? "border-accent bg-copper-soft" : "border-border"
              }`}
            >
              <input
                type="radio"
                name="reason"
                checked={value.reason === r}
                onChange={() => set("reason")(r)}
                className="size-5 shrink-0 accent-primary"
              />
              {r}
            </label>
          ))}
        </div>
      </fieldset>
      <label className={label}>
        {value.reason === "其他" ? "說明" : "說明（選填）"}
        <textarea rows={2} value={value.note} maxLength={LEAVING_NOTE_MAX} onChange={(e) => set("note")(e.target.value)} className={area} />
      </label>
    </>
  );
}
