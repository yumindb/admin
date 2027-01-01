import Link from "next/link";
import { LEAVE_STATUS_LABEL, isLateLeave } from "@/lib/leave";
import type { LeaveForm } from "@/lib/leaves/data";
import { leaveTitle, lengthText, num, periodText } from "@/lib/leaves/rules";
import type { AnnualBalance } from "@/lib/leaving/annual";
import { links } from "@/lib/links";
import { OVERTIME_STEP_LABEL } from "@/lib/overtime/form";

/** 請假頁共用的小塊(伺服器元件) */

export const LATE_LABEL = "未事先申請";

const TONE = {
  wait: "bg-warning-soft text-warning border-warning-line",
  good: "bg-success-soft text-success border-success-line",
  bad: "bg-danger-soft text-destructive border-danger-line",
  off: "bg-muted text-muted-foreground border-border",
};

/** 月薪人員寫「其他」,會計還沒判定是哪一種假 */
export const needsKind = (f: LeaveForm) => f.status === "pending" && f.leave_type === "other" && f.pay_type === "monthly";

function statusOf(f: LeaveForm): { text: string; tone: keyof typeof TONE } {
  switch (f.status) {
    case "pending":
      return { text: needsKind(f) ? "等會計判定假別" : f.step ? `等${OVERTIME_STEP_LABEL[f.step]}簽核` : "簽核中", tone: "wait" };
    case "approved":
      return { text: LEAVE_STATUS_LABEL.approved, tone: "good" };
    case "rejected":
      return { text: LEAVE_STATUS_LABEL.rejected, tone: "bad" };
    case "cancelled":
      return { text: LEAVE_STATUS_LABEL.cancelled, tone: "off" };
  }
}

export function LeavePill({ form }: { form: LeaveForm }) {
  const s = statusOf(form);
  return <span className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs ${TONE[s.tone]}`}>{s.text}</span>;
}

export const isLate = (f: LeaveForm) => isLateLeave({ start_at: f.startAt, submitted_at: f.submitted_at });

/** highlight = 輪到自己處理的那張 */
export function LeaveCard({ form: f, showName, highlight }: { form: LeaveForm; showName?: boolean; highlight?: boolean }) {
  const title = leaveTitle(f);
  return (
    <Link
      href={links.leave(f.id)}
      className={`block rounded-lg border bg-card p-4 transition-colors hover:border-accent active:bg-surface ${
        highlight ? "border-accent/60" : "border-border"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {showName && <span className="mr-2 text-base font-semibold text-primary">{f.applicant}</span>}
          <span className={showName ? "text-sm text-foreground" : "text-base font-semibold text-primary"}>{title}</span>
        </div>
        <LeavePill form={f} />
      </div>
      <p className="mt-1 text-base tabular-nums text-foreground">
        {periodText(f)}
        <span className="ml-2 whitespace-nowrap text-sm text-muted-foreground">{lengthText({ ...f, type: f.leave_type })}</span>
      </p>
      <p className="mt-0.5 line-clamp-2 break-words text-sm text-muted-foreground">{f.reason}</p>
      {isLate(f) && <p className="mt-1.5 text-xs font-medium text-warning-strong">{LATE_LABEL}</p>}
    </Link>
  );
}

const ymd = (d: string) => d.split("-").map(Number).join("/");

/** 沒有到職日 → balance 是 null */
export function AnnualCard({ balance, link }: { balance: AnnualBalance | null; link?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm text-muted-foreground">特休還可以休</div>
          <div className="text-2xl font-semibold tabular-nums text-primary">{balance ? `${num(balance.left)} 天` : "—"}</div>
        </div>
        {link}
      </div>
      <p className="mt-1.5 text-sm text-muted-foreground">
        {!balance
          ? "還沒有到職日，請辦公室到「人員管理」補上"
          : balance.days > 0
            ? `這一年度共 ${balance.days} 天，${ymd(balance.to)} 以前要休完`
            : "到職滿半年開始有特休"}
      </p>
    </div>
  );
}

export function Empty({ title, text }: { title: string; text?: string }) {
  return (
    <div className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center">
      <p className="text-base text-foreground">{title}</p>
      {text && <p className="mt-1.5 text-sm text-muted-foreground">{text}</p>}
    </div>
  );
}
