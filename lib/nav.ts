import type { BottomTab, IconName } from "@/components/bottom-tab-nav";
import type { DesktopLink } from "@/components/desktop-nav";
import {
  ALL_MODULES_PATH,
  ALL_MODULES_TITLE,
  MODULES,
  modPerm,
  pageByPath,
  roleDefaultPerms,
} from "@/lib/modules";
import type { PermSet } from "@/lib/perms/effective";
import type { UserRole } from "@/lib/types";

/**
 * 導覽列(桌機頂部 + 手機底部)的內容 — 由功能清單(lib/modules.ts)+ 這個人的有效權限產生。
 *
 * 現在的導覽列是「每個角色一套排法」:順序、名稱(待核定 / 待審核 / 加簽)、哪些收進
 * 「人事 ▾」「更多 ▾」每個角色都不一樣,所以排法(NAV_LAYOUTS)還是一個角色一份。
 * 清單與權限負責的是:
 *   - 每一格指向清單裡的一頁,網址與預設名稱從清單來
 *   - 這個人沒有那一頁的權限 → 那一格不出現(個人被關閉的功能自動從選單消失)
 *   - 角色預設以外多出來的功能(個人開通、系統管理者的「系統監控」)→ 接在桌機導覽列最後面
 *
 * 2026-12-08:桌機導覽列最前面多一格「全部功能」(每個角色都有,不看權限 — 它是功能的目錄,
 * 不是一個功能)。手機底部的格數已經滿了(核定人 6 格),手機的入口在頂部列(layout 的九宮格圖示)。
 *
 * lib/__tests__/fixtures/nav-baseline.json 是改寫前(每個角色一份寫死的清單)的輸出,
 * lib/__tests__/nav.test.ts 逐一比對 — 沒有個人開通 / 關閉時,輸出必須一字不差。
 * 2027-01 介面改版(常用 + 全部)會換掉 NAV_LAYOUTS,清單與權限那一半不用動。
 */
export type NavInput = {
  role: string | undefined;
  /** 這個人的有效權限(lib/perms 的 effectivePerms / getPerms) */
  perms: PermSet;
  approvalsBadge: number;
  leavesBadge: number;
  /** 現場人員正在當請假代理人(要能進日誌) */
  proxyActive: boolean;
};

export type NavResult = {
  desktopNav: DesktopLink[];
  mobileTabs: BottomTab[];
};

type Slot = {
  /** 清單裡某一頁的網址 */
  path: string;
  /** 這個角色看到的名稱;沒寫就用清單的名稱 */
  label?: string;
  /**
   * 不看權限、看當下的狀況才出現的格子:
   *   "leave-proxy" = 現場人員被主任指定為請假代理人的期間(權限由假單而來,資料庫規則另外有擋)
   */
  via?: "leave-proxy";
};

type DesktopSlot = Slot & {
  tier?: "secondary";
  group?: string;
  /** 掛哪一個紅色待辦數字 */
  badge?: "approvals" | "leaves";
};

type MobileSlot = Slot & { label: string; icon: IconName };

type NavLayout = { desktop: readonly DesktopSlot[]; mobile: readonly MobileSlot[] };

// 請假 — 所有角色都看得到(帶待簽數字);現場人員沒有人要簽,但要能送
const LEAVES: DesktopSlot = { path: "/leaves", badge: "leaves" };

// 助理 / 核定人共用:人員 / 排班 / 薪資收成「人事 ▾」;
// 我簽過的 / 現場回報 / 報表是 secondary(寬螢幕直接放、窄的收「更多 ▾」)。(2026-09-26)
const HR_GROUP: readonly DesktopSlot[] = [
  { path: "/payroll/attendance", group: "人事" },
  { path: "/payroll", group: "人事" },
  { path: "/staff", group: "人事" },
  { path: "/schedule", group: "人事" },
];
const MANAGER_SECONDARY: readonly DesktopSlot[] = [
  { path: "/approvals/history", tier: "secondary" },
  { path: "/field-reports", tier: "secondary" },
  { path: "/reports", tier: "secondary" },
];

