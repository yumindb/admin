import Link from "next/link";
import { redirect } from "next/navigation";
import { tryGetActor } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { todayLocalDate } from "@/lib/daily-log";
import { hasPayrollAccess } from "@/lib/payroll/access";
import { isMonthKey } from "@/lib/payroll/work-hours-data";
import { shiftMonth } from "@/lib/payroll/pay-items";
import type { CloseCheck, PayFormula, Slip } from "@/lib/payroll/month-close";
import { loadClosedSlips, loadLiveSlips, loadPayRun } from "@/lib/payroll/month-close-data";
import { NextStepHint } from "@/components/next-step-hint";
import { CloseBoard, type CloseState } from "./close-board";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ month?: string }>;

/**
 * 月結(每月三步驟的第 3 步):這個月每個人實領多少,確認後鎖定。
 * 都是金額 → 只給有薪資權限的人(核定人,或被授權「可處理薪資」的助理)。
 *
 * 還沒鎖:即時試算(loadLiveSlips)。已鎖定:讀快照(loadClosedSlips),不重算。
 * 預設月份是上個月 — 月結做的是已經過完的月份。
 */
export default async function PayMonthClosePage({ searchParams }: { searchParams: SearchParams }) {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  if (actor.role !== "office_staff" && actor.role !== "owner") redirect("/");

  const crumbs = (
    <nav className="mb-3 text-sm text-muted-foreground">
      <Link href="/payroll" className="hover:text-accent">薪資</Link>
      <span className="mx-1.5">／</span>
      <span>月結</span>
    </nav>
  );

  if (!(await hasPayrollAccess(actor))) {
    return (
      <div className="mx-auto max-w-3xl">
        {crumbs}
        <h1 className="text-2xl font-semibold tracking-wide text-primary md:text-3xl">月結</h1>
        <NextStepHint tone="muted" className="mt-5">
          這一頁都是薪資金額。要由核定人在人員管理頁把你的帳號勾成「可處理薪資」才看得到。
        </NextStepHint>
      </div>
    );
  }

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
  let tablesMissing = missing;

  // 鎖定 / 重新開啟的人名(辦公室助理與核定人讀得到 profiles)
  const whoId = run ? (run.status === "closed" ? run.closed_by : run.reopened_by) : null;
  const whoPromise = whoId
    ? supabase.from("profiles").select("full_name").eq("id", whoId).maybeSingle()
    : Promise.resolve({ data: null });

  if (run?.status === "closed") {
    const [closedSlips, who, runRow] = await Promise.all([
      loadClosedSlips(supabase, run.id),
      whoPromise,
      supabase.from("pay_runs").select("rules").eq("id", run.id).maybeSingle(),
    ]);
    slips = closedSlips;
    state = { kind: "closed", closedAt: run.closed_at, closedBy: (who.data?.full_name as string | undefined) ?? null };
    const f = (runRow.data?.rules as { formula?: Partial<PayFormula> } | null)?.formula;
    if (f && typeof f.dailyHours === "number" && typeof f.otDivisor === "number" && typeof f.otMultiplier === "number" && typeof f.monthlyDivisorDays === "number") {
      formula = f as PayFormula;
    }
  } else {
    const [live, who] = await Promise.all([loadLiveSlips(supabase, month, today), whoPromise]);
    slips = live.slips;
    check = live.check;
    formula = live.formula;
    tablesMissing = tablesMissing || live.missingTables;
    if (run?.status === "reopened") {
      state = { kind: "reopened", reopenedAt: run.reopened_at, reopenedBy: (who.data?.full_name as string | undefined) ?? null };
    }
  }

  return (
    <div className="mx-auto max-w-6xl">
      {crumbs}

      {tablesMissing && (
        <NextStepHint tone="warning" title="月結的資料表還沒建立" className="mb-5">
          migration-2.45／2.46 尚未在資料庫執行，現在只能看、不能鎖定。先跟 Evelyn 說一聲。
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
        readOnly={tablesMissing}
      />
    </div>
  );
}
