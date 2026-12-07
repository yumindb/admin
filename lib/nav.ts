import type { BottomTab } from "@/components/bottom-tab-nav";
import type { DesktopLink } from "@/components/desktop-nav";

/**
 * 導覽列(桌機頂部 + 手機底部)的內容。
 *
 * 2026-12 模組化第一步:下面的 navByRole 是從 app/(app)/layout.tsx **原封不動**搬過來的
 * (每個角色一份寫死的清單),用它的輸出產生 lib/__tests__/fixtures/nav-baseline.json。
 * 之後改成由功能清單(lib/modules.ts)+ 有效權限產生時,那份基準檔一個字都不能變。
 */
export type NavInput = {
  role: string | undefined;
  /** SYSTEM_ADMIN_USERNAMES 名單上的人(顧問)— 多一個「系統監控」 */
  systemAdmin: boolean;
  approvalsBadge: number;
  leavesBadge: number;
  /** 現場人員正在當請假代理人(要能進日誌) */
  proxyActive: boolean;
};

export type NavResult = {
  desktopNav: DesktopLink[];
  mobileTabs: BottomTab[];
};

export function buildNav(input: NavInput): NavResult {
  const { desktopNav, mobileTabs } = navByRole(
    input.role,
    input.approvalsBadge,
    input.leavesBadge,
    input.proxyActive,
  );
  // 系統監控只給 SYSTEM_ADMIN_USERNAMES 名單上的人(顧問),其他人完全看不到入口
  if (input.systemAdmin) {
    desktopNav.push({ href: "/system", label: "系統監控", tier: "secondary" });
  }
  return { desktopNav, mobileTabs };
}

