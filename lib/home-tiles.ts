import type { ModuleCardModel, ModuleCards } from "@/lib/module-cards";
import type { UserRole } from "@/lib/types";

/**
 * 現場人員、工地主任的大圖示首頁(2026-12-23)要放哪幾個大圖示、順序。
 * 用的是「全部功能」那一套卡片(buildModuleCards),所以沒有權限的自然不會出現。
 * 第二批的收據、材料簽收單做好之後,在這裡加一個 key 就會多一格。
 */
const TILES: Partial<Record<UserRole, readonly string[]>> = {
  field_assistant: ["attendance", "field-reports", "me"],
  site_supervisor: ["attendance", "logs", "field-reports", "me"],
};

export type HomeTiles = {
  tiles: ModuleCardModel[];
  /** 其他功能:同一頁下方的小清單 */
  more: ModuleCardModel[];
};

export function buildHomeTiles(role: UserRole, cards: ModuleCards): HomeTiles {
  const open = cards.groups.flatMap((g) => g.cards);
  const keys = TILES[role] ?? [];
  const tiles = keys.flatMap((k) => open.find((c) => c.key === k) ?? []);
  return { tiles, more: open.filter((c) => !tiles.includes(c)) };
}
