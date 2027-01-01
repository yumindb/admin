"use client";

import { quiet, useRun } from "../../leaving/controls";
import { withdrawMyDetailsAction } from "./actions";

export function Withdraw() {
  const { run, pending, error } = useRun();
  return (
    <div className="mt-3">
      <button type="button" disabled={pending} onClick={() => run(withdrawMyDetailsAction, "收回來了，可以重填")} className={quiet}>
        {pending ? "收回中…" : "收回重填"}
      </button>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  );
}
