import type { BottomTab, IconName } from "@/components/bottom-tab-nav";
import type { NavPage, NavZone } from "@/lib/nav-locate";
import {
  ALL_MODULES_PATH,
  HOME_TITLE,
  MODULES,
  modPerm,
  pageByPath,
  type ModuleZone,
  hasPagePerm,
} from "@/lib/modules";
import type { PermSet } from "@/lib/perms/effective";
import type { UserRole } from "@/lib/types";

/**
 * 導覽列(桌機頂部 + 手機底部)的內容 — 由功能清單(lib/modules.ts)+ 這個人的有效權限產生。
 *
 * 2026-12-10 改版(Evelyn 從三個版本裡選定:電腦「兩層」、手機「常用 4 格＋全部」):
 *
 * 電腦 — 規則只有一條,每個角色都一樣:
 *   - 上層(深藍那條)只放**分區**:現場、工務、人事、財務(系統管理者多一個「系統」)。
 *     「財務」2026-12-13 加(財務系統第 1 步),只有開通財務系統的人看得到。
 *     分區與「全部功能」頁是同一套(功能清單的 zone),順序固定。
 *   - 下層(白色那條)列出**目前這一區**的頁。每一區裡頁的順序也是固定的(ZONE_PAGES),
 *     不分角色;這個人沒有權限的頁不出現,整區都沒有就整區不出現。
 *   - 全部加起來不超過 FLAT_MAX 頁的人不分層,直接攤成一排(2027-01 起每個角色都超過,都是兩層)。
 *   - 角色只影響「叫什麼」(待核定 / 待審核 / 加簽)與紅色數字掛不掛,不影響順序。
 *   - 個人開通的功能會出現在它那一區;清單裡新加、還沒排位置的功能接在那一區最後面。
 *
 * 手機 — 底部固定「這個角色每天用的 4 格 ＋ 全部」(MOBILE_TABS)。「全部」是全部功能頁。
 *   現場人員當請假代理人的期間多一格「日誌」(暫時的,代理結束就消失)。
 *
 * 改版前是「每個角色一套排法」(順序各自不同、放不下的收進「人事 ▾」「更多 ▾」)。
 * lib/__tests__/fixtures/nav-baseline.json 釘住每個角色現在的輸出,
 * lib/__tests__/nav.test.ts 另外寫明每個角色看得到哪些頁 — 改導覽列時兩邊都要看。
 */
export type NavInput = {
  role: string | undefined;
  /** 這個人的有效權限(lib/perms 的 effectivePerms / getPerms) */
  perms: PermSet;
  approvalsBadge: number;
  leavesBadge: number;
  /** 輪到這個人簽的加班單;沒給 = 0 */
  overtimeBadge?: number;
  /** 輪到這個人處理的預支、津貼;沒給 = 0 */
  requestsBadge?: number;
  /** 等這個人簽收的離職單;沒給 = 0 */
  leavingBadge?: number;
  /** 報到與員工資料等這個人處理的;沒給 = 0 */
  onboardingBadge?: number;
  /** 自己要上傳、要簽的,加上等這個人確認的證照;沒給 = 0 */
  certsBadge?: number;
  /** 等核定人核定的職等;沒給 = 0 */
  gradesBadge?: number;
  /** 出工核對:等這個人確認的人次與補打卡;沒給 = 0 */
  dayCheckBadge?: number;
  /** 現場人員正在當請假代理人(要能進日誌) */
  proxyActive: boolean;
  /** 打卡功能開著沒(lib/attendance/settings.ts);沒給 = 開 */
  punchOn?: boolean;
};

export type NavResult = {
  /** 桌機:分區 → 這一區的頁 */
  zones: NavZone[];
  /** true = 頁數少,桌機不分層、直接攤成一排 */
  flat: boolean;
  mobileTabs: BottomTab[];
};

/** 導覽列上的分區(「個人」不在導覽列:消息、我的帳號在右上角) */
export const NAV_ZONE_ORDER = ["ai", "field", "office", "hr", "finance", "system"] as const satisfies
  readonly ModuleZone[];
export type NavZoneKey = (typeof NAV_ZONE_ORDER)[number];

/** 導覽列上的分區名稱(兩個字;全部功能頁用 ZONE_LABEL 的全名) */
export const ZONE_NAV_LABEL: Record<NavZoneKey, string> = {
  ai: "AI 問答",
  field: "現場",
  office: "工務",
  hr: "人事",
  finance: "財務",
  system: "系統",
};

