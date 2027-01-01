import { ChevronDown } from "lucide-react";
import { formatDays } from "@/lib/payroll/attendance-days";
import { describeBase, perfHint, wageDetailText, type Slip } from "@/lib/payroll/month-close";
import type { PerfInfo } from "@/lib/payroll/new-pay";
import { formatNTD } from "@/lib/payroll/pay-profiles";
import type { MyAttendanceDay } from "@/lib/payroll/payslip-data";

/**
 * 一個人一個月的薪資單。員工的「我的薪資單」和會計的「薪資單」是同一張,只負責畫。
 *
 * 兩種版面,都照 Phil 2026-12 定的:
 *   日薪 — 薪水條,一欄由上往下:你的日薪 × 上班幾天 → 加班費、獎金、加項 → 合計 → 勞健保、扣項 → 實際領到。
 *          正常工資與定額假日工資怎麼拆,只放在最下面的工資明細。
 *   月薪 — 上面先寫實領,下面分應發、應扣兩欄。
 *
 * closedAt = null 是還沒鎖定的預覽(只有會計那一頁會這樣用,員工看不到)。
 */
export function PayslipView({
  month,
  slip,
  closedAt,
  payday,
  attendance,
}: {
  month: string;
  slip: Slip;
  closedAt: string | null;
  /** 次月幾號入帳 */
  payday: number;
  attendance: MyAttendanceDay[];
}) {
  return (
    <article className="overflow-hidden rounded-md border border-border border-t-2 border-t-copper bg-card">
      {slip.employment_type === "daily" ? (
        <WorkerSlip month={month} slip={slip} status={closedAt ? `次月 ${payday} 日入帳` : "預覽"} />
      ) : (
        <MonthlySlip month={month} slip={slip} status={closedAt ? `${taipeiDate(closedAt)} 結算` : "預覽"} />
      )}
      {attendance.length > 0 && <AttendanceList month={month} days={attendance} showReported={!!slip.extra} />}
    </article>
  );
}

/** 日薪的薪水條 */
function WorkerSlip({ month, slip, status }: { month: string; slip: Slip; status: string }) {
  const [y, m] = month.split("-").map(Number);
  const adds = slip.lines.filter((l) => l.kind === "add");
  const deducts = slip.lines.filter((l) => l.kind === "deduct");
  const x = slip.extra;
  const rates =
    slip.rate_rows.length > 1
      ? slip.rate_rows.map((r) => `${formatNTD(r.rate)} 元 × ${formatDays(r.days)} 天`).join("＋")
      : `${formatNTD(slip.rate)} 元 × 上班 ${formatDays(slip.days)} 天`;

  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 py-4 md:px-6">
        <h2 className="text-lg font-semibold">
          {slip.name}　{y - 1911} 年 {m} 月薪水
        </h2>
        <span className="text-sm text-muted-foreground">{[slip.company, status].filter(Boolean).join("・")}</span>
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 bg-secondary px-5 py-4 text-lg text-primary print:[print-color-adjust:exact] md:px-6">
        <span>你的日薪</span>
        <span className="font-semibold tabular-nums">{rates}</span>
        <span className="font-semibold tabular-nums max-sm:ml-auto">{formatNTD(slip.base_pay)} 元</span>
      </div>

      <ul className="divide-y divide-divider px-5 py-2 md:px-6">
        <WorkerRow sign="＋" label="加班費" hint={`${formatDays(slip.ot_hours)} 小時`} amount={slip.ot_pay} />
        {x && (
          <>
            <WorkerRow sign="＋" label="績效獎金" hint={perfHint(x)} amount={x.perf_pay} />
            <WorkerRow
              sign="＋"
              label="回報獎金"
              hint={`合格 ${formatDays(x.report_days)} 天${x.report_rate ? ` × ${formatNTD(x.report_rate)} 元` : ""}`}
              amount={x.report_pay}
            />
            <WorkerRow
              sign="＋"
              label="國定假日、休息日補給"
              hint={x.topup > 0 ? "日薪裡的假日工資不夠，公司補給你" : "這個月不用補"}
              amount={x.topup}
            />
          </>
        )}
        {adds.map((l, i) => (
          <WorkerRow key={`a${i}`} sign="＋" label={l.name} hint={l.note} amount={l.amount} />
        ))}
        <li className="flex items-baseline justify-between gap-4 py-2.5 font-semibold text-primary">
          <span>合計</span>
          <span className="tabular-nums">{formatNTD(slip.gross)} 元</span>
        </li>
        <WorkerRow sign="－" label="勞健保" hint="你自己負擔的部分" amount={slip.insurance.total} />
        {deducts.map((l, i) => (
          <WorkerRow key={`d${i}`} sign="－" label={l.name} hint={l.note} amount={l.amount} />
        ))}
      </ul>

      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 bg-primary px-5 py-4 text-lg text-primary-foreground print:[print-color-adjust:exact] md:px-6">
        <span>實際領到</span>
        <span className="text-3xl font-semibold tabular-nums">{money(slip.net_pay)} 元</span>
      </div>

      {x && (
        <div className="space-y-2 px-5 py-4 md:px-6">
          {x.progress && x.progress.status !== "none" && (
            <p className="font-medium text-primary">{progressText(x.progress, Number(month.slice(5)))}</p>
          )}
          <p className="text-sm leading-relaxed text-muted-foreground">工資明細：{wageDetailText(slip.rate, x)}</p>
        </div>
      )}
    </>
  );
}