function navByRole(
  role: string | undefined,
  approvalsBadge: number,
  leavesBadge: number,
  /** 現場人員正在當請假代理人(要能進日誌) */
  proxyActive = false,
): {
  desktopNav: DesktopLink[];
  mobileTabs: BottomTab[];
} {
  // 請假 desktop 連結 — 所有角色都看得到(label 帶 badge);field_assistant 沒有簽人,但要能送
  const leavesLink: DesktopLink = {
    href: "/leaves",
    label: "請假",
    badge: leavesBadge,
  };

  switch (role) {
    case "site_supervisor":
      return {
        // 2026-09-09:「待複核」拿掉 — 主任複核關從沒啟用過,那一頁永遠是空的;
        // 位置換成「請假」(主任要簽現場人員的假單,以前手機版沒有入口)。
        // 2026-09-26:9 項一排放不下 → 每天用的直接放,其餘 secondary(寬螢幕直接放、窄的收「更多」)。
        desktopNav: [
          { href: "/logs", label: "日誌" },
          { href: "/attendance", label: "打卡" },
          { href: "/field-reports", label: "現場回報" },
          { href: "/my-cases", label: "我的案場" },
          leavesLink,
          { href: "/approvals/history", label: "我簽過的", tier: "secondary" },
          // 排班唯讀:主任要知道工班誰哪天在哪個工地(自己的班在打卡頁也看得到)
          { href: "/schedule", label: "排班", tier: "secondary" },
          { href: "/cases", label: "案件總覽", tier: "secondary" },
          { href: "/reports", label: "報表", tier: "secondary" },
        ],
        // 手機:核心 4 個 tab。案件總覽在桌機 nav 可看,手機則透過日誌/打卡 → 案件 link 進入。
        mobileTabs: [
          { href: "/attendance", label: "打卡", icon: "clock" },
          { href: "/logs", label: "日誌", icon: "file" },
          { href: "/field-reports", label: "回報", icon: "camera" },
          { href: "/leaves", label: "請假", icon: "check" },
        ],
      };
    case "reviewer":
      // 審閱人(2026-09-13):加簽跟流程無關、簽不簽隨意 → 不掛紅色待辦數字。
      // 其餘唯讀,不給儀表板 / 人員 / 報表。
      return {
        desktopNav: [
          { href: "/approvals", label: "加簽" },
          { href: "/approvals/history", label: "我簽過的" },
          { href: "/logs", label: "日誌" },
          { href: "/cases", label: "案件總覽" },
          leavesLink,
        ],
        mobileTabs: [
          { href: "/approvals", label: "加簽", icon: "check" },
          { href: "/logs", label: "日誌", icon: "file" },
          { href: "/cases", label: "案件", icon: "folder" },
          { href: "/leaves", label: "請假", icon: "clock" },
        ],
      };
    case "owner":
      return {
        // 2026-09-26:12 項一排放不下 → 人員 / 排班 / 薪資收成「人事 ▾」;
        // 我簽過的 / 現場回報 / 報表是 secondary(寬螢幕直接放、窄的收「更多 ▾」)。
        desktopNav: [
          { href: "/dashboard", label: "儀表板" },
          { href: "/approvals", label: "待核定", badge: approvalsBadge },
          { href: "/cases", label: "案件總覽" },
          { href: "/logs", label: "日誌" },
          leavesLink,
          { href: "/payroll/attendance", label: "出勤登記", group: "人事" },
          { href: "/payroll", label: "薪資", group: "人事" },
          { href: "/staff", label: "人員管理", group: "人事" },
          { href: "/schedule", label: "排班", group: "人事" },
          { href: "/approvals/history", label: "我簽過的", tier: "secondary" },
          { href: "/field-reports", label: "現場回報", tier: "secondary" },
          { href: "/reports", label: "報表", tier: "secondary" },
        ],
        // 2026-07-07:老闆手機版原本沒有「回報」入口(桌機 nav 有、頁面權限也開,
        // 只漏了 tab),Phil 在手機上等於看不到也不能建現場回報 — 補上,共 6 tab。
        mobileTabs: [
          { href: "/dashboard", label: "首頁", icon: "home" },
          { href: "/approvals", label: "待核定", icon: "check" },
          { href: "/cases", label: "案件", icon: "folder" },
          { href: "/logs", label: "日誌", icon: "file" },
          { href: "/field-reports", label: "回報", icon: "camera" },
          { href: "/staff", label: "人員", icon: "users" },
        ],
      };
    case "field_assistant":
      // 2026-09:主任請假指定的代理人,代理期間多一個「代理日誌」(平常沒有日誌入口)
      return {
        desktopNav: [
          { href: "/attendance", label: "打卡" },
          ...(proxyActive ? [{ href: "/logs", label: "代理日誌" }] : []),
          { href: "/my-cases", label: "我的案場" },
          { href: "/field-reports", label: "我的回報" },
          { href: "/field-reports/new", label: "新增回報" },
          leavesLink,
        ],
        mobileTabs: [
          { href: "/attendance", label: "打卡", icon: "clock" },
          ...(proxyActive
            ? [{ href: "/logs", label: "日誌", icon: "file" } as const]
            : []),
          { href: "/my-cases", label: "案場", icon: "folder" },
          { href: "/field-reports", label: "回報", icon: "list" },
          { href: "/field-reports/new", label: "新增", icon: "plus" },
          { href: "/leaves", label: "請假", icon: "clock" },
        ],
      };
    case "office_staff":
      return {
        // 2026-09-26:12 項一排放不下 → 人員 / 排班 / 薪資收成「人事 ▾」;
        // 我簽過的 / 現場回報 / 報表是 secondary(寬螢幕直接放、窄的收「更多 ▾」)。
        // 薪資(Phase A):規則與假日助理都能改;金額要老闆授權(頁內自己判斷)。手機不加 tab。
        desktopNav: [
          { href: "/dashboard", label: "儀表板" },
          { href: "/cases", label: "案件總覽" },
          { href: "/approvals", label: "待審核", badge: approvalsBadge },
          { href: "/logs", label: "日誌" },
          leavesLink,
          { href: "/payroll/attendance", label: "出勤登記", group: "人事" },
          { href: "/payroll", label: "薪資", group: "人事" },
          { href: "/staff", label: "人員管理", group: "人事" },
          { href: "/schedule", label: "排班", group: "人事" },
          { href: "/approvals/history", label: "我簽過的", tier: "secondary" },
          { href: "/field-reports", label: "現場回報", tier: "secondary" },
          { href: "/reports", label: "報表", tier: "secondary" },
        ],
        mobileTabs: [
          { href: "/dashboard", label: "首頁", icon: "home" },
          { href: "/cases", label: "案件", icon: "folder" },
          { href: "/approvals", label: "待審核", icon: "check" },
          { href: "/field-reports", label: "現場", icon: "camera" },
          { href: "/staff", label: "人員", icon: "users" },
        ],
      };
    default:
      return { desktopNav: [], mobileTabs: [] };
  }
}
