"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/server";
import { requirePayrollAccess } from "@/lib/payroll/access";
import { todayLocalDate } from "@/lib/daily-log";
import { isMonthKey } from "@/lib/payroll/work-hours-data";
import { runTotals, type PayFormula } from "@/lib/payroll/month-close";
import { loadClosedSlips, loadLiveSlips, loadPayRun } from "@/lib/payroll/month-close-data";
import { missingDaysKey } from "@/lib/payroll/new-pay";
import { buildPayrollMonthXlsx } from "@/lib/excel/payroll-month";
import { messagePayslipReady } from "@/lib/notifications/events";
import type { ExcelDownloadResult } from "@/app/(app)/cases/[id]/excel-actions";
import type { PayrollActionResult } from "../types";

/**
 * 月結(D3,migration-2.46)。全部帶金額 → requirePayrollAccess()。
 *
 * 結算不信任 client 傳來的數字:server 自己從資料庫重算一次再存快照。
 * client 只傳「我畫面上看到的實領總額」— 對不上代表她看的時候有人改了東西,退回去請她重新整理。
 * 「改 pay_runs + 換掉 pay_slips」由 DB function 包在同一個 transaction(close_pay_month / reopen_pay_month)。
 */

function fail(error: string): PayrollActionResult {
  return { ok: false, error };
}

function dbMessage(error: { code?: string; message: string }, what: string): string {
  if (error.code === "42P01" || error.code === "PGRST205" || error.code === "PGRST202" || error.code === "42883") {
    return "月結的資料表還沒建立，請先跟系統管理員說";
  }
  if (error.code === "YM002") return "這個月已經結算鎖定了，重新整理頁面看看";
  if (error.code === "YM004") return "要寫重新開啟的原因";
  if (error.code === "YM003") return "這個月目前沒有鎖定，重新整理頁面看看";
  return `${what}失敗：${error.message}`;
}

async function actorId(): Promise<string | PayrollActionResult> {
  try {
    return (await requirePayrollAccess()).id;
  } catch (e) {
    return fail(e instanceof Error && e.message ? e.message : "權限不足");
  }
}

function refresh() {
  revalidatePath("/payroll/close");
  revalidatePath("/payroll/slips");
  revalidatePath("/payroll/items");
  revalidatePath("/payroll/attendance");
  revalidatePath("/payroll");
}

const CloseSchema = z.object({
  month: z.string().refine(isMonthKey, "月份格式錯誤"),
  /** 畫面上的實領總額 */
  expectedNet: z.number().int(),
  expectedPeople: z.number().int().min(1),
  /** 畫面上確認過的「沒有出勤紀錄的日子」(missingDaysKey);沒有這種日子就是空字串 */
  missingKey: z.string().max(100_000).default(""),
});

/** 確認鎖定:重算 → 檢查 → 存快照 */
export async function closePayMonthAction(input: z.input<typeof CloseSchema>): Promise<PayrollActionResult> {
  const actor = await actorId();
  if (typeof actor !== "string") return actor;

  const parsed = CloseSchema.safeParse(input);
  if (!parsed.success) return fail("輸入格式錯誤");
  const { month, expectedNet, expectedPeople, missingKey } = parsed.data;

  const admin = createServiceClient();
  const live = await loadLiveSlips(admin, month, todayLocalDate());
  if (live.missingTables) return fail("薪資的資料表還沒建齊，請先跟系統管理員說");
  if (live.check.blockers.length > 0) return fail(live.check.blockers[0]);

  const totals = runTotals(live.slips);
  if (totals.net !== expectedNet || totals.people !== expectedPeople) {
    return fail("數字在你看的這段時間有變動（有人改了出勤或加減項）。請重新整理頁面，確認後再鎖定");
  }

  if (missingDaysKey(live.missing) !== missingKey) {
    return fail(
      missingKey === ""
        ? "有人在該上班的日子沒有出勤紀錄，要先看過、確認才能鎖定。請重新整理頁面"
        : "沒有出勤紀錄的日子跟你確認的不一樣了。請重新整理頁面，再看一次",
    );
  }

  // 之前鎖過又重新開啟 → 通知寫「已更新」
  const { run: before } = await loadPayRun(admin, month);

  const { data: runId, error } = await admin.rpc("close_pay_month", {
    p_month: month,
    p_actor: actor,
    p_rules: {
      formula: live.formula,
      insurance: live.settings.insurance,
      // 誰看過「沒有出勤紀錄的日子」、當時是哪幾天
      ...(live.missing.length > 0
        ? { missing_days: { confirmed_by: actor, confirmed_at: new Date().toISOString(), list: live.missing } }
        : {}),
    },
    p_slips: live.slips,
  });
  if (error) return fail(dbMessage(error, "鎖定"));

  // 員工的薪資單(/payslip)現在看得到了 → 站內消息(不阻塞回應;發不出去不影響鎖定)
  if (typeof runId === "string") {
    const userIds = live.slips.map((s) => s.user_id);
    after(() =>
      messagePayslipReady({ runId, month, userIds, actorId: actor, updated: before?.status === "reopened" }),
    );
  }

  refresh();
  revalidatePath("/payslip");
  return { ok: true };
}

