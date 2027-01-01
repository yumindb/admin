"use client";

import { Fragment, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight, Lock, LockOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ExcelDownloadButton } from "@/components/excel-download-button";
import { Modal } from "@/components/payroll/modal";
import { PAY_GROUPS, PAY_GROUP_LABEL, formatDays } from "@/lib/payroll/attendance-days";
import {
  SLIP_FLAG_LABEL,
  describeBase,
  groupByCompany,
  holidayPayLines,
  perfHint,
  runTotals,
  type CloseCheck,
  type PayFormula,
  type Slip,
} from "@/lib/payroll/month-close";
import type { MissingDays } from "@/lib/payroll/month-close-data";
import { isNewPayMonth, missingDaysKey } from "@/lib/payroll/new-pay";
import { shiftMonth } from "@/lib/payroll/pay-items";
import { formatNTD } from "@/lib/payroll/pay-profiles";
import { closePayMonthAction, exportPayMonthXlsxAction, reopenPayMonthAction } from "./actions";
import { links } from "@/lib/links";

export type CloseState =
  /** 還沒結算過:畫面是即時試算 */
  | { kind: "open" }
  /** 結算過又重新開啟:即時試算,等再鎖一次 */
  | { kind: "reopened"; reopenedAt: string | null; reopenedBy: string | null; reason: string | null }
  /** 已鎖定:畫面是快照 */
  | { kind: "closed"; closedAt: string | null; closedBy: string | null };

const RED = "text-destructive";

/** 金額:負的用全形減號(−1,654),不用連字號 */
function money(n: number): string {
  return n < 0 ? `−${formatNTD(-n)}` : formatNTD(n);
}

/** ISO 時間 → 台北「2026-11-03 14:20」 */
function taipeiStamp(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const t = new Date(d.getTime() + 8 * 3600_000).toISOString();
  return `${t.slice(0, 10)} ${t.slice(11, 16)}`;
}

