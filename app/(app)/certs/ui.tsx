import Link from "next/link";
import { CERT_KIND_LABEL, CERT_STATUS_LABEL, expiryOf, serviceUntil, type Cert, type CertKind } from "@/lib/certs/rules";
import { links } from "@/lib/links";
import { dayText, yuan } from "../requests/ui";

/** 證照與守則各頁共用的小塊(伺服器元件) */

const TONE = {
  wait: "bg-warning-soft text-warning border-warning-line",
  good: "bg-success-soft text-success border-success-line",
  bad: "bg-danger-soft text-destructive border-danger-line",
};

function pillOf(c: Cert, today: string, soonDays: number): { text: string; tone: keyof typeof TONE } {
  const expiry = expiryOf(c, today, soonDays);
  if (expiry) return expiry === "expired" ? { text: "已過期", tone: "bad" } : { text: "快到期", tone: "wait" };
  const tone = c.status === "filed" ? "good" : c.status === "rejected" ? "bad" : "wait";
  return { text: CERT_STATUS_LABEL[c.status], tone };
}

const GOT: Record<CertKind, string> = { cert: "發證", course: "結訓", health: "檢查" };

export function CertRow({
  cert: c,
  today,
  soonDays,
  showName = false,
  children,
}: {
  cert: Cert;
  today: string;
  soonDays: number;
  showName?: boolean;
  /** 右邊的按鈕 */
  children?: React.ReactNode;
}) {
  const pill = pillOf(c, today, soonDays);
  const facts = [
    c.kind === "course" && CERT_KIND_LABEL.course,
    c.cert_no,
    c.got_on && `${dayText(c.got_on)} ${GOT[c.kind]}`,
    c.exp_on && `${dayText(c.exp_on)} 到期`,
  ].filter(Boolean);
  const late = c.status !== "filed" && c.due_on !== null && c.due_on < today;
  const link = "inline-flex min-h-11 items-center text-accent underline underline-offset-4";
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-64">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {showName && <span className="text-base font-semibold text-primary">{c.person}</span>}
          <span className={`break-words text-base ${showName ? "text-foreground" : "font-semibold text-primary"}`}>{c.name}</span>
          <span className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs ${TONE[pill.tone]}`}>{pill.text}</span>
        </p>
        {facts.length > 0 && <p className="mt-0.5 break-words text-sm tabular-nums text-muted-foreground">{facts.join("・")}</p>}
        {c.trained && (
          <p className="text-sm tabular-nums text-muted-foreground">
            公司送訓
            {c.cost > 0 && `，公司付 ${yuan(c.cost)}`}
            {c.bound && `，約定服務 ${c.years} 年`}
            {c.bound && c.status === "filed" && c.got_on && `，到 ${dayText(serviceUntil(c.got_on, c.years))}`}
          </p>
        )}
        {c.status !== "filed" && c.status !== "review" && c.due_on && (
          <p className={`text-sm tabular-nums ${late ? "text-destructive" : "text-foreground"}`}>
            {dayText(c.due_on)} 前要上傳{late && "，已經超過"}
          </p>
        )}
        {c.status === "rejected" && c.reject_reason && <p className="break-words text-sm text-destructive">退回原因：{c.reject_reason}</p>}
        {(c.files > 0 || (c.bound && c.agreed_on)) && (
          <p className="flex flex-wrap gap-x-5 text-sm">
            {Array.from({ length: c.files }, (_, i) => (
              <a key={i} href={links.certFile(c.id, i + 1)} target="_blank" rel="noopener" className={link}>
                {c.files === 1 ? "看檔案" : i === 0 ? "看正面" : "看反面"}
              </a>
            ))}
            {c.bound && c.agreed_on && (
              <Link href={links.certAgreement(c.id)} className={link}>
                約定書
              </Link>
            )}
          </p>
        )}
      </div>
      {children && <div className="flex shrink-0 flex-wrap gap-2">{children}</div>}
    </li>
  );
}

export function CertList({ children }: { children: React.ReactNode }) {
  return <ul className="divide-y divide-divider rounded-lg border border-border bg-card">{children}</ul>;
}

export function CertCrumbs({ current }: { current: string }) {
  return (
    <nav className="mb-3 text-sm text-muted-foreground print:hidden">
      <Link href="/certs" className="hover:text-accent">
        證照與守則
      </Link>
      <span className="mx-1.5">／</span>
      <span>{current}</span>
    </nav>
  );
}
