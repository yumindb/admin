import type { YearBy } from "@/lib/payroll/year";

/** 網址上的年份與算法;年份看不懂就用今年 */
export function parseYear(sp: { year?: string | null; by?: string | null }, thisYear: number): { year: number; by: YearBy } {
  const y = Number(sp.year);
  return {
    year: Number.isInteger(y) && y >= 2020 && y <= thisYear + 1 ? y : thisYear,
    by: sp.by === "work" ? "work" : "paid",
  };
}
