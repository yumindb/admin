import type { FinanceNavItem } from "./theme";

/**
 * 財務系統的分頁在左側選單裡怎麼分組(2026-12-21,Evelyn 選的)。
 *
 * 只排我們畫的選單,他的程式不動。用的是他網址 # 後面的代號,名稱還是照他畫面上的。
 * 他新版多出來、這裡沒列到的分頁會收在最後的「其他」,不會不見;看到「其他」就是該來這裡補。
 */
export const FINANCE_NAV_GROUPS: readonly { label: string; keys: readonly string[] }[] = [
  { label: "付款給廠商", keys: ["claims", "voucher", "monthly", "cheques", "remits"] },
  { label: "日常支出", keys: ["exp", "settle", "cash"] },
  { label: "收款與發票", keys: ["ar", "invoices"] },
  { label: "報表與主檔", keys: ["report", "work", "master"] },
];

export const FINANCE_NAV_OTHER = "其他";

export type FinanceNavTab = Extract<FinanceNavItem, { kind: "tab" }>;

/** 他的分頁 → 照上面分組排好;沒有分頁的組不出現,他自己的小標(管理用)不用 */
export function groupFinanceNav(
  items: readonly FinanceNavItem[],
): { label: string; tabs: FinanceNavTab[] }[] {
  const left = new Map<string, FinanceNavTab>();
  for (const i of items) if (i.kind === "tab") left.set(i.key, i);
  const out: { label: string; tabs: FinanceNavTab[] }[] = [];
  for (const group of FINANCE_NAV_GROUPS) {
    const tabs: FinanceNavTab[] = [];
    for (const key of group.keys) {
      const tab = left.get(key);
      if (!tab) continue;
      tabs.push(tab);
      left.delete(key);
    }
    if (tabs.length > 0) out.push({ label: group.label, tabs });
  }
  if (left.size > 0) out.push({ label: FINANCE_NAV_OTHER, tabs: [...left.values()] });
  return out;
}
