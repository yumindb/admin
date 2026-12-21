"use client";

import { getCompanyShort } from "@/lib/companies";

type CaseLite = { id: string; name: string; company: string };

/** 報表的案件篩選:沒點任何一案 = 全部;點哪幾案就只看那幾案 */
export function CaseFilterChips({
  cases,
  selected,
  onChange,
}: {
  cases: readonly CaseLite[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  if (cases.length === 0) return <span className="text-xs text-muted-foreground">沒有相關案件</span>;
  const manyCompanies = new Set(cases.map((c) => c.company)).size > 1;
  const chip = (active: boolean) =>
    `inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors ${
      active
        ? "border-primary bg-primary text-primary-foreground"
        : "border-border bg-white text-foreground hover:border-accent"
    }`;
  return (
    <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto rounded-md border border-border bg-surface p-2">
      <button
        type="button"
        aria-pressed={selected.size === 0}
        onClick={() => onChange(new Set())}
        className={chip(selected.size === 0)}
      >
        全部
      </button>
      {cases.map((c) => {
        const active = selected.has(c.id);
        return (
          <button
            key={c.id}
            type="button"
            aria-pressed={active}
            onClick={() => {
              const next = new Set(selected);
              if (active) next.delete(c.id);
              else next.add(c.id);
              onChange(next);
            }}
            className={chip(active)}
          >
            {manyCompanies && (
              <span className="rounded bg-white/20 px-1 text-[10px]">
                {c.company ? getCompanyShort(c.company) : "—"}
              </span>
            )}
            <span>{c.name}</span>
          </button>
        );
      })}
    </div>
  );
}