/**
 * 只有一頁、自己就是一格的分區(2026-12-16):桌機上層直接是那一頁的連結(帶圖示),
 * 點了不會出現第二排。AI 問答 Phil 會常用,不收在「工務」底下。
 */
export const STANDALONE_ZONES: ReadonlySet<NavZoneKey> = new Set<NavZoneKey>(["ai"]);

/** 全部的頁不超過這個數字 → 桌機不分層 */
export const FLAT_MAX = 6;

/** "hr" = 人事那幾個加起來(手機只有一格的時候) */
type BadgeSource = "approvals" | "leaves" | "overtime" | "requests" | "leaving" | "onboarding" | "certs" | "grades" | "dayCheck" | "hr";

type Slot = {
  /** 清單裡某一頁的網址 */
  path: string;
  /** 某些角色看到的名稱不一樣;沒寫就用清單的名稱 */
  labels?: Partial<Record<UserRole, string>>;
  /**
   * 不看權限、看當下的狀況才出現的格子:
   *   "leave-proxy" = 現場人員被主任指定為請假代理人的期間(權限由假單而來,資料庫規則另外有擋)
   */
  via?: "leave-proxy";
  /** 導覽列上的短名稱(每個角色都一樣);沒寫就用清單的名稱 */
  label?: string;
  /** 左側選單裡的哪一組;空字串 = 不屬於任何一組 */
  group?: string;
  /** 掛哪一個紅色待辦數字 */
  badge?: BadgeSource;
  /** 紅色數字只給這些角色;沒寫 = 都給 */
  badgeRoles?: readonly UserRole[];
};

/**
 * 每一區裡的頁與順序 — 每個角色都一樣。
 * 一格 = 功能清單裡的一頁;沒有那一頁權限的人看不到那一格。
 */
export const ZONE_PAGES: Record<NavZoneKey, readonly Slot[]> = {
  // AI 問答(2026-12-13 上線,12-16 獨立成一區):只有核定人與系統管理者
  ai: [{ path: "/ask" }],
  field: [
    { path: "/attendance" },
    { path: "/day-check", badge: "dayCheck" },
    // 現場人員平常沒有日誌入口;請假代理期間才出現,名稱寫「代理日誌」(單獨打開施工日誌的照一般名稱)
    { path: "/logs", via: "leave-proxy", labels: { field_assistant: "代理日誌" } },
    // 現場人員只看得到自己送的
    { path: "/field-reports", labels: { field_assistant: "我的回報" } },
    { path: "/my-cases" },
  ],
  office: [
    { path: "/dashboard" },
    {
      path: "/approvals",
      labels: { owner: "待核定", office_staff: "待審核", reviewer: "加簽" },
      badge: "approvals",
      // 審閱人的加簽跟流程無關、簽不簽隨意 → 不掛紅色待辦數字
      badgeRoles: ["owner", "office_staff"],
    },
    { path: "/cases" },
    { path: "/approvals/history" },
    { path: "/reports" },
    // 投標估價(2026-12-20,Phil 的投標估價系統接進來的第一版)
    { path: "/bid" },
  ],
  hr: [
    // 2026-12-21 Evelyn:照操作流程排、分組 — 平常記出勤 → 每個月算薪水 → 不常動的設定。
    // 原本月結、加減項、規則都收在「薪資」一頁裡,要多點一層;現在直接列在左側選單(components/side-menu.tsx),/payroll 只負責轉址
    { path: "/payroll/attendance", group: "出勤與申請" },
    { path: "/leaves", badge: "leaves", group: "出勤與申請" },
    { path: "/overtime", badge: "overtime", group: "出勤與申請" },
    { path: "/requests", badge: "requests", group: "出勤與申請" },
    { path: "/certs", badge: "certs", group: "出勤與申請" },
    { path: "/leaving", badge: "leaving", group: "出勤與申請" },
    { path: "/schedule", group: "出勤與申請" },
    // 三步都是金額 → 沒有 payroll.money 的助理看不到這一組
    { path: "/payroll/items", group: "每月薪資" },
    { path: "/payroll/close", group: "每月薪資" },
    // 會計、協理不一定有薪資金額的權限,兩張總表另外開(payroll.totals)
    { path: "/payroll/slips", group: "每月薪資" },
    { path: "/payroll/yearly", group: "每月薪資" },
    { path: "/staff", group: "人員與設定" },
    { path: "/onboarding", badge: "onboarding", group: "人員與設定" },
    { path: "/staff/grades", badge: "grades", group: "人員與設定" },
    { path: "/staff/places", group: "人員與設定" },
    { path: "/payroll/settings", label: "薪資規則", group: "人員與設定" },
    { path: "/payroll/holidays", group: "人員與設定" },
    // 員工自己的:打卡紀錄、薪資單、請假(2026-12-23;原本這一格是「我的薪資單」)
    { path: "/me", group: "" },
  ],
  // 財務系統第 1 步:Phil 的財務系統原樣接進來,整套在一頁裡(裡面有它自己的分頁)
  finance: [{ path: "/finance" }],
  // 帳號管理:核定人與辦公室助理;後台各頁:核定人與系統管理者(2026-12-21 Evelyn:分頁直接放上排);
  // 系統監控:只有系統管理者名單,裡面自己有分頁
  system: [
    { path: "/accounts" },
    { path: "/admin/roles" },
    { path: "/admin/activity" },
    { path: "/admin/settings" },
    { path: "/admin/records" },
    { path: "/system" },
  ],
};

