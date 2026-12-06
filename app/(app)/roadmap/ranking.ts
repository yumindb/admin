import { FEATURES, FORECAST_START, MONTHLY_EFFORT } from "./content";

export const ROADMAP_RANKING_KEY = "roadmap.ranking";

export type SavedRanking = { order: string[]; note: string; savedBy: string; savedAt: string };

/** app_settings 讀回來的值 → 完整排序（認不得的 key 丟掉、漏掉的補在最後）。沒存過 → null */
export function parseSavedRanking(value: unknown): SavedRanking | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.order)) return null;
  const known = new Set(FEATURES.map((f) => f.key));
  const order = (v.order as unknown[]).filter(
    (k): k is string => typeof k === "string" && known.has(k),
  );
  const uniq = [...new Set(order)];
  for (const f of FEATURES) if (!uniq.includes(f.key)) uniq.push(f.key);
  return {
    order: uniq,
    note: typeof v.note === "string" ? v.note : "",
    savedBy: typeof v.savedBy === "string" ? v.savedBy : "",
    savedAt: typeof v.savedAt === "string" ? v.savedAt : "",
  };
}

/**
 * 「12/6 10:57」— 台北時間，自己算不用 toLocaleString：
 * 伺服器（Node）和瀏覽器的 ICU 對「上午」前後的空白不同，會造成 hydration 不一致。台灣沒有日光節約，固定 +8。
 */
export function formatSavedAt(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const d = new Date(t + 8 * 3600_000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${hh}:${mm}`;
}

/**
 * 照排序推估每一項「預計幾月完成」：依序累加 effort，每月做掉 MONTHLY_EFFORT，
 * 做完的那個月就是預計月份。純粹是推估，畫面上會寫明「裕民資料晚到會往後」。
 */
export function forecastMonths(order: string[]): Map<string, { year: number; month: number }> {
  const out = new Map<string, { year: number; month: number }>();
  const effort = new Map(FEATURES.map((f) => [f.key, f.effort]));
  let done = 0;
  for (const key of order) {
    done += effort.get(key) ?? 0;
    const idx = Math.max(0, Math.ceil(done / MONTHLY_EFFORT - 1e-9) - 1);
    const m0 = FORECAST_START.month - 1 + idx;
    out.set(key, { year: FORECAST_START.year + Math.floor(m0 / 12), month: (m0 % 12) + 1 });
  }
  return out;
}
