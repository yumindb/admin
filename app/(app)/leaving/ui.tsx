import Link from "next/link";
import { links } from "@/lib/links";
import { LEAVING_STATUS_LABEL, leavingProgress, type Leaving } from "@/lib/leaving/types";
import { REQUEST_STEP_LABEL } from "@/lib/requests/types";
import { dayText } from "../requests/ui";

/** 離職頁共用的小塊(伺服器元件) */

const TONE = {
  wait: "bg-warning-soft text-warning border-warning-line",
  good: "bg-success-soft text-success border-success-line",
  bad: "bg-danger-soft text-destructive border-danger-line",
  off: "bg-muted text-muted-foreground border-border",
};

/** 已經離職、還有移交或要辦的事沒做完 */
export function hasLeftovers(l: Leaving): boolean {
  const { done, all } = leavingProgress(l.hand, l.tasks);
  return l.status === "left" && (done < all || l.step !== null);
}

export function LeavingPill({ leaving: l }: { leaving: Leaving }) {
  const tone = l.status === "open" ? TONE.wait : l.status === "withdrawn" ? TONE.off : hasLeftovers(l) ? TONE.bad : TONE.good;
  const text = hasLeftovers(l) ? "已離職，還有事沒辦完" : LEAVING_STATUS_LABEL[l.status];
  return <span className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs ${tone}`}>{text}</span>;
}

export function LeavingCard({ leaving: l, highlight }: { leaving: Leaving; highlight?: boolean }) {
  const { done, all } = leavingProgress(l.hand, l.tasks);
  return (
    <Link
      href={links.leaving(l.id)}
      className={`block rounded-lg border bg-card p-4 transition-colors hover:border-accent active:bg-surface ${
        highlight ? "border-accent/60" : "border-border"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 break-words text-base font-semibold text-primary">{l.name}</span>
        <LeavingPill leaving={l} />
      </div>
      <p className="mt-1 text-base tabular-nums text-foreground">
        {l.status === "withdrawn" ? "原本做到" : "做到"} {dayText(l.last_on)}
      </p>
      <p className="break-words text-sm text-muted-foreground">{l.reason}</p>
      <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs tabular-nums text-muted-foreground">
        <span>{l.form_no}</span>
        {l.status !== "withdrawn" && (
          <span>
            交接 {done}/{all}
          </span>
        )}
        {l.step && <span>等{REQUEST_STEP_LABEL[l.step]}簽收</span>}
      </p>
    </Link>
  );
}

export function LeavingCards({ list, highlight }: { list: readonly Leaving[]; highlight?: boolean }) {
  return (
    <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {list.map((l) => (
        <li key={l.id}>
          <LeavingCard leaving={l} highlight={highlight} />
        </li>
      ))}
    </ul>
  );
}

export function LeavingCrumbs({ current }: { current: string }) {
  return (
    <nav className="mb-3 text-sm text-muted-foreground print:hidden">
      <Link href="/leaving" className="hover:text-accent">
        離職
      </Link>
      <span className="mx-1.5">／</span>
      <span>{current}</span>
    </nav>
  );
}