type MobileSlot = Slot & { label: string; icon: IconName };

/**
 * 手機底部:每個角色每天用的 4 格(最後再接一格「全部」)。
 * 現場人員、工地主任(2026-12-23):第一格是「首頁」(/home,其他功能都收在那一頁),所以不再接「全部」。
 * 現場人員的「日誌」只有請假代理期間才出現,那段時間多一格。
 */
export const MOBILE_TABS: Record<UserRole, readonly MobileSlot[]> = {
  site_supervisor: [
    // 請假、加班收進首頁,待簽的數字跟著掛在首頁
    { path: ALL_MODULES_PATH, label: HOME_TITLE, icon: "home", badge: "hr" },
    { path: "/attendance", label: "打卡", icon: "clock" },
    { path: "/logs", label: "日誌", icon: "file" },
    { path: "/field-reports", label: "回報", icon: "camera" },
  ],
  reviewer: [
    { path: "/approvals", label: "加簽", icon: "check" },
    { path: "/logs", label: "日誌", icon: "file" },
    { path: "/cases", label: "案件", icon: "folder" },
    { path: "/leaves", label: "請假", icon: "clock", badge: "leaves" },
  ],
  owner: [
    { path: "/dashboard", label: "首頁", icon: "home" },
    { path: "/approvals", label: "待核定", icon: "check", badge: "approvals" },
    // 有 AI 問答權限才出現(那時核定人是 5 格＋全部)
    { path: "/ask", label: "AI 問答", icon: "sparkles" },
    { path: "/cases", label: "案件", icon: "folder" },
    { path: "/logs", label: "日誌", icon: "file" },
  ],
  field_assistant: [
    { path: ALL_MODULES_PATH, label: HOME_TITLE, icon: "home", badge: "hr" },
    { path: "/attendance", label: "打卡", icon: "clock" },
    { path: "/logs", label: "日誌", icon: "file", via: "leave-proxy" },
    { path: "/field-reports", label: "回報", icon: "camera" },
    { path: "/my-cases", label: "案場", icon: "folder" },
  ],
  office_staff: [
    { path: "/dashboard", label: "首頁", icon: "home" },
    { path: "/approvals", label: "待審核", icon: "check", badge: "approvals" },
    { path: "/cases", label: "案件", icon: "folder" },
    { path: "/field-reports", label: "現場", icon: "camera" },
  ],
};

/** 手機底部最後一格 */
export const MOBILE_ALL_LABEL = "全部";

function slotVisible(slot: Slot, input: NavInput): boolean {
  if (slot.path === ALL_MODULES_PATH) return true; // 功能的目錄,不看權限
  const page = pageByPath(slot.path);
  if (!page) return false;
  if (slot.via === "leave-proxy") {
    // 代理只發生在現場人員身上;其他角色照權限
    return (
      (input.role === "field_assistant" && input.proxyActive) || hasPagePerm(page, input.perms)
    );
  }
  return hasPagePerm(page, input.perms);
}