/** 薪水條的一行;沒有金額的畫一橫,不寫 0 元 */
function WorkerRow({ sign, label, hint, amount }: { sign: "＋" | "－"; label: string; hint?: string | null; amount: number }) {
  return (
    <li className="flex items-baseline justify-between gap-4 py-2.5">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
        <span>
          {sign} {label}
        </span>
        {hint && <span className="text-sm text-muted-foreground">{hint}</span>}
      </span>
      <span className="shrink-0 tabular-nums">
        {amount === 0 ? <span className="text-faint">—</span> : `${formatNTD(amount)} 元`}
      </span>
    </li>
  );
}

/** 月薪的薪資單 */
function MonthlySlip({ month, slip, status }: { month: string; slip: Slip; status: string }) {
  const [y, m] = month.split("-").map(Number);
  const adds = slip.lines.filter((l) => l.kind === "add");
  const deducts = slip.lines.filter((l) => l.kind === "deduct");
  const ins = slip.insurance;
  const comp = slip.comp_hours ?? 0;

  return (
    <>
      <div className="px-5 pt-4 pb-4 md:px-6">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-lg font-semibold">
            {y} 年 {m} 月薪資
          </h2>
          <span className="text-sm text-muted-foreground">{status}</span>
        </div>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {[slip.company, slip.name, "月薪", slip.ot_hours > 0 ? `加班 ${formatDays(slip.ot_hours)} 小時` : ""].filter(Boolean).join("・")}
        </p>
        <div className="mt-3 flex items-baseline gap-3">
          <span className="text-sm text-muted-foreground">實領</span>
          <span className={`text-4xl font-semibold tabular-nums ${slip.net_pay < 0 ? "text-destructive" : "text-primary"}`}>
            {money(slip.net_pay)}
          </span>
          <span className="text-sm text-muted-foreground">元</span>
        </div>
      </div>

      <div className="space-y-6 border-t border-border px-5 py-5 md:px-6 lg:grid lg:grid-cols-2 lg:gap-x-12 lg:space-y-0">
        <Section title="應發">
          <Row label="本薪" hint={describeBase(slip)} amount={slip.base_pay} />
          {slip.ot_hours > 0 && <Row label="加班費" hint={`${formatDays(slip.ot_hours)} 小時`} amount={slip.ot_pay} />}
          {comp > 0 && <Row label="加班換補休" hint={`${formatDays(comp)} 小時，不算加班費`} amount={0} />}
          {adds.map((l, i) => (
            <Row key={`a${i}`} label={l.name} hint={lineHint(l)} amount={l.amount} />
          ))}
          <Row label="應發合計" amount={slip.gross} strong />
        </Section>

        <Section title="應扣">
          {deducts.map((l, i) => (
            <Row key={`d${i}`} label={l.name} hint={lineHint(l)} amount={-l.amount} />
          ))}
          {ins.source === "grade" ? (
            <>
              <Row label="勞保" hint={`投保薪資 ${formatNTD(ins.insuredSalary)}`} amount={-ins.labor} />
              <Row
                label="健保"
                hint={ins.dependents > 0 ? `本人＋眷屬 ${ins.dependents} 人` : "本人"}
                amount={-ins.health}
              />
            </>
          ) : (
            <Row label="勞健保" hint={ins.source === "none" ? "不在公司投保" : undefined} amount={-ins.total} />
          )}
          <Row label="應扣合計" amount={-(slip.deduct_total + ins.total)} strong />
        </Section>
      </div>
    </>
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
  const sofar = `標準 ${formatDays(p.std)} 天，到 ${month} 月底你已經上班 ${formatDays(p.days)} 天`;
  if (p.absent) return `${head}${sofar}，有曠職${p.absent_dates?.length ? `（${p.absent_dates.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`).join("、")}）` : ""}，這一季沒有`;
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

/** ISO → 台北日期 2026-12-03 */
function taipeiDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
}