export const NAV_LAYOUTS: Record<UserRole, NavLayout> = {
  site_supervisor: {
    // 2026-09-09:「待複核」拿掉(主任複核關從沒啟用過),位置換成「請假」。
    // 2026-09-26:9 項一排放不下 → 每天用的直接放,其餘 secondary。
    desktop: [
      { path: "/logs" },
      { path: "/attendance" },
      { path: "/field-reports" },
      { path: "/my-cases" },
      LEAVES,
      { path: "/approvals/history", tier: "secondary" },
      // 排班唯讀:主任要知道工班誰哪天在哪個工地(自己的班在打卡頁也看得到)
      { path: "/schedule", tier: "secondary" },
      { path: "/cases", tier: "secondary" },
      { path: "/reports", tier: "secondary" },
    ],
    // 手機:核心 4 個 tab。案件總覽在桌機看,手機從日誌 / 打卡的案件連結進去。
    mobile: [
      { path: "/attendance", label: "打卡", icon: "clock" },
      { path: "/logs", label: "日誌", icon: "file" },
      { path: "/field-reports", label: "回報", icon: "camera" },
      { path: "/leaves", label: "請假", icon: "check" },
    ],
  },
  reviewer: {
    // 審閱人(2026-09-13):加簽跟流程無關、簽不簽隨意 → 不掛紅色待辦數字。
    // 其餘唯讀,不給儀表板 / 人員 / 報表。
    desktop: [
      { path: "/approvals", label: "加簽" },
      { path: "/approvals/history" },
      { path: "/logs" },
      { path: "/cases" },
      LEAVES,
    ],
    mobile: [
      { path: "/approvals", label: "加簽", icon: "check" },
      { path: "/logs", label: "日誌", icon: "file" },
      { path: "/cases", label: "案件", icon: "folder" },
      { path: "/leaves", label: "請假", icon: "clock" },
    ],
  },
  owner: {
    desktop: [
      { path: "/dashboard" },
      { path: "/approvals", label: "待核定", badge: "approvals" },
      { path: "/cases" },
      { path: "/logs" },
      LEAVES,
      ...HR_GROUP,
      ...MANAGER_SECONDARY,
    ],
    // 2026-07-07:補上「回報」(Phil 在手機上要能看 / 建現場回報),共 6 tab。
    mobile: [
      { path: "/dashboard", label: "首頁", icon: "home" },
      { path: "/approvals", label: "待核定", icon: "check" },
      { path: "/cases", label: "案件", icon: "folder" },
      { path: "/logs", label: "日誌", icon: "file" },
      { path: "/field-reports", label: "回報", icon: "camera" },
      { path: "/staff", label: "人員", icon: "users" },
    ],
  },
  field_assistant: {
    // 2026-09:主任請假指定的代理人,代理期間多一個「代理日誌」(平常沒有日誌入口)
    desktop: [
      { path: "/attendance" },
      { path: "/logs", label: "代理日誌", via: "leave-proxy" },
      { path: "/my-cases" },
      { path: "/field-reports", label: "我的回報" },
      { path: "/field-reports/new", label: "新增回報" },
      LEAVES,
    ],
    mobile: [
      { path: "/attendance", label: "打卡", icon: "clock" },
      { path: "/logs", label: "日誌", icon: "file", via: "leave-proxy" },
      { path: "/my-cases", label: "案場", icon: "folder" },
      { path: "/field-reports", label: "回報", icon: "list" },
      { path: "/field-reports/new", label: "新增", icon: "plus" },
      { path: "/leaves", label: "請假", icon: "clock" },
    ],
  },
  office_staff: {
    // 薪資:規則與假日助理都能改;金額要核定人授權(頁內自己判斷)。手機不加 tab。
    desktop: [
      { path: "/dashboard" },
      { path: "/cases" },
      { path: "/approvals", label: "待審核", badge: "approvals" },
      { path: "/logs" },
      LEAVES,
      ...HR_GROUP,
      ...MANAGER_SECONDARY,
    ],
    mobile: [
      { path: "/dashboard", label: "首頁", icon: "home" },
      { path: "/cases", label: "案件", icon: "folder" },
      { path: "/approvals", label: "待審核", icon: "check" },
      { path: "/field-reports", label: "現場", icon: "camera" },
      { path: "/staff", label: "人員", icon: "users" },
    ],
  },
};

function slotVisible(slot: Slot, input: NavInput): boolean {
  const page = pageByPath(slot.path);
  if (!page) return false;
  if (slot.via === "leave-proxy") return input.proxyActive || input.perms.has(page.perm);
  return input.perms.has(page.perm);
}

export function buildNav(input: NavInput): NavResult {
  const layout = (NAV_LAYOUTS as Record<string, NavLayout | undefined>)[input.role ?? ""];
  const badges = { approvals: input.approvalsBadge, leaves: input.leavesBadge };

  const desktopNav: DesktopLink[] = [];
  // 全部功能:認得的角色都有,放最前面(其餘各格的順序、名稱不變)
  if (layout) desktopNav.push({ href: ALL_MODULES_PATH, label: ALL_MODULES_TITLE, icon: "grid" });
  for (const slot of layout?.desktop ?? []) {
    if (!slotVisible(slot, input)) continue;
    const link: DesktopLink = {
      href: slot.path,
      label: slot.label ?? pageByPath(slot.path)!.navLabel,
    };
    if (slot.badge) link.badge = badges[slot.badge];
    if (slot.tier) link.tier = slot.tier;
    if (slot.group) link.group = slot.group;
    desktopNav.push(link);
  }

  // 角色預設以外多出來的功能(個人開通、系統管理者的「系統監控」)接在最後面。
  // 手機底部的格數固定,不加 — 之後的改版再處理。
  const inLayout = new Set((layout?.desktop ?? []).map((s) => s.path));
  const roleDefaults = new Set(roleDefaultPerms(input.role));
  for (const m of MODULES) {
    if (m.nav === false || inLayout.has(m.path)) continue;
    const perm = modPerm(m.key);
    if (!input.perms.has(perm) || roleDefaults.has(perm)) continue;
    desktopNav.push({ href: m.path, label: m.short ?? m.title, tier: "secondary" });
  }

  const mobileTabs: BottomTab[] = [];
  for (const slot of layout?.mobile ?? []) {
    if (!slotVisible(slot, input)) continue;
    mobileTabs.push({ href: slot.path, label: slot.label, icon: slot.icon });
  }

  return { desktopNav, mobileTabs };
}
