import { loadProfileNames } from "@/lib/logs/proxy";
import { requirePage } from "@/lib/perms/page";
import { createClient } from "@/lib/supabase/server";
import { todayLocalDate } from "@/lib/daily-log";
import { isMonthKey } from "@/lib/payroll/work-hours-data";
import { shiftMonth } from "@/lib/payroll/pay-items";
import type { CloseCheck, PayFormula, Slip } from "@/lib/payroll/month-close";
import { settleOverdueComp } from "@/lib/overtime/settle";
import { closeDueLeavings } from "@/lib/leaving/settle";
import { loadClosedSlips, loadLiveSlips, loadPayRun, type MissingDays } from "@/lib/payroll/month-close-data";
import { NextStepHint } from "@/components/next-step-hint";
import { CloseBoard, type CloseState } from "./close-board";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ month?: string }>;

/**
 * 月結(每月三步驟的第 3 步):這個月每個人實領多少,確認後鎖定。
 * 都是金額 → 要有「薪資金額」(payroll.money)。
 *
 * 還沒鎖:即時試算(loadLiveSlips)。已鎖定:讀快照(loadClosedSlips),不重算。
 * 預設月份是上個月 — 月結做的是已經過完的月份。
 */
export default async function PayMonthClosePage({ searchParams }: { searchParams: SearchParams }) {
  const { actor } = await requirePage("/payroll/close");

  const sp = await searchParams;
  const today = todayLocalDate();
  const thisMonth = today.slice(0, 7);
  const month = isMonthKey(sp.month) && sp.month <= thisMonth ? sp.month : shiftMonth(thisMonth, -1);

  const supabase = await createClient();
  const { run, missing } = await loadPayRun(supabase, month);

  let state: CloseState = { kind: "open" };
  let slips: Slip[] = [];
  let check: CloseCheck | null = null;
  let formula: PayFormula | null = null;
  let missingDays: MissingDays = [];
  let tablesMissing = missing;

  // 鎖定 / 重新開啟的人名
  const whoId = run ? (run.status === "closed" ? run.closed_by : run.reopened_by) : null;
  const whoPromise = whoId
    ? loadProfileNames([whoId]).then((m) => m.get(whoId) ?? null)
    : Promise.resolve(null);

  if (run?.status === "closed") {
    const [closedSlips, who, runRow] = await Promise.all([
      loadClosedSlips(supabase, run.id),
      whoPromise,
      supabase.from("pay_runs").select("rules").eq("id", run.id).maybeSingle(),
    ]);
    slips = closedSlips;
    state = { kind: "closed", closedAt: run.closed_at, closedBy: who };
    const f = (runRow.data?.rules as { formula?: Partial<PayFormula> } | null)?.formula;
    if (f && typeof f.dailyHours === "number" && typeof f.otDivisor === "number" && typeof f.otMultiplier === "number" && typeof f.monthlyDivisorDays === "number") {
      formula = f as PayFormula;
    }
  } else {
    // 過期的補休先改發,試算才會算進去
    await closeDueLeavings(); // 最後上班日過了的離職先結清
    await settleOverdueComp();
    const [live, who, reasonRow] = await Promise.all([
      loadLiveSlips(supabase, month, today),
      whoPromise,
      // 欄位在 migration-2.57;還沒套的環境查不到就不顯示原因
      run?.status === "reopened"
        ? supabase.from("pay_runs").select("reopen_reason").eq("id", run.id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    slips = live.slips;
    check = live.check;
    missingDays = live.missing;
    formula = live.formula;
    tablesMissing = tablesMissing || live.missingTables;
    if (run?.status === "reopened") {
      state = {
        kind: "reopened",
        reopenedAt: run.reopened_at,
        reopenedBy: who,
        reason: (reasonRow.data?.reopen_reason as string | null | undefined) ?? null,
      };
    }
  }

  return (
    <div className="mx-auto max-w-7xl">
      {tablesMissing && (
        <NextStepHint tone="warning" title="月結的資料表還沒建立" className="mb-5">
          資料庫還沒更新，現在只能看、不能鎖定。先跟系統管理員說一聲。
        </NextStepHint>
      )}

      <CloseBoard
        key={`${month}:${state.kind}`}
        month={month}
        thisMonth={thisMonth}
        state={state}
        slips={slips}
        check={check}
        formula={formula}
        missingDays={missingDays}
        canReopen={actor.role === "owner"}
        readOnly={tablesMissing}
      />
    </div>
  );
}
