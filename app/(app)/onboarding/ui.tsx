import Link from "next/link";
import { links } from "@/lib/links";
import type { OnboardingLine } from "@/lib/onboarding/data";
import { ONBOARDING_STATUS, insuranceRows, type OnboardingStatus } from "@/lib/onboarding/rules";
import { dayText } from "../requests/ui";

/** 報到與員工資料各頁共用的小塊(伺服器元件) */

const TONE = {
  wait: "bg-warning-soft text-warning border-warning-line",
  good: "bg-success-soft text-success border-success-line",
  bad: "bg-danger-soft text-destructive border-danger-line",
  off: "bg-muted text-muted-foreground border-border",
};

export function OnboardingPill({ status }: { status: OnboardingStatus }) {
  const s = ONBOARDING_STATUS[status];
  return <span className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs ${TONE[s.tone]}`}>{s.label}</span>;
}

/** 到職了,加保還有沒辦完的 */
export const insuranceLeft = (l: Pick<OnboardingLine, "status" | "hired_on" | "insurance">, today: string) =>
  l.status === "done" && l.hired_on ? insuranceRows(l.hired_on, l.insurance, today).filter((r) => !r.doneOn) : [];

/** 卡片第三行:現在最要注意的一件事 */
function notice(l: OnboardingLine, today: string): { text: string; bad: boolean } | null {
  if (l.status === "fill" || l.status === "returned") {
    if (l.tries >= 5) return { text: "末 4 碼試太多次，要換連結", bad: true };
    if (l.link_to < today) return { text: "連結過期了", bad: true };
    return { text: `連結到 ${dayText(l.link_to)}`, bad: false };
  }
  if (l.status === "arrive" && l.plan_on <= today) return { text: l.plan_on === today ? "今天到職，人來了要確認" : "到職日過了，還沒確認", bad: true };
  const left = insuranceLeft(l, today);
  return left.length > 0 ? { text: `還沒辦：${left.map((r) => r.label).join("、")}`, bad: left.some((r) => r.due <= today) } : null;
}

export function OnboardingCards({ list, today, highlight }: { list: OnboardingLine[]; today: string; highlight?: boolean }) {
  return (
    <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {list.map((l) => {
        const n = notice(l, today);
        return (
          <li key={l.id}>
            <Link
              href={links.onboarding(l.id)}
              className={`block h-full rounded-lg border bg-card p-4 transition-colors hover:border-accent active:bg-surface ${
                highlight ? "border-accent/60" : "border-border"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 break-words text-lg font-semibold text-primary">{l.full_name}</span>
                <OnboardingPill status={l.status} />
              </div>
              <p className="mt-0.5 break-words text-sm text-foreground">
                {l.unit}・{l.title}・{l.employment_type === "daily" ? "日薪" : "月薪"}
              </p>
              <p className="mt-1.5 flex flex-wrap gap-x-4 text-sm tabular-nums text-muted-foreground">
                <span>{l.hired_on ? `${dayText(l.hired_on)} 到職` : `預定 ${dayText(l.plan_on)} 到職`}</span>
                {n && <span className={n.bad ? "text-destructive" : ""}>{n.text}</span>}
              </p>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function OnboardingCrumbs({ current, view }: { current: string; view?: "people" | "docs" }) {
  return (
    <nav className="mb-3 text-sm text-muted-foreground print:hidden">
      <Link href={view ? `/onboarding?view=${view}` : "/onboarding"} className="hover:text-accent">
        {view === "people" ? "員工資料" : view === "docs" ? "報到文件" : "報到與員工資料"}
      </Link>
      <span className="mx-1.5">／</span>
      <span>{current}</span>
    </nav>
  );
}
