import { describe, expect, it } from "vitest";
import { FINANCE_NAV_GROUPS, FINANCE_NAV_OTHER, groupFinanceNav } from "@/lib/finance/nav-groups";
import type { FinanceNavItem } from "@/lib/finance/theme";

const tab = (key: string, label = key): FinanceNavItem => ({ kind: "tab", key, label });

describe("財務系統的分頁分組", () => {
  it("照我們的組排,名稱用他的;他自己的小標不出現", () => {
    const got = groupFinanceNav([
      tab("invoices", "發票資料與營業稅"),
      tab("claims", "請款輸入"),
      { kind: "group", label: "管理用" },
      tab("master", "主檔與編號"),
      tab("ar", "請款與收款"),
    ]);
    expect(got.map((g) => [g.label, g.tabs.map((t) => t.label)])).toEqual([
      ["付款給廠商", ["請款輸入"]],
      ["收款與發票", ["請款與收款", "發票資料與營業稅"]],
      ["報表與主檔", ["主檔與編號"]],
    ]);
  });

  it("他新增的分頁收在「其他」,一個都不會不見", () => {
    const keys = [...FINANCE_NAV_GROUPS.flatMap((g) => g.keys), "brandnew"];
    const got = groupFinanceNav(keys.map((k) => tab(k)));
    expect(got.flatMap((g) => g.tabs.map((t) => t.key)).sort()).toEqual([...keys].sort());
    expect(got.at(-1)).toEqual({ label: FINANCE_NAV_OTHER, tabs: [tab("brandnew")] });
  });

  it("同一個代號不會排在兩組", () => {
    const keys = FINANCE_NAV_GROUPS.flatMap((g) => g.keys);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("沒有分頁時是空的", () => {
    expect(groupFinanceNav([])).toEqual([]);
  });
});
