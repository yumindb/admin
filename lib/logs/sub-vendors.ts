/**
 * 下包廠商進場紀錄(2027-01 業主要求):主任、領班要記哪一家、進場什麼材料和數量、做了什麼。
 * 現場回報存在 field_reports.subs,施工日誌存在 daily_logs.manpower.sub_vendors;
 * 回報併進日誌時整筆帶過去,不用重打。
 */
export type SubVendor = { vendor: string; material: string; work: string };

export const MAX_SUB_VENDORS = 10;
export const EMPTY_SUB_VENDOR: SubVendor = { vendor: "", material: "", work: "" };

const LIMIT = { vendor: 60, material: 200, work: 500 } as const;

/** client 傳來、jsonb 讀出來的 → 乾淨的清單;整筆空白的丟掉 */
export function cleanSubVendors(raw: unknown): SubVendor[] {
  if (!Array.isArray(raw)) return [];
  const out: SubVendor[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const text = (k: keyof SubVendor) => {
      const v = (r as Record<string, unknown>)[k];
      return typeof v === "string" ? v.trim().slice(0, LIMIT[k]) : "";
    };
    const s = { vendor: text("vendor"), material: text("material"), work: text("work") };
    if (s.vendor || s.material || s.work) out.push(s);
    if (out.length >= MAX_SUB_VENDORS) break;
  }
  return out;
}

/** 那天沒有材料進場,直接寫「沒有」 */
const NO_MATERIAL = /^(沒有|無|没有)/;

/** 少了什麼;齊了 = null。材料要看得出品名、數量、單位 */
export function subVendorError(s: SubVendor): string | null {
  const m = s.material.trim();
  if (!s.vendor.trim()) return "下包廠商要寫哪一家";
  const named = m.replace(/[\d\s.,，、]/g, "").length >= 2;
  if (!NO_MATERIAL.test(m) && !(/\d/.test(m) && named)) return "進場材料要寫品名、數量、單位，例如 PVC 管 30 支；沒有材料就寫「沒有」";
  if (s.work.trim().length < 4) return "要寫下包廠商今天做了什麼";
  return null;
}

/** 勾了有下包廠商,每一家都要寫完整 */
export function subVendorsError(list: readonly SubVendor[]): string | null {
  for (const s of list) {
    const e = subVendorError(s);
    if (e) return e;
  }
  return null;
}
