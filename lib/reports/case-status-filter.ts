import type { CaseStatus } from "@/lib/types";

/** 報表的案件狀態篩選(工項累計、案件進度總覽)— 跟案件總覽同一套分法,預設進行中 */
export const CASE_STATUS_TABS = [
  { key: "active", label: "進行中" },
  { key: "paused", label: "暫停" },
  { key: "closed", label: "結案" },
  { key: "all", label: "全部" },
] as const;

export type CaseStatusFilter = (typeof CASE_STATUS_TABS)[number]["key"];

/** 網址 ?status=…;舊網址的 ?all=1 當「全部」 */
export function parseCaseStatusFilter(params: { status?: string; all?: string }): CaseStatusFilter {
  const hit = CASE_STATUS_TABS.find((t) => t.key === params.status);
  if (hit) return hit.key;
  return params.all === "1" ? "all" : "active";
}

export function countByStatus(rows: readonly { status: CaseStatus }[]): Record<CaseStatusFilter, number> {
  const n = { active: 0, paused: 0, closed: 0, all: rows.length };
  for (const r of rows) n[r.status] += 1;
  return n;
}
