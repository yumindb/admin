"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronRight, Search } from "lucide-react";
import { links } from "@/lib/links";

export type PersonRow = {
  id: string;
  name: string;
  username: string | null;
  role: string;
  roleLabel: string;
  isActive: boolean;
  /** 「開通 1 項」;null = 完全照角色 */
  adjusted: string | null;
  lastSignIn: string | null;
};

const COLS = "md:grid-cols-[1.4fr_1fr_1.2fr_1fr_1.5rem]";

/** 人員清單:搜尋與角色篩選都在瀏覽器做(全公司幾十人),離開就回到預設 */
export function PeopleList({
  rows,
  roles,
  tools,
}: {
  rows: PersonRow[];
  roles: { role: string; label: string }[];
  tools: React.ReactNode;
}) {
  const [q, setQ] = useState("");
  /** "" = 在職的全部;"inactive" = 已停用;其他 = 角色 */
  const [pick, setPick] = useState("");

  const active = rows.filter((r) => r.isActive);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = rows.filter(
    (r) =>
      r.isActive === (pick !== "inactive") &&
      (pick === "" || pick === "inactive" || r.role === pick) &&
      words.every((w) => `${r.name} ${r.username ?? ""} ${r.roleLabel}`.toLowerCase().includes(w)),
  );
  const chips = [
    { key: "", label: "全部", n: active.length },
    ...roles.map((r) => ({ key: r.role, label: r.label, n: active.filter((p) => p.role === r.role).length })),
    { key: "inactive", label: "已停用", n: rows.length - active.length },
  ].filter((c) => c.key === "" || c.n > 0);

  return (
    <div>
      <div className="mb-3 flex items-center gap-3">
        <label className="relative min-w-0 flex-1 md:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜尋姓名、帳號"
            aria-label="搜尋姓名、帳號"
            className="h-11 w-full rounded-md border border-border bg-card pl-9 pr-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
          />
        </label>
        <div className="ml-auto shrink-0">{tools}</div>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {chips.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-pressed={pick === c.key}
            onClick={() => setPick(pick === c.key ? "" : c.key)}
            className={`inline-flex min-h-9 items-center rounded-full border px-3 text-sm whitespace-nowrap ${
              pick === c.key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-muted-foreground hover:border-accent"
            }`}
          >
            {c.label} {c.n}
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <p className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">沒有符合的人。</p>
      ) : (
        <div className="overflow-hidden rounded-md border border-border bg-card">
          <div
            className={`hidden gap-4 border-b border-border bg-surface px-4 py-2.5 text-sm text-muted-foreground md:grid ${COLS}`}
          >
            <span>姓名</span>
            <span>角色</span>
            <span>個人權限</span>
            <span>最後登入</span>
          </div>
          <ul className="divide-y divide-divider">
            {shown.map((r) => (
              <li key={r.id}>
                <Link
                  href={links.adminPerson(r.id)}
                  className={`grid min-h-14 grid-cols-[1fr_auto_1rem] items-center gap-x-4 px-4 py-2.5 hover:bg-surface-hover ${COLS}`}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-primary">{r.name}</span>
                    {r.username && <span className="block truncate text-xs text-muted-foreground">{r.username}</span>}
                  </span>
                  <span className="text-right text-sm md:text-left">
                    {r.roleLabel}
                    {r.adjusted && <span className="block text-xs text-accent md:hidden">{r.adjusted}</span>}
                  </span>
                  <span className="hidden text-sm md:block">
                    {r.adjusted ? (
                      <span className="rounded-full bg-copper-soft px-2.5 py-1 text-accent">{r.adjusted}</span>
                    ) : (
                      <span className="text-muted-foreground">照角色</span>
                    )}
                  </span>
                  <span className="hidden text-sm tabular-nums text-muted-foreground md:block">
                    {r.lastSignIn ?? "還沒登入過"}
                  </span>
                  <ChevronRight className="size-4 text-copper" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
