import Link from "next/link";
import { CASE_STATUS_TABS, type CaseStatusFilter } from "@/lib/reports/case-status-filter";

/** 報表上方的案件狀態篩選:進行中/暫停/結案/全部,每一格帶件數 */
export function CaseStatusTabs({
  basePath,
  current,
  counts,
}: {
  basePath: string;
  current: CaseStatusFilter;
  counts: Record<CaseStatusFilter, number>;
}) {
  return (
    <nav aria-label="案件狀態" className="mb-4 flex flex-wrap items-center gap-2">
      {CASE_STATUS_TABS.map((t) => {
        const active = t.key === current;
        return (
          <Link
            key={t.key}
            href={t.key === "active" ? basePath : `${basePath}?status=${t.key}`}
            aria-current={active ? "page" : undefined}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors ${
              active
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-white text-foreground hover:border-accent"
            }`}
          >
            <span>{t.label}</span>
            <span className={`tabular-nums ${active ? "text-primary-foreground/80" : "text-muted-foreground"}`}>
              {counts[t.key]}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
