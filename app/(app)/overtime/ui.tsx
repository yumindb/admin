import Link from "next/link";
import { links } from "@/lib/links";
import type { CompLedger } from "@/lib/overtime/comp";
import { formHours, type OvertimeForm, type OvertimeItem } from "@/lib/overtime/data";
import { OVERTIME_KIND_LABEL, OVERTIME_STATUS_LABEL, OVERTIME_STEP_LABEL, formatHm, type OvertimeStatus } from "@/lib/overtime/form";

/** 加班頁共用的小塊(伺服器元件) */

const STATUS_CLS: Record<OvertimeStatus, string> = {
  pending: "bg-warning-soft text-warning border-warning-line",
  approved: "bg-success-soft text-success border-success-line",
  rejected: "bg-danger-soft text-destructive border-danger-line",
  cancelled: "bg-muted text-muted-foreground border-border",
};

export function StatusPill({ status }: { status: OvertimeStatus }) {
  return (
    <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs ${STATUS_CLS[status]}`}>
      {OVERTIME_STATUS_LABEL[status]}
    </span>
  );
}

const WEEKDAYS = "日一二三四五六";
export function formatDay(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}（${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}）`;
}

export function ItemLine({ item }: { item: OvertimeItem }) {
  return (
    <span className="tabular-nums">
      {formatDay(item.date)} {formatHm(item.start)}–{formatHm(item.end)}
      <span className="ml-2 whitespace-nowrap text-muted-foreground">
        {item.hours} 小時 · {OVERTIME_KIND_LABEL[item.kind]}
      </span>
    </span>
  );
}

export const LATE_LABEL = "未事先申請";

/** highlight = 輪到自己簽的那張 */
export function FormCard({ form, showName, highlight }: { form: OvertimeForm; showName?: boolean; highlight?: boolean }) {
  const shown = form.items.slice(0, 3);
  return (
    <Link
      href={links.overtime(form.id)}
      className={`block rounded-lg border bg-card p-4 transition-colors hover:border-accent active:bg-surface ${
        highlight ? "border-accent/60" : "border-border"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="text-base font-semibold text-primary">
            {showName ? form.applicant : `${formHours(form)} 小時`}
          </span>
          {showName && <span className="ml-2 text-sm tabular-nums text-muted-foreground">{formHours(form)} 小時</span>}
          <span className="ml-2 text-xs tabular-nums text-muted-foreground">{form.form_no}</span>
        </div>
        <StatusPill status={form.status} />
      </div>
      <ul className="mt-1.5 space-y-1 text-sm text-foreground">
        {shown.map((i) => (
          <li key={i.id}>
            <ItemLine item={i} />
            <span className="block break-words text-muted-foreground">{i.reason}</span>
          </li>
        ))}
        {form.items.length > shown.length && (
          <li className="text-muted-foreground">還有 {form.items.length - shown.length} 列</li>
        )}
      </ul>
      {((form.step && !highlight) || form.items.some((i) => i.late)) && (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {form.items.some((i) => i.late) && <span className="font-medium text-warning-strong">{LATE_LABEL}</span>}
          {form.step && !highlight && <span>等{OVERTIME_STEP_LABEL[form.step]}簽核</span>}
        </div>
      )}
    </Link>
  );
}

/** 到期日離今天 60 天內 → 標紅 */
export function dueSoon(due: string, today: string): boolean {
  return (Date.parse(due) - Date.parse(today)) / 86_400_000 <= 60;
}
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;

export function CompCard({ ledger, today, link }: { ledger: CompLedger; today: string; link?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm text-muted-foreground">補休還可以休</div>
          <div className="text-2xl font-semibold tabular-nums text-primary">{ledger.left} 小時</div>
        </div>
        {link}
      </div>
      {ledger.next && (
        <p className={`mt-1.5 text-sm ${dueSoon(ledger.next.due, today) ? "text-destructive" : "text-muted-foreground"}`}>
          {md(ledger.next.due)} 以前要休完 {ledger.next.hours} 小時，沒休完的改發加班費
        </p>
      )}
      {ledger.overdue > 0 && (
        <p className="mt-1.5 text-sm text-muted-foreground">去年沒休完的 {ledger.overdue} 小時會改發加班費</p>
      )}
    </div>
  );
}