export function CloseBoard({
  month,
  thisMonth,
  state,
  slips,
  check,
  formula,
  missingDays,
  canReopen,
  readOnly = false,
}: {
  month: string;
  /** 今天所在的月份 YYYY-MM */
  thisMonth: string;
  state: CloseState;
  slips: Slip[];
  /** 結算前檢查(已鎖定時為 null) */
  check: CloseCheck | null;
  formula: PayFormula | null;
  /** 該有出勤紀錄卻沒有的日子(鎖定前要確認看過) */
  missingDays: MissingDays;
  /** 重新開啟只有核定人可以 */
  canReopen: boolean;
  /** 資料表還沒建:看得到試算、不能鎖 */
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"close" | "reopen" | null>(null);
  const [missingOk, setMissingOk] = useState(false);
  const [reason, setReason] = useState("");
  const [y, mo] = month.split("-").map(Number);
  const totals = runTotals(slips);
  const closed = state.kind === "closed";
  const blockers = check?.blockers ?? [];
  const warnings = check?.warnings ?? [];
  const hasExtra = slips.some((s) => s.extra);
  const cols = hasExtra ? 10 : 9;
  const companies = groupByCompany(slips);
  const newPay = !!formula?.newPay && isNewPayMonth(formula.newPay, month);
  const missingTotal = missingDays.reduce((n, p) => n + p.dates.length, 0);
  const canClose = !closed && !readOnly && blockers.length === 0;

  function goMonth(delta: number) {
    router.push(links.payrollClose(shiftMonth(month, delta)));
  }

  function doClose() {
    startTransition(async () => {
      const res = await closePayMonthAction({
        month,
        expectedNet: totals.net,
        expectedPeople: totals.people,
        missingKey: missingDaysKey(missingDays),
      });
      setConfirm(null);
      if (res.ok) {
        toast.success(`${mo} 月薪資已鎖定`);
        router.refresh();
      } else toast.error(res.error);
    });
  }

  function doReopen() {
    startTransition(async () => {
      const res = await reopenPayMonthAction({ month, reason });
      if (res.ok) {
        setConfirm(null);
        toast.success(`${mo} 月已重新開啟，改完記得再鎖一次`);
        router.refresh();
      } else toast.error(res.error);
    });
  }

  return (
    <div>
      {/* 標題列 */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-wide text-primary md:text-3xl">月結</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            先看過每個人的數字，沒問題就鎖定。鎖定後這個月不會再變，員工也看得到自己的薪資單。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex h-10 items-center rounded-md border border-border bg-white">
            <button type="button" onClick={() => goMonth(-1)} className="flex h-full w-9 items-center justify-center text-muted-foreground hover:text-accent" aria-label="上個月">
              <ChevronLeft className="size-4" />
            </button>
            <span className="min-w-[6.5rem] px-1 text-center text-sm font-medium text-primary">
              {y} 年 {mo} 月
            </span>
            <button
              type="button"
              onClick={() => goMonth(1)}
              disabled={month >= thisMonth}
              className="flex h-full w-9 items-center justify-center text-muted-foreground hover:text-accent disabled:opacity-30"
              aria-label="下個月"
            >
              <ChevronRight className="size-4" />
            </button>
          </div>
          {slips.length > 0 && (
            <ExcelDownloadButton
              label={closed ? "下載 Excel" : "下載試算 Excel"}
              size="default"
              className="h-10"
              onFetch={() => exportPayMonthXlsxAction({ month })}
            />
          )}
        </div>
      </div>

      {/* 這個月的總額 + 狀態 */}
      <section className="mb-6 overflow-hidden rounded-md border border-border bg-card">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5 px-6 py-5">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="text-xs tracking-wider text-muted-foreground">{mo} 月實領合計</span>
              <StatusChip state={state} />
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className={`text-4xl font-semibold tabular-nums md:text-5xl ${closed ? "text-primary" : "text-foreground"}`}>
                {money(totals.net)}
              </span>
              <span className="text-sm text-muted-foreground">元・{totals.people} 人</span>
            </div>
          </div>
          <div className="flex flex-col items-end gap-1.5">
            {closed ? (
              <>
                <p className="text-xs text-muted-foreground">
                  {taipeiStamp(state.closedAt)}
                  {state.closedBy ? ` 由 ${state.closedBy} 鎖定` : " 鎖定"}
                </p>
                {canReopen ? (
                  <button
                    type="button"
                    onClick={() => setConfirm("reopen")}
                    className="inline-flex h-10 items-center gap-1.5 rounded-md border border-border bg-white px-3 text-sm text-foreground transition-colors hover:border-accent hover:text-accent"
                  >
                    <LockOpen className="size-4" /> 重新開啟
                  </button>
                ) : (
                  <p className="text-xs text-muted-foreground">要改的話，請核定人重新開啟</p>
                )}
              </>
            ) : (
              <>
                {state.kind === "reopened" && (
                  <p className="text-xs text-muted-foreground">
                    {taipeiStamp(state.reopenedAt)}
                    {state.reopenedBy ? ` 由 ${state.reopenedBy} 重新開啟` : " 重新開啟"}
                    {state.reason ? `：${state.reason}` : ""}
                  </p>
                )}
                <Button type="button" size="lg" onClick={() => setConfirm("close")} disabled={!canClose || isPending} className="gap-1.5">
                  <Lock className="size-4" /> 確認鎖定
                </Button>
              </>
            )}
          </div>
        </div>
        {/* 怎麼加出來的 */}
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2 border-t border-divider bg-surface px-6 py-3 text-sm">
          <Term label="本薪" value={formatNTD(totals.base)} />
          <Term op="＋" label="加班費" value={formatNTD(totals.ot)} />
          {hasExtra && <Term op="＋" label="獎金與假日補給" value={formatNTD(totals.extra)} />}
          <Term op="＋" label="加項" value={formatNTD(totals.add)} />
          <Term op="−" label="扣項" value={formatNTD(totals.deduct)} red={totals.deduct > 0} />
          <Term op="−" label="勞健保" value={formatNTD(totals.insurance)} red={totals.insurance > 0} />
        </div>
      </section>

      {/* 結算前檢查 */}
      {!closed && (blockers.length > 0 || warnings.length > 0 || missingTotal > 0) && (
        <section className="mb-6 space-y-2">
          {blockers.map((b) => (
            <div key={b} className="flex items-start gap-2.5 rounded-md border border-border border-l-4 border-l-destructive bg-card px-4 py-2.5 text-sm text-danger-strong">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
              <span>
                <span className="font-medium">還不能鎖定：</span>
                {b}
              </span>
            </div>
          ))}
          {missingTotal > 0 && (
            <div className="flex items-start gap-2.5 rounded-md border border-border border-l-4 border-l-warning bg-card px-4 py-2.5 text-sm text-foreground">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
              <span>
                {new Set(missingDays.map((p) => p.id)).size} 人共 {missingTotal} 天沒有出勤紀錄或還要核對，鎖定時會列出來請你確認。漏登的先到
                <Link href={links.payrollAttendance(month, "month")} className="mx-0.5 text-primary underline underline-offset-4 hover:text-accent">
                  出勤登記
                </Link>
                補。
              </span>
            </div>
          )}
          {warnings.map((w) => (
            <div key={w} className="flex items-start gap-2.5 rounded-md border border-border border-l-4 border-l-warning bg-card px-4 py-2.5 text-sm text-foreground">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
              <span>{w}</span>
            </div>
          ))}
        </section>
      )}
      {!closed && !readOnly && slips.length > 0 && blockers.length === 0 && warnings.length === 0 && missingTotal === 0 && (
        <div className="mb-6 flex items-center gap-2 rounded-md border border-border border-l-4 border-l-success bg-card px-4 py-2.5 text-sm text-foreground">
          <Check className="size-4" strokeWidth={2} /> 資料都齊了。逐一看過每個人的數字，沒問題就可以鎖定。
        </div>
      )}

      {/* 每個人 */}
      {slips.length === 0 ? (
        <div className="rounded-md border border-dashed border-border bg-card px-6 py-12 text-center text-sm text-muted-foreground">
          這個月沒有可以算的人。先到<Link href="/staff?show=no-pay" className="text-primary underline underline-offset-4 hover:text-accent">人員管理</Link>幫每個人設定日薪或月薪。
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border bg-card">
          <table className={`w-full text-sm ${hasExtra ? "min-w-[860px]" : "min-w-[760px]"}`}>
            <thead className="bg-background/60 text-xs text-muted-foreground">
              <tr>
                <th className="px-5 py-2.5 text-left font-medium">姓名</th>
                <th className="px-3 py-2.5 text-left font-medium">出勤</th>
                <th className="px-3 py-2.5 text-right font-medium">本薪</th>
                <th className="px-3 py-2.5 text-right font-medium">加班費</th>
                {hasExtra && <th className="px-3 py-2.5 text-right font-medium">獎金與假日補給</th>}
                <th className="px-3 py-2.5 text-right font-medium">加項</th>
                <th className="px-3 py-2.5 text-right font-medium">扣項</th>
                <th className="px-3 py-2.5 text-right font-medium">勞健保</th>
                <th className="px-5 py-2.5 text-right font-medium">實領</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {companies.flatMap((c) => PAY_GROUPS.map((g) => ({ c, g }))).map(({ c, g }) => {
                const list = c.slips.filter((s) => s.employment_type === g);
                if (list.length === 0) return null;
                // 兩家公司以上:每家第一組的上面多一列公司名稱與小計
                const first =
                  companies.length > 1 && PAY_GROUPS.find((x) => c.slips.some((s) => s.employment_type === x)) === g;
                return (
                  <Fragment key={`${c.company ?? ""}|${g}`}>
                    {first && (
                      <tr className="border-t border-border bg-primary text-primary-foreground">
                        <td colSpan={cols} className="px-5 py-2 text-sm font-semibold">
                          {c.company ?? "沒填公司"}
                          <span className="ml-2 font-normal">
                            {c.slips.length} 人・{money(c.slips.reduce((n, s) => n + s.net_pay, 0))}
                          </span>
                        </td>
                      </tr>
                    )}
                    <tr className="border-t border-border bg-surface">
                      <td colSpan={cols} className="px-5 py-1.5 text-xs font-semibold tracking-wider text-primary">
                        {PAY_GROUP_LABEL[g]}
                        <span className="ml-2 font-normal text-muted-foreground">
                          {list.length} 人・{money(list.reduce((n, s) => n + s.net_pay, 0))}
                        </span>
                      </td>
                    </tr>
                    {list.map((s) => {
                      const isOpen = open === s.user_id;
                      return (
                        <Fragment key={s.user_id}>
                          <tr
                            className="cursor-pointer border-t border-divider transition-colors hover:bg-surface"
                            onClick={() => setOpen(isOpen ? null : s.user_id)}
                          >
                            <td className="px-5 py-3">
                              <button type="button" className="text-left font-medium text-primary" aria-expanded={isOpen}>
                                {s.name}
                              </button>
                              {s.flags.length > 0 && <span className="ml-2 inline-block size-1.5 rounded-full bg-warning align-middle" title="有要留意的地方" />}
                            </td>
                            <td className="px-3 py-3 text-foreground">
                              {formatDays(s.days)} 天
                              {s.ot_hours > 0 && <span className="ml-1.5 text-xs text-muted-foreground">加班 {formatDays(s.ot_hours)}h</span>}
                              {(s.comp_hours ?? 0) > 0 && (
                                <span className="ml-1.5 text-xs text-muted-foreground">補休 {formatDays(s.comp_hours ?? 0)}h</span>
                              )}
                            </td>
                            <td className="px-3 py-3 text-right tabular-nums">{formatNTD(s.base_pay)}</td>
                            <Money value={s.ot_pay} />
                            {hasExtra && <Money value={s.extra_total ?? 0} />}
                            <Money value={s.add_total} />
                            <Money value={s.deduct_total} minus />
                            <Money value={s.insurance.total} minus />
                            <td className={`px-5 py-3 text-right text-lg font-semibold tabular-nums ${s.net_pay < 0 ? RED : "text-primary"}`}>
                              {money(s.net_pay)}
                            </td>
                            <td className="pr-3 text-faint">
                              <ChevronDown className={`size-4 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="border-t border-divider bg-surface">
                              <td colSpan={cols} className="px-5 py-4">
                                <SlipDetail slip={s} month={month} formula={formula} editable={!closed} />
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {formula && slips.length > 0 && (
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          {newPay
            ? `日薪人員的加班費：（正常工資＋回報獎金的每日平均）÷ ${formula.dailyHours}，前 2 小時 × 4/3、之後 × 5/3。月薪人員的加班${formula.newPay?.monthly_ot_payable ? "看出勤登記選換補休還是給加班費" : "一律換補休"}。點任何一列看算式。`
            : `加班費＝無條件進位（日薪 ÷ ${formula.dailyHours} ÷ ${formula.otDivisor} × ${formula.otMultiplier} × 加班小時）。月薪人員整月照底薪，請假扣款記在加減項。點任何一列看算式。`}
        </p>
      )}

      {confirm === "close" && (
        <Modal
          title={`鎖定 ${y} 年 ${mo} 月薪資`}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <span />
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => setConfirm(null)} className="border-border">
                  再看一下
                </Button>
                <Button type="button" onClick={doClose} disabled={isPending || (missingTotal > 0 && !missingOk)}>
                  {isPending ? "鎖定中…" : "確認鎖定"}
                </Button>
              </div>
            </>
          }
        >
          <div className="space-y-3 text-sm leading-relaxed text-foreground">
            <p>
              共 <span className="font-semibold text-primary">{totals.people} 人</span>，實領合計{" "}
              <span className="text-lg font-semibold tabular-nums text-primary">{money(totals.net)}</span> 元。
            </p>
            <p>鎖定之後：</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>{mo} 月的出勤登記和當月加減項不能再改。</li>
              <li>之後調薪、改每月固定項目或勞健保，都不會動到 {mo} 月的數字。</li>
              <li>發現錯誤要請核定人「重新開啟」，改完再鎖一次。</li>
            </ul>
            {missingTotal > 0 && (
              <div className="rounded-md border border-border border-l-4 border-l-warning bg-card px-3 py-2.5">
                <p className="font-medium">這些日子沒有出勤紀錄，或還要核對</p>
                <ul className="mt-1.5 max-h-52 space-y-1 overflow-y-auto pr-1">
                  {missingDays.map((p) => (
                    <li key={`${p.id}|${p.why ?? ""}`} className="flex gap-3">
                      <span className="w-20 shrink-0 truncate">{p.name}</span>
                      <span className="min-w-0 flex-1 text-muted-foreground tabular-nums">
                        {p.why ?? "沒有紀錄"}：{dayRanges(p.dates)}
                      </span>
                    </li>
                  ))}
                </ul>
                <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-2.5 border-t border-divider pt-2">
                  <input
                    type="checkbox"
                    checked={missingOk}
                    onChange={(e) => setMissingOk(e.target.checked)}
                    className="size-5 shrink-0 accent-primary"
                  />
                  我看過了，這些日子照現在的算
                </label>
              </div>
            )}
            {warnings.length > 0 && (
              <p className="rounded-md border border-border border-l-4 border-l-warning bg-card px-3 py-2 text-foreground">
                還有 {warnings.length} 件提醒沒處理（見頁面上方黃色的部分），確定不用改再鎖。
              </p>
            )}
          </div>
        </Modal>
      )}

      {confirm === "reopen" && (
        <Modal
          title={`重新開啟 ${y} 年 ${mo} 月`}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <span />
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => setConfirm(null)} className="border-border">
                  取消
                </Button>
                <Button type="button" onClick={doReopen} disabled={isPending || reason.trim() === ""}>
                  {isPending ? "處理中…" : "重新開啟"}
                </Button>
              </div>
            </>
          }
        >
          <div className="space-y-3 text-sm leading-relaxed text-foreground">
            <p>
              重新開啟後，{mo} 月的出勤和加減項可以再改，畫面上的數字會變回即時試算（照現在的薪制、固定項目和勞健保重算）。
            </p>
            <div>
              <label htmlFor="reopen-reason" className="font-medium">
                原因
              </label>
              <Input
                id="reopen-reason"
                value={reason}
                maxLength={200}
                onChange={(e) => setReason(e.target.value)}
                placeholder="例：漏登 5 號的加班"
                className="mt-1 h-11"
              />
            </div>
            <p>
              這次鎖定的結果（{totals.people} 人、{money(totals.net)} 元）會留在操作紀錄裡。如果薪水已經發了，改完記得核對差額。
            </p>
          </div>
        </Modal>
      )}
    </div>
  );
}

function StatusChip({ state }: { state: CloseState }) {
  if (state.kind === "closed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-success-line bg-success-soft px-2 py-px text-[11px] font-medium text-success-strong">
        <Lock className="size-3" strokeWidth={2} /> 已鎖定
      </span>
    );
  }
  return (
    <span className="rounded-full border border-border bg-background px-2 py-px text-[11px] font-medium text-muted-foreground">
      {state.kind === "reopened" ? "重新開啟・試算中" : "試算中"}
    </span>
  );
}

function Term({ op, label, value, red }: { op?: string; label: string; value: string; red?: boolean }) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      {op && <span className="text-faint">{op}</span>}
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={`font-medium tabular-nums ${red ? RED : "text-foreground"}`}>{value}</span>
    </span>
  );
}

function Money({ value, minus = false }: { value: number; minus?: boolean }) {
  if (value === 0) return <td className="px-3 py-3 text-right text-faint">—</td>;
  return (
    <td className={`px-3 py-3 text-right tabular-nums ${minus ? RED : ""}`}>
      {minus ? "−" : ""}
      {formatNTD(value)}
    </td>
  );
}

/** 展開的那一張:這個人的錢怎麼算出來的 */
function SlipDetail({
  slip,
  month,
  formula,
  editable,
}: {
  slip: Slip;
  month: string;
  formula: PayFormula | null;
  editable: boolean;
}) {
  const adds = slip.lines.filter((l) => l.kind === "add");
  const deducts = slip.lines.filter((l) => l.kind === "deduct");
  const ins = slip.insurance;
  const x = slip.extra;
  const newMonthly = slip.employment_type === "monthly" && !!formula?.newPay && isNewPayMonth(formula.newPay, month);
  return (
    <div>
      <div className="grid grid-cols-1 gap-x-10 gap-y-5 md:grid-cols-2">
        <div>
          <h4 className="mb-1.5 text-xs font-semibold tracking-wider text-muted-foreground">應發</h4>
          <ul className="divide-y divide-divider">
            <Row label="本薪" hint={slip.employment_type === "monthly" ? `${describeBase(slip)}・出勤 ${formatDays(slip.days)} 天` : describeBase(slip)} amount={slip.base_pay} />
            {(slip.ot_pay > 0 || slip.ot_hours > 0) && (
              <Row
                label="加班費"
                hint={
                  slip.employment_type === "monthly" && formula && !newMonthly
                    ? `${formatDays(slip.ot_hours)} 小時・日薪以月薪 ÷ ${formula.monthlyDivisorDays} 計`
                    : `${formatDays(slip.ot_hours)} 小時`
                }
                amount={slip.ot_pay}
              />
            )}
            {(slip.comp_hours ?? 0) > 0 && (
              <Row label="加班換補休" hint={`${formatDays(slip.comp_hours ?? 0)} 小時，不算加班費`} amount={0} />
            )}
            {x && (
              <>
                {(x.perf || x.perf_pay > 0) && <Row label="績效獎金" hint={perfHint(x)} amount={x.perf_pay} />}
                <Row label="回報獎金" hint={`合格 ${x.report_days} 天${x.report_rate ? ` × ${formatNTD(x.report_rate)}` : ""}`} amount={x.report_pay} />
                <Row label="假日工資補差額" hint={`應付 ${formatNTD(x.due)}，日薪已含 ${formatNTD(x.quota_total)}`} amount={x.topup} />
              </>
            )}
            {adds.map((l, i) => (
              <Row key={`a${i}`} label={l.name} hint={[l.scope === "recurring" ? "每月固定" : null, l.note].filter(Boolean).join("・")} amount={l.amount} />
            ))}
            <Row label="應發合計" amount={slip.gross} strong />
          </ul>
        </div>
        <div>
          <h4 className="mb-1.5 text-xs font-semibold tracking-wider text-muted-foreground">應扣</h4>
          <ul className="divide-y divide-divider">
            {deducts.map((l, i) => (
              <Row key={`d${i}`} label={l.name} hint={[l.scope === "recurring" ? "每月固定" : null, l.note].filter(Boolean).join("・")} amount={-l.amount} />
            ))}
            {ins.source === "grade" ? (
              <>
                <Row label="勞保" hint={`投保 ${formatNTD(ins.insuredSalary)}`} amount={-ins.labor} />
                <Row label="健保" hint={ins.dependents > 0 ? `本人＋眷屬 ${ins.dependents} 人` : "本人"} amount={-ins.health} />
              </>
            ) : (
              <Row
                label="勞健保"
                hint={ins.source === "fixed" ? "直接指定金額" : ins.source === "none" ? "不在公司投保" : "還沒設定"}
                amount={-ins.total}
              />
            )}
            <Row label="應扣合計" amount={-(slip.deduct_total + ins.total)} strong />
          </ul>
        </div>
      </div>

      {x && (
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{holidayPayLines(slip.rate, x).join("。")}。</p>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        <div className="space-y-1 text-xs text-warning-strong">
          {slip.flags.map((f) => (
            <p key={f} className="flex items-center gap-1.5">
              <AlertTriangle className="size-3.5" strokeWidth={1.75} /> {SLIP_FLAG_LABEL[f]}
            </p>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {editable && (
            <span className="flex gap-4 text-xs">
              <Link href={links.payrollAttendance(month, "month")} className="text-primary underline-offset-4 hover:text-accent hover:underline">
                改出勤
              </Link>
              <Link href={links.payrollItems(month)} className="text-primary underline-offset-4 hover:text-accent hover:underline">
                改加減項
              </Link>
            </span>
          )}
          <span className="inline-flex items-baseline gap-2">
            <span className="text-xs text-muted-foreground">實領</span>
            <span className={`text-2xl font-semibold tabular-nums ${slip.net_pay < 0 ? RED : "text-primary"}`}>
              {money(slip.net_pay)}
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}

function Row({ label, hint, amount, strong = false }: { label: string; hint?: string; amount: number; strong?: boolean }) {
  return (
    <li className="flex items-baseline justify-between gap-4 py-1.5">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className={`text-sm ${strong ? "font-semibold text-primary" : "text-foreground"}`}>{label}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </span>
      <span className={`shrink-0 text-sm tabular-nums ${strong ? "font-semibold" : ""} ${amount < 0 ? RED : strong ? "text-primary" : "text-foreground"}`}>
        {amount === 0 && !strong ? <span className="text-faint">—</span> : money(amount)}
      </span>
    </li>
  );
}

/** 同一個月的日期縮成「1–4、7–11、25 日」 */
function dayRanges(dates: string[]): string {
  const runs: [number, number][] = [];
  for (const day of dates.map((d) => Number(d.slice(8))).sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last && day === last[1] + 1) last[1] = day;
    else runs.push([day, day]);
  }
  return `${runs.map(([a, b]) => (a === b ? a : b === a + 1 ? `${a}、${b}` : `${a}–${b}`)).join("、")} 日`;
}
