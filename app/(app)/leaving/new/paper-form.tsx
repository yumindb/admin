"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { PersonOption } from "@/lib/leaving/data";
import { leavingProblem } from "@/lib/leaving/types";
import { links } from "@/lib/links";
import { enterLeavingAction } from "../actions";
import { field, label, main, useRun } from "../controls";
import { EMPTY_LEAVING, LeavingFields, type LeavingValues } from "../leaving-fields";

export function PaperForm({ people, today }: { people: readonly PersonOption[]; today: string }) {
  const router = useRouter();
  const [employeeId, setEmployeeId] = useState("");
  const [appliedOn, setAppliedOn] = useState(today);
  const [value, setValue] = useState<LeavingValues>(EMPTY_LEAVING);
  const { run, pending, error, setError } = useRun();

  function save() {
    if (!employeeId) return setError("要選員工");
    const problem = leavingProblem({ appliedOn, ...value });
    if (problem) return setError(problem);
    run(
      () => enterLeavingAction({ employeeId, appliedOn, ...value }),
      "已登記",
      (res) => router.push(links.leaving(res.id)),
    );
  }

  return (
    <div className="max-w-xl space-y-4">
      <label className={label}>
        員工
        <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} className={field}>
          <option value="">選一位</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className={label}>
        提出日期
        <input type="date" value={appliedOn} max={today} onChange={(e) => setAppliedOn(e.target.value)} className={field} />
      </label>
      <LeavingFields
        value={value}
        min={appliedOn}
        onChange={(v) => {
          setError(null);
          setValue(v);
        }}
      />
      {value.planOn && value.planOn < today && (
        <p className="rounded-md border border-border border-l-4 border-l-warning bg-card px-3 py-2 text-sm">
          這天已經過了，登記之後會馬上結清，並停用登入帳號。
        </p>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <button type="button" disabled={pending} onClick={save} className={`${main} w-full`}>
        {pending ? "處理中…" : "登記"}
      </button>
    </div>
  );
}
