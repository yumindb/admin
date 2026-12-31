import { ChevronDown } from "lucide-react";
import { formatDays } from "@/lib/payroll/attendance-days";
import { describeBase, holidayPayLines, perfHint, type Slip } from "@/lib/payroll/month-close";
import type { PerfInfo } from "@/lib/payroll/new-pay";
import { formatNTD } from "@/lib/payroll/pay-profiles";
import type { MyAttendanceDay } from "@/lib/payroll/payslip-data";

/**
 * 員工看的那一張薪資單。資料是月結鎖定時的快照(Slip),只負責畫。
 *
 * 跟會計月結頁展開的那一張(close-board.tsx 的 SlipDetail)同一套數字,但:
 *   - 不顯示給會計看的提醒(勞健保沒設定、月薪加班的算法…)
 *   - 沒有「改出勤／改加減項」的連結
 *   - 手機優先:上下排(應發 → 應扣 → 實領),最後是可以展開的出勤明細,讓本人對天數
 *
 * 2027 新制的日薪人員(slip.extra)照 Phil 的版本:先寫「你的日薪 × 上班幾天」,獎金與補給沒有的也列出來、
 * 寫明為什麼沒有;正常工資與定額假日工資怎麼拆放最下面小字。
 */
export function PayslipView({
  month,
  slip,
  closedAt,
  attendance,
}: {
  month: string;
  slip: Slip;
  closedAt: string;
  attendance: MyAttendanceDay[];
}) {
  const [y, m] = month.split("-").map(Number);
  const adds = slip.lines.filter((l) => l.kind === "add");
  const deducts = slip.lines.filter((l) => l.kind === "deduct");
  const ins = slip.insurance;
  const x = slip.extra;
  const deductTotal = slip.deduct_total + ins.total;
  const showInsurance = ins.total > 0 || ins.source === "grade";

  return (
    <article className="overflow-hidden rounded-md border border-border bg-surface">
      {/* 表頭:哪個月、實領 */}
      <div className="border-t-2 border-copper px-5 pt-5 pb-4 md:px-6">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-lg font-semibold">
            {y} 年 {m} 月薪資
          </h2>
          <span className="text-xs text-muted-foreground">會計 {taipeiDate(closedAt)} 結算</span>
        </div>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {slip.name}・{slip.employment_type === "monthly" ? "月薪" : "日薪"}
          {slip.employment_type === "daily" ? `・出勤 ${formatDays(slip.days)} 天` : ""}
          {slip.ot_hours > 0 ? `・加班 ${formatDays(slip.ot_hours)} 小時` : ""}
          {(slip.comp_hours ?? 0) > 0 ? `・補休 ${formatDays(slip.comp_hours ?? 0)} 小時` : ""}
        </p>
        <div className="mt-4 flex items-baseline gap-3">
          <span className="text-sm text-muted-foreground">實領</span>
          <span
            className={`text-4xl font-semibold tabular-nums ${slip.net_pay < 0 ? "text-destructive" : "text-primary"}`}
          >
            {money(slip.net_pay)}
          </span>
          <span className="text-sm text-muted-foreground">元</span>
        </div>
      </div>

      <div className="space-y-6 border-t border-border px-5 py-5 md:px-6 lg:grid lg:grid-cols-2 lg:gap-x-12 lg:gap-y-6 lg:space-y-0">
        <Section title="應發">
          <Row label={x ? "你的日薪" : "本薪"} hint={describeBase(slip)} amount={slip.base_pay} />
          {(x || slip.ot_pay > 0 || slip.ot_hours > 0) && (
            <Row label="加班費" hint={slip.ot_hours > 0 ? `${formatDays(slip.ot_hours)} 小時` : "這個月沒有加班"} amount={slip.ot_pay} />
          )}
          {(slip.comp_hours ?? 0) > 0 && (
            <Row label="加班換補休" hint={`${formatDays(slip.comp_hours ?? 0)} 小時，不算加班費`} amount={0} />
          )}
          {x && (
            <>
              <Row label="績效獎金" hint={perfHint(x)} amount={x.perf_pay} />
              <Row
                label="回報獎金"
                hint={`合格 ${x.report_days} 天${x.report_rate ? ` × ${formatNTD(x.report_rate)}` : ""}`}
                amount={x.report_pay}
              />
              <Row
                label="國定假日、休息日補給"
                hint={x.topup > 0 ? "日薪裡的假日工資不夠，公司補給你" : "日薪裡的假日工資夠付，不用補"}
                amount={x.topup}
              />
            </>
          )}
          {adds.map((l, i) => (
            <Row key={`a${i}`} label={l.name} hint={lineHint(l)} amount={l.amount} />
          ))}
          <Row label="應發合計" amount={slip.gross} strong />
        </Section>

        <Section title="應扣">
          {deducts.map((l, i) => (
            <Row key={`d${i}`} label={l.name} hint={lineHint(l)} amount={-l.amount} />
          ))}
          {showInsurance &&
            (ins.source === "grade" ? (
              <>
                <Row label="勞保" hint={`投保薪資 ${formatNTD(ins.insuredSalary)}`} amount={-ins.labor} />
                <Row
                  label="健保"
                  hint={ins.dependents > 0 ? `本人＋眷屬 ${ins.dependents} 人` : "本人"}
                  amount={-ins.health}
                />
              </>
            ) : (
              <Row label="勞健保" amount={-ins.total} />
            ))}
          {deducts.length === 0 && !showInsurance ? (
            <li className="py-2 text-sm text-muted-foreground">這個月沒有扣款</li>
          ) : (
            <Row label="應扣合計" amount={-deductTotal} strong />
          )}
        </Section>

        <div className="flex items-baseline justify-between gap-4 rounded-md bg-secondary px-4 py-3 lg:col-span-2">
          <span className="text-sm text-secondary-foreground">
            應發 {money(slip.gross)} − 應扣 {money(deductTotal)}
          </span>
          <span className="shrink-0 font-semibold tabular-nums text-primary">實領 {money(slip.net_pay)}</span>
        </div>
      </div>

      {x && (
        <div className="space-y-2 border-t border-border px-5 py-4 md:px-6">
          {x.progress && x.progress.status !== "none" && (
            <p className="text-sm font-medium text-primary">{progressText(x.progress, Number(month.slice(5)))}</p>
          )}
          <p className="text-xs leading-relaxed text-muted-foreground">工資明細：{holidayPayLines(slip.rate, x).join("。")}。</p>
        </div>
      )}

      {attendance.length > 0 && <AttendanceList month={month} days={attendance} showReported={!!x} />}

      <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground md:px-6">
        數字有疑問，直接問會計。這張是結算當下存下來的，之後調薪或改設定都不會變動。
      </p>
    </article>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold tracking-wider text-muted-foreground">{title}</h3>
      <ul className="divide-y divide-divider">{children}</ul>
    </section>
  );
}

