"use client";

import { useState } from "react";
import Link from "next/link";
import { getCompanyShort } from "@/lib/companies";
import { links } from "@/lib/links";
import type { PersonLine } from "@/lib/onboarding/data";

/** 在職的每個人:打名字找;有更新等確認的排最前面 */
export function PeopleList({ people }: { people: PersonLine[] }) {
  const [q, setQ] = useState("");
  const key = q.trim().toLowerCase();
  const list = people
    .filter((p) => !key || [p.name, p.unit, p.title].some((t) => t?.toLowerCase().includes(key)))
    .sort((a, b) => Number(b.editing) - Number(a.editing));
  return (
    <div>
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="找姓名、單位、職稱"
        aria-label="找員工"
        className="mb-4 block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 sm:max-w-sm"
      />
      {list.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center text-base">找不到符合的人</p>
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {list.map((p) => (
            <li key={p.id}>
              <Link
                href={links.employeeDetails(p.id)}
                className={`flex h-full min-h-16 items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 hover:border-accent ${
                  p.editing ? "border-accent/60" : "border-border"
                }`}
              >
                <span className="min-w-0">
                  <span className="block break-words text-base font-semibold text-primary">{p.name}</span>
                  <span className="block break-words text-sm text-muted-foreground">
                    {[getCompanyShort(p.company), p.unit, p.title].filter(Boolean).join("・") || "—"}
                  </span>
                </span>
                {p.editing ? (
                  <span className="shrink-0 rounded-full bg-destructive px-2.5 py-0.5 text-xs font-semibold text-white">更新等確認</span>
                ) : (
                  !p.filled && <span className="shrink-0 text-sm text-muted-foreground">還沒填</span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