function badgeOf(slot: Slot, input: NavInput): number {
  if (!slot.badge) return 0;
  if (slot.badgeRoles && !(slot.badgeRoles as readonly string[]).includes(input.role ?? "")) {
    return 0;
  }
  const overtime = input.overtimeBadge ?? 0;
  const requests = input.requestsBadge ?? 0;
  const leaving = input.leavingBadge ?? 0;
  const onboarding = input.onboardingBadge ?? 0;
  const certs = input.certsBadge ?? 0;
  const grades = input.gradesBadge ?? 0;
  const dayCheck = input.dayCheckBadge ?? 0;
  switch (slot.badge) {
    case "approvals":
      return input.approvalsBadge;
    case "leaves":
      return input.leavesBadge;
    case "overtime":
      return overtime;
    case "requests":
      return requests;
    case "leaving":
      return leaving;
    case "onboarding":
      return onboarding;
    case "certs":
      return certs;
    case "grades":
      return grades;
    case "dayCheck":
      return dayCheck;
    case "hr":
      return input.leavesBadge + overtime + requests + leaving + onboarding + certs + grades + dayCheck;
  }
}

/** 打卡功能關掉時,打卡頁只剩班表與排休,導覽列上改叫這個 */
export const PUNCH_OFF_LABEL = "我的班表";

export function buildNav(input: NavInput): NavResult {
  const role = input.role as UserRole | undefined;

  const punchOff = input.punchOn === false;

  const zones: NavZone[] = [];
  for (const zone of NAV_ZONE_ORDER) {
    const pages: NavPage[] = [];
    const placed = new Set<string>();
    for (const slot of ZONE_PAGES[zone]) {
      // 功能的入口或底下任何一頁排了位置,就算排過(薪資只排子頁,沒有排入口)
      placed.add(pageByPath(slot.path)?.module.key ?? slot.path);
      if (!slotVisible(slot, input)) continue;
      const link: NavPage = {
        href: slot.path,
        label:
          punchOff && slot.path === "/attendance"
            ? PUNCH_OFF_LABEL
            : ((role && !(slot.via && input.perms.has(pageByPath(slot.path)!.perm)) && slot.labels?.[role]) ||
              slot.label ||
              pageByPath(slot.path)!.navLabel),
      };
      if (slot.group !== undefined) link.group = slot.group;
      const badge = badgeOf(slot, input);
      if (badge > 0) link.badge = badge;
      pages.push(link);
    }
    // 清單裡有、這裡還沒排位置的功能(新加的)→ 接在它那一區最後面,不會漏掉
    for (const m of MODULES) {
      if (m.nav === false || m.zone !== zone || placed.has(m.key)) continue;
      if (!input.perms.has(modPerm(m.key))) continue;
      pages.push({ href: m.path, label: m.short ?? m.title });
    }
    if (pages.length === 0) continue;
    // 頁數不多(工地主任、現場人員、審閱人)或有小標的組不到兩組,就不分組:幾頁而已,加小標反而囉嗦
    if (pages.length < 8 || new Set(pages.map((p) => p.group).filter(Boolean)).size < 2) {
      for (const p of pages) delete p.group;
    }
    const navZone: NavZone = { key: zone, label: ZONE_NAV_LABEL[zone], pages };
    if (STANDALONE_ZONES.has(zone)) navZone.standalone = true;
    zones.push(navZone);
  }
  const total = zones.reduce((n, z) => n + z.pages.length, 0);

  const mobileTabs: BottomTab[] = [];
  const mobile = role ? (MOBILE_TABS as Record<string, readonly MobileSlot[] | undefined>)[role] : undefined;
  for (const slot of mobile ?? []) {
    if (!slotVisible(slot, input)) continue;
    // 打卡關掉時不佔手機底部那一格;班表從「首頁」進去
    if (punchOff && slot.path === "/attendance") continue;
    const tab: BottomTab = { href: slot.path, label: slot.label, icon: slot.icon };
    const badge = badgeOf(slot, input);
    if (badge > 0) tab.badge = badge;
    mobileTabs.push(tab);
  }
  // 「全部」:認得的角色都有,不看權限(它是功能的目錄,不是一個功能)
  if (mobile && !mobile.some((s) => s.path === ALL_MODULES_PATH)) mobileTabs.push({ href: ALL_MODULES_PATH, label: MOBILE_ALL_LABEL, icon: "grid" });

  return { zones, flat: total <= FLAT_MAX, mobileTabs };
}