function Row({ label, hint, amount, strong = false }: { label: string; hint?: string; amount: number; strong?: boolean }) {
  return (
    <li className="flex items-baseline justify-between gap-4 py-2">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className={`text-sm ${strong ? "font-semibold text-primary" : "text-foreground"}`}>{label}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </span>
      <span
        className={`shrink-0 text-sm tabular-nums ${strong ? "font-semibold" : ""} ${
          amount < 0 ? "text-destructive" : strong ? "text-primary" : "text-foreground"
        }`}
      >
        {amount === 0 && !strong ? <span className="text-faint">—</span> : money(amount)}
      </span>
    </li>
  );
}

/** 這個月每一天的出勤登記,收起來;點開對天數 */
function AttendanceList({ month, days, showReported }: { month: string; days: MyAttendanceDay[]; showReported: boolean }) {
  const worked = days.reduce((s, d) => s + d.days, 0);
  const ot = days.reduce((s, d) => s + d.ot_hours, 0);
  return (
    <details className="group border-t border-border">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-5 py-3 text-sm hover:bg-surface-hover md:px-6 [&::-webkit-details-marker]:hidden">
        <span>
          <span className="font-medium text-primary">{Number(month.slice(5))} 月出勤明細</span>
          <span className="ml-2 text-muted-foreground">
            {formatDays(worked)} 天{ot > 0 ? `・加班 ${formatDays(ot)} 小時` : ""}
          </span>
        </span>
        <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" strokeWidth={1.75} />
      </summary>
      <ul className="divide-y divide-divider border-t border-divider px-5 md:px-6 lg:columns-2 lg:gap-12">
        {days.map((d) => (
          <li key={d.work_date} className="flex items-baseline gap-3 py-2 text-sm">
            <span className="w-[5.5rem] shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">{dayLabel(d.work_date)}</span>
            <span className={`w-10 shrink-0 ${d.days === 0 ? "text-muted-foreground" : "text-foreground"}`}>
              {d.days === 1 ? "全天" : d.days === 0.5 ? "半天" : d.days === 0 ? "沒來" : `${formatDays(d.days)} 天`}
            </span>
            <span className="min-w-0 flex-1 text-muted-foreground">
              {[d.sites.join("・"), d.note].filter(Boolean).join("　")}
            </span>
            {showReported && d.reported && <span className="shrink-0 text-xs text-success-strong">回報合格</span>}
            {d.ot_hours > 0 && (
              <span className="shrink-0 text-xs tabular-nums text-accent">加班 {formatDays(d.ot_hours)}h</span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function lineHint(l: Slip["lines"][number]): string | undefined {
  const parts = [l.scope === "recurring" ? "每月固定" : null, l.note].filter(Boolean);
  return parts.length ? parts.join("・") : undefined;
}

/** 這一季績效獎金的進度(天數累計到這個月底) */
function progressText(p: PerfInfo, month: number): string {
  const head = `${p.label}績效獎金：`;
  if (p.status === "newcomer") return `${head}做滿一整季後開始算`;
  if (!(p.std > 0)) return `${head}標準天數還沒公布`;
  const left = p.std - p.days;
  const sofar = `標準 ${formatDays(p.std)} 天，到 ${month} 月底上班 ${formatDays(p.days)} 天`;
  if (p.absent) return `${head}${sofar}，有曠職，這一季沒有`;
  return `${head}${sofar}，${left > 0 ? `還差 ${formatDays(left)} 天` : "已達標"}`;
}

/** 金額:負的用全形減號(−1,654) */
function money(n: number): string {
  return n < 0 ? `−${formatNTD(-n)}` : formatNTD(n);
}

const WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"];

/** 2026-11-03 → 11/3（二） */
function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${m}/${d}（${WEEKDAY[w]}）`;
}

/** ISO → 台北日期 12/3 */
function taipeiDate(iso: string): string {
  const s = new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
  const [, m, d] = s.split("-").map(Number);
  return `${m}/${d}`;
}
