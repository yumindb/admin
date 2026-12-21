import { MODULES } from "@/lib/modules";
import { MONITOR_DAY_OPTIONS } from "@/lib/monitor/shared";
import type { ActivityFilter } from "@/lib/admin/activity";

/** 網站動態的篩選條件(網址參數;頁面與下載共用同一套解析) */
export const DEFAULT_DAYS = 7;
export const PAGE_STEP = 100;

export type ActivityParams = ActivityFilter & { days: number; limit: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseActivityParams(sp: Record<string, string | string[] | undefined>): ActivityParams {
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const days = Number(str("days"));
  const limit = Math.floor(Number(str("limit")));
  return {
    days: (MONITOR_DAY_OPTIONS as readonly number[]).includes(days) ? days : DEFAULT_DAYS,
    module: MODULES.some((m) => m.key === str("module")) ? str("module") : "",
    user: UUID.test(str("user")) ? str("user") : "",
    show: str("show") === "all" ? "all" : "actions",
    q: str("q").trim().slice(0, 100),
    limit: limit > PAGE_STEP ? Math.min(limit, 5000) : PAGE_STEP,
  };
}

/** 篩選 → 網址參數(預設值不寫) */
export function activityQuery(p: Omit<ActivityParams, "limit">): Record<string, string> {
  const out: Record<string, string> = {};
  if (p.days !== DEFAULT_DAYS) out.days = String(p.days);
  if (p.module) out.module = p.module;
  if (p.user) out.user = p.user;
  if (p.show === "all") out.show = "all";
  if (p.q.trim()) out.q = p.q.trim();
  return out;
}