const MonthSchema = z.object({ month: z.string().refine(isMonthKey, "月份格式錯誤") });

const ReopenSchema = MonthSchema.extend({
  reason: z.string().trim().min(1, "要寫重新開啟的原因").max(200, "原因最多 200 個字"),
});

/**
 * 重新開啟:快照刪掉(舊值留在操作紀錄),出勤與當月單筆恢復可改,改完再結一次。
 * 只有核定人可以,而且要寫原因(記在 pay_runs.reopen_reason 與操作紀錄)。
 */
export async function reopenPayMonthAction(input: z.input<typeof ReopenSchema>): Promise<PayrollActionResult> {
  let actor: string;
  try {
    const a = await requirePayrollAccess();
    if (a.role !== "owner") return fail("只有核定人可以重新開啟已經鎖定的月份");
    actor = a.id;
  } catch (e) {
    return fail(e instanceof Error && e.message ? e.message : "權限不足");
  }

  const parsed = ReopenSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "輸入格式錯誤");

  const admin = createServiceClient();
  const { error } = await admin.rpc("reopen_pay_month", {
    p_month: parsed.data.month,
    p_actor: actor,
    p_reason: parsed.data.reason,
  });
  if (error) return fail(dbMessage(error, "重新開啟"));

  refresh();
  revalidatePath("/payslip");
  return { ok: true };
}

/** 月結 Excel:已鎖定的月份出快照,還沒鎖的出當下的試算(檔名與表頭會標「試算」) */
export async function exportPayMonthXlsxAction(input: z.input<typeof MonthSchema>): Promise<ExcelDownloadResult> {
  const actor = await actorId();
  if (typeof actor !== "string") return { ok: false, error: actor.ok ? "權限不足" : actor.error };

  const parsed = MonthSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "輸入格式錯誤" };
  const { month } = parsed.data;

  const admin = createServiceClient();
  const { run } = await loadPayRun(admin, month);
  const closed = run?.status === "closed";

  let buffer: Buffer;
  if (closed && run) {
    const slips = await loadClosedSlips(admin, run.id);
    if (slips.length === 0) return { ok: false, error: "讀不到這個月的結算資料，請重新整理頁面再試" };
    const { data: runRow } = await admin.from("pay_runs").select("rules").eq("id", run.id).maybeSingle();
    const formula = (runRow?.rules as { formula?: unknown } | null)?.formula;
    buffer = buildPayrollMonthXlsx({
      month,
      statusLabel: `已結算鎖定（${(run.closed_at ?? "").slice(0, 10)}）`,
      slips,
      formula: isFormula(formula) ? formula : null,
    });
  } else {
    const live = await loadLiveSlips(admin, month, todayLocalDate());
    if (live.slips.length === 0) return { ok: false, error: "這個月還沒有可以算的資料" };
    buffer = buildPayrollMonthXlsx({
      month,
      statusLabel: "試算（尚未鎖定，數字還會變）",
      slips: live.slips,
      formula: live.formula,
    });
  }

  return {
    ok: true,
    dataUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${buffer.toString("base64")}`,
    fileName: `薪資_${month}${closed ? "" : "_試算"}.xlsx`,
  };
}

function isFormula(v: unknown): v is PayFormula {
  if (!v || typeof v !== "object") return false;
  const f = v as Record<string, unknown>;
  return ["dailyHours", "monthlyDivisorDays", "otDivisor", "otMultiplier"].every((k) => typeof f[k] === "number");
}
