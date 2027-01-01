import { COMPANIES } from "@/lib/companies";

/**
 * 勞健保保在哪一家(insured_companies,migration-2.67)。薪水由投保的那一家付,
 * 所以薪資單、月結、年度總表的「公司」都照那個月月底保在哪一家。換公司一律每月 1 日生效。
 */
export type InsuredRow = { employee_id: string; from_on: string; company: string };

/** 會幫員工保勞健保的公司 */
export const INSURED_COMPANIES = COMPANIES.filter((c) => c.startsWith("裕民") || c.startsWith("銘毅"));

/** 那一天保在哪一家;沒有紀錄 = 員工名冊上填的公司 */
export function insuredCompanyOn(rows: readonly InsuredRow[], date: string, fallback: string | null): string | null {
  let found: InsuredRow | null = null;
  for (const r of rows) if (r.from_on <= date && (!found || r.from_on > found.from_on)) found = r;
  return found?.company ?? fallback;
}
