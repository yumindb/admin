import Link from "next/link";
import { links } from "@/lib/links";
import { leftToDeduct, type Deduction, type HrRequest } from "@/lib/requests/data";
import { REQUEST_STEP_LABEL, requestTitle } from "@/lib/requests/types";

/** 預支、津貼頁共用的小塊(伺服器元件) */

export const yuan = (n: number) => `${n.toLocaleString("zh-TW")} 元`;
export const monthText = (m: string) => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
export const dayText = (d: string) => d.replaceAll("-", "/");

const TONE = {
  wait: "bg-warning-soft text-warning border-warning-line",
  good: "bg-success-soft text-success border-success-line",
  bad: "bg-danger-soft text-destructive border-danger-line",
  off: "bg-muted text-muted-foreground border-border",
};

/** 這張單現在在哪裡,一句話講完 */
export function statusOf(r: HrRequest, deductions: readonly Deduction[] = []): { text: string; tone: keyof typeof TONE } {
  switch (r.status) {
    case "pending":
      return { text: `等${REQUEST_STEP_LABEL[r.step!]}簽核`, tone: "wait" };
    case "approved":
      return r.kind === "advance" ? { text: "已核准，等匯款", tone: "wait" } : { text: "已核准", tone: "good" };
    case "paid":
      if (r.due > 0) return { text: "要本人另外還", tone: "bad" };
      return leftToDeduct(deductions) > 0 ? { text: "扣回中", tone: "wait" } : { text: "已扣完", tone: "good" };
    case "rejected":
      return { text: "退回", tone: "bad" };
    case "cancelled":
      return { text: "已取消", tone: "off" };
  }
}

export function StatusPill({ request, deductions }: { request: HrRequest; deductions?: readonly Deduction[] }) {
  const s = statusOf(request, deductions);
  return <span className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs ${TONE[s.tone]}`}>{s.text}</span>;
}

/** 卡片第二行:預支寫原因;津貼寫日期、介紹誰 */
function summary(r: HrRequest): string {
  if (r.kind === "advance") return r.reason ?? "";
  if (r.allowance === "refer") return `介紹${r.friend ?? "—"}，滿 ${r.friend_stage} 個月`;
  return r.event_on ? dayText(r.event_on) : "";
}

export function RequestCard({
  request: r,
  deductions = [],
  showName,
  highlight,
}: {
  request: HrRequest;
  deductions?: readonly Deduction[];
  showName?: boolean;
  /** 輪到自己處理的那張 */
  highlight?: boolean;
}) {
  const left = leftToDeduct(deductions);
  return (
    <Link
      href={links.request(r.id)}
      className={`block rounded-lg border bg-card p-4 transition-colors hover:border-accent active:bg-surface ${
        highlight ? "border-accent/60" : "border-border"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {showName && <span className="mr-2 text-base font-semibold text-primary">{r.applicant}</span>}
          <span className={showName ? "text-sm text-foreground" : "text-base font-semibold text-primary"}>{requestTitle(r)}</span>
        </div>
        <StatusPill request={r} deductions={deductions} />
      </div>
      <div className="mt-1 text-lg font-semibold tabular-nums text-primary">{yuan(r.amount)}</div>
      <p className="break-words text-sm text-muted-foreground">{summary(r)}</p>
      <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs tabular-nums text-muted-foreground">
        <span>{r.form_no}</span>
        {r.pay_month && <span>併入 {monthText(r.pay_month)}薪水</span>}
        {left > 0 && <span>還沒扣 {yuan(left)}</span>}
        {r.due > 0 && <span className="text-destructive">要另外還 {yuan(r.due)}</span>}
      </p>
    </Link>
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

export function Crumbs({ current }: { current: string }) {
  return (
    <nav className="mb-3 text-sm text-muted-foreground print:hidden">
      <Link href="/requests" className="hover:text-accent">
        預支與津貼
      </Link>
      <span className="mx-1.5">／</span>
      <span>{current}</span>
    </nav>
  );
}
