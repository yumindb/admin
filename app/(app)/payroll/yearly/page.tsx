import Link from "next/link";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { PrintButton } from "@/components/print-button";
import { todayLocalDate } from "@/lib/daily-log";
import { links } from "@/lib/links";
import { shiftMonth } from "@/lib/payroll/pay-items";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { addTotals, buildYear, insuranceOf, type MonthState, type YearBy, type YearMonth, type YearRow, type YearTotals } from "@/lib/payroll/year";
import { loadYear } from "@/lib/payroll/year-data";
import { requirePage } from "@/lib/perms/page";
import { createServiceClient } from "@/lib/supabase/server";
import { Empty } from "../../requests/ui";
import { parseYear } from "./params";

export const dynamic = "force-dynamic";

/**
 * 年度薪資總表:一家公司一張表,12 個月的應發和全年合計(申報、對帳用)。
 * 看得到的人:核定人、登記的會計與協理(payroll.totals)。資料用 service role 讀,權限先由 requirePage 擋。
 */
export default async function YearlyPage({ searchParams }: { searchParams: Promise<{ year?: string; by?: string }> }) {
  const { perms } = await requirePage("/payroll/yearly");
  const today = todayLocalDate();
  const thisYear = Number(today.slice(0, 4));
  const { year, by } = parseYear(await searchParams, thisYear);
  const [{ months }, settings] = await Promise.all([loadYear(year, by, today), loadPayrollSettings(createServiceClient())]);
  const groups = buildYear(months);
  const all = groups.flatMap((g) => g.rows);
  const canOpen = perms.has("payroll.money");
  const payday = settings.payday.day_of_month;
  const hasTrial = months.some((m) => m.state === "trial");

  return (
    <div className="mx-auto max-w-7xl">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">年度薪資總表</h1>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <YearStepper year={year} by={by} last={thisYear + 1} />
          {all.length > 0 && (
            <>
              <a
                href={`/payroll/yearly/csv?year=${year}&by=${by}`}
                className="inline-flex h-11 items-center gap-1.5 rounded-md border border-border bg-card px-4 text-sm text-foreground hover:border-copper hover:text-accent"
              >
                <Download className="size-4" strokeWidth={1.75} /> 下載
              </a>
              <PrintButton />
            </>
          )}
        </div>
      </header>

      <nav className="mb-6 flex gap-1 border-b border-border print:hidden" aria-label="怎麼算一年">
        {(["paid", "work"] as const).map((b) => (
          <Link
            key={b}
            href={links.payrollYearly(year, b)}
            aria-current={b === by ? "page" : undefined}
            className={`inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-4 text-sm ${
              b === by ? "border-accent font-semibold text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {b === "paid" ? "依發薪日（申報用）" : "依工作月份"}
          </Link>
        ))}
      </nav>

      {all.length === 0 ? (
        <Empty title={`${year} 年還沒有薪資資料`} text="月結鎖定之後會出現在這裡" />
      ) : (
        <div className="space-y-8">
          {groups.map((g) => (
            <section key={g.company ?? "none"}>
              <h2 className="mb-3 text-lg font-semibold text-primary">
                {g.company ?? "沒填公司"}
                <span className="ml-2 text-sm font-normal tabular-nums text-muted-foreground">{g.rows.length} 人</span>
              </h2>
              <YearTable months={months} rows={g.rows} payday={payday} canOpen={canOpen} />
            </section>
          ))}
          {groups.length > 1 && (
            <section>
              <h2 className="mb-3 text-lg font-semibold text-primary">全部公司合計</h2>
              <YearTable months={months} rows={[]} sum={all} payday={payday} canOpen={false} />
            </section>
          )}
          {hasTrial && <p className="text-sm text-muted-foreground">試算的月份還沒鎖定，數字會跟著出勤和加減項變。</p>}
        </div>
      )}
    </div>
  );
}

function YearStepper({ year, by, last }: { year: number; by: YearBy; last: number }) {
  const arrow = "flex h-full w-11 items-center justify-center text-muted-foreground";
  return (
    <nav aria-label="選年份" className="inline-flex h-11 items-center rounded-md border border-border bg-card">
      <Link href={links.payrollYearly(year - 1, by)} aria-label="前一年" className={`${arrow} hover:text-accent`}>
        <ChevronLeft className="size-4" />
      </Link>
      <span className="px-1 text-center text-sm font-medium tabular-nums text-primary">
        {year} 年（民國 {year - 1911} 年）
      </span>
      {year < last ? (
        <Link href={links.payrollYearly(year + 1, by)} aria-label="後一年" className={`${arrow} hover:text-accent`}>
          <ChevronRight className="size-4" />
        </Link>
      ) : (
        <span aria-hidden className={`${arrow} opacity-30`}>
          <ChevronRight className="size-4" />
        </span>
      )}
    </nav>
  );
}

const STATE_TEXT: Record<MonthState, string | null> = {
  closed: null,
  trial: "試算",
  empty: "沒有資料",
  later: null,
  skipped: "還沒結算",
};
const money = (n: number) => (n < 0 ? `−${(-n).toLocaleString("zh-TW")}` : n.toLocaleString("zh-TW"));

const TOTAL_COLS: { label: string; of: (t: YearTotals) => number; strong?: boolean }[] = [
  { label: "全年應發", of: (t) => t.gross, strong: true },
  { label: "其中加班費", of: (t) => t.ot },
  { label: "勞健保自付", of: insuranceOf },
  { label: "勞退自提", of: (t) => t.pension },
  { label: "其他扣項", of: (t) => t.deduct },
  { label: "全年實領", of: (t) => t.net, strong: true },
];

function YearTable({
  months,
  rows,
  sum = rows,
  payday,
  canOpen,
}: {
  months: readonly YearMonth[];
  rows: readonly YearRow[];
  /** 合計那一列加哪些人;沒給 = 上面列出來的 */
  sum?: readonly YearRow[];
  payday: number;
  /** 看得到薪資金額的人,點月份那一格可以開那張薪資單 */
  canOpen: boolean;
}) {
  const cell = "whitespace-nowrap px-2 py-2.5 text-right tabular-nums";
  const sticky = "sticky left-0 z-10 whitespace-nowrap px-4 text-left print:static";
  const totals = addTotals(sum.map((r) => r.t));
  return (
    <div className="overflow-x-auto rounded-md border border-border bg-card print:overflow-visible">
      <table className="w-full text-sm print:text-[9px]">
        <thead className="bg-surface text-muted-foreground">
          <tr className="align-bottom">
            <th className={`${sticky} bg-surface py-2.5 font-medium`}>姓名</th>
            {months.map((m) => (
              <th key={m.month} className="whitespace-nowrap px-2 py-2.5 text-right font-medium">
                {Number(m.month.slice(5))} 月
                <span className="block text-xs font-normal tabular-nums">
                  {Number(shiftMonth(m.month, 1).slice(5))}/{payday} 發
                </span>
                {STATE_TEXT[m.state] && <span className="block text-xs font-normal text-warning-strong">{STATE_TEXT[m.state]}</span>}
              </th>
            ))}
            {TOTAL_COLS.map((c, i) => (
              <th key={c.label} className={`whitespace-nowrap px-2 py-2.5 text-right font-medium ${i === 0 ? "border-l border-border" : ""}`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-divider">
          {rows.map((r) => (
            <tr key={r.id}>
              <th scope="row" className={`${sticky} bg-card py-2.5 font-medium text-primary`}>
                {r.name}
                <span className="ml-1.5 text-xs font-normal text-muted-foreground">{r.type === "daily" ? "日薪" : "月薪"}</span>
              </th>
              {r.gross.map((v, i) => (
                <td key={months[i].month} className={cell}>
                  {v === null ? (
                    <span className="text-faint">—</span>
                  ) : canOpen ? (
                    <Link href={links.payrollSlips(months[i].month, r.id)} className="underline-offset-4 hover:text-accent hover:underline">
                      {money(v)}
                    </Link>
                  ) : (
                    money(v)
                  )}
                </td>
              ))}
              {TOTAL_COLS.map((c, i) => (
                <td key={c.label} className={`${cell} ${i === 0 ? "border-l border-border" : ""} ${c.strong ? "font-semibold text-primary" : ""}`}>
                  {money(c.of(r.t))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t border-border bg-surface font-semibold text-primary">
          <tr>
            <th scope="row" className={`${sticky} bg-surface py-2.5`}>
              合計 {sum.length} 人
            </th>
            {months.map((m, i) => (
              <td key={m.month} className={cell}>
                {sum.some((r) => r.gross[i] !== null) ? money(sum.reduce((t, r) => t + (r.gross[i] ?? 0), 0)) : <span className="text-faint">—</span>}
              </td>
            ))}
            {TOTAL_COLS.map((c, i) => (
              <td key={c.label} className={`${cell} ${i === 0 ? "border-l border-border" : ""}`}>
                {money(c.of(totals))}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
