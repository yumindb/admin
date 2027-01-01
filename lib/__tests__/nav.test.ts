import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { locate } from "../nav-locate";
import {
  buildNav,
  FLAT_MAX,
  MOBILE_ALL_LABEL,
  MOBILE_TABS,
  NAV_ZONE_ORDER,
  ZONE_PAGES,
} from "../nav";
import { ZONE_ORDER } from "../module-cards";
import { ALL_MODULES_PATH, MODULES, pageByPath, roleDefaultPerms } from "../modules";
import { effectivePerms, type PermOverride } from "../perms/effective";

/** 基準檔的一組輸入 */
type BaselineInput = {
  role: string;
  systemAdmin: boolean;
  proxyActive: boolean;
  approvalsBadge: number;
  leavesBadge: number;
};

/** 角色 + 系統管理者 →(加上個人開通 / 關閉的)有效權限 → 導覽列 */
function navFor(input: BaselineInput, overrides: PermOverride[] = []) {
  return buildNav({
    role: input.role,
    perms: effectivePerms({ role: input.role, systemAdmin: input.systemAdmin, overrides }),
    approvalsBadge: input.approvalsBadge,
    leavesBadge: input.leavesBadge,
    proxyActive: input.proxyActive,
  });
}

const plain = (role: string, extra: Partial<BaselineInput> = {}): BaselineInput => ({
  role,
  systemAdmin: false,
  proxyActive: false,
  approvalsBadge: 0,
  leavesBadge: 0,
  ...extra,
});

/** 分區 → 這一區的網址 */
const hrefsByZone = (nav: ReturnType<typeof buildNav>) =>
  Object.fromEntries(nav.zones.map((z) => [z.key, z.pages.map((p) => p.href)]));

/**
 * 導覽列基準測試。
 *
 * fixtures/nav-baseline.json 釘住每一種組合的完整輸出:
 * 五個角色 + 不認得的角色 × 代理中 / 否 × 系統管理者 / 否 × 有 / 沒有待辦數字。
 * 重構導覽列的程式時,這份輸出(分區、頁、順序、名稱、紅色數字)都要一模一樣。
 *
 * 2026-12-10 重產過一次:導覽列從「每個角色一套排法＋人事 ▾／更多 ▾」改成
 * 「電腦兩層(分區 → 頁)、手機常用 4 格＋全部」。改版前後每個角色看得到的頁一樣,
 * 只少了現場人員的「新增回報」那一格(回報頁上的「新回報」按鈕取代)。
 *
 * 2026-12-21 重產:人事照操作流程分組(出勤 → 每月薪資 → 人員與設定),月結、加減項、薪資單、規則、假日
 * 從「薪資」裡面搬出來直接排;「薪資單」改叫「我的薪資單」,排最後。
 *
 * 2026-12-23 重產:現場人員、工地主任的手機第一格改「首頁」(大圖示首頁),請假收進首頁、不再有「全部」;
 * 「我的薪資單」那一格換成「我的資料」(打卡紀錄、薪資單、請假)。
 * 2027-01-01 重產:「薪資單」改叫「每月薪資總表」,登記的會計、協理也看得到。
 * 同一天再重產:人事的「人員與設定」多一頁「打卡地點」(辦公室助理與核定人)。
 *
 * 2027-01-01 重產:核定人多「年度薪資總表」「日薪職等」(登記成會計、協理的人也自動開通)。
 *
 * 真的要改導覽列時:先改程式、確認差異是你要的,再用
 *   WRITE_NAV_BASELINE=1 npx vitest run lib/__tests__/nav.test.ts
 * 重產基準檔,並在 commit 訊息寫清楚改了什麼。
 */
const FIXTURE = join(__dirname, "fixtures", "nav-baseline.json");

const ROLES = [
  "field_assistant",
  "site_supervisor",
  "office_staff",
  "reviewer",
  "owner",
  "unknown_role",
] as const;

function cases(): { name: string; input: BaselineInput }[] {
  const out: { name: string; input: BaselineInput }[] = [];
  for (const role of ROLES) {
    for (const systemAdmin of [false, true]) {
      for (const proxyActive of [false, true]) {
        for (const [approvalsBadge, leavesBadge] of [
          [0, 0],
          [3, 2],
        ]) {
          out.push({
            name: `${role}|admin=${systemAdmin}|proxy=${proxyActive}|badges=${approvalsBadge},${leavesBadge}`,
            input: { role, systemAdmin, proxyActive, approvalsBadge, leavesBadge },
          });
        }
      }
    }
  }
  return out;
}

describe("導覽列:每個角色的輸出跟基準檔一模一樣", () => {
  const all = cases();

  if (process.env.WRITE_NAV_BASELINE === "1") {
    it("重產基準檔", () => {
      const data: Record<string, unknown> = {};
      for (const c of all) data[c.name] = navFor(c.input);
      writeFileSync(FIXTURE, JSON.stringify(data, null, 2) + "\n");
    });
    return;
  }

  it("基準檔存在,而且涵蓋所有組合", () => {
    expect(existsSync(FIXTURE)).toBe(true);
    const baseline = JSON.parse(readFileSync(FIXTURE, "utf8"));
    expect(Object.keys(baseline).sort()).toEqual(all.map((c) => c.name).sort());
  });

  const baseline: Record<string, unknown> = existsSync(FIXTURE)
    ? JSON.parse(readFileSync(FIXTURE, "utf8"))
    : {};
  for (const c of all) {
    it(c.name, () => {
      // 過一次 JSON:基準檔裡沒有 undefined 的欄位
      expect(JSON.parse(JSON.stringify(navFor(c.input)))).toEqual(baseline[c.name]);
    });
  }
});

describe("導覽列:每個角色在電腦上看得到哪些頁(寫明,方便對照)", () => {
  const MANAGER = {
    field: ["/day-check", "/logs", "/field-reports"],
    office: ["/dashboard", "/approvals", "/cases", "/approvals/history", "/reports"],
    hr: [
      "/payroll/attendance",
      "/leaves",
      "/overtime",
      "/requests",
      "/certs",
      "/leaving",
      "/schedule",
      "/payroll/items",
      "/payroll/close",
      "/payroll/slips",
      "/payroll/yearly",
      "/staff",
      "/onboarding",
      "/staff/grades",
      "/staff/places",
      "/payroll/settings",
      "/payroll/holidays",
    ],
  };
  const MONEY = ["/payroll/items", "/payroll/close", "/payroll/slips", "/payroll/yearly", "/staff/grades"];

  /** 「系統」分區(2026-12-21):帳號管理助理也有;後台各頁直接排在上排,只有核定人與系統管理者 */
  const CONSOLE = ["/accounts", "/admin/roles", "/admin/activity", "/admin/settings", "/admin/records"];

  it("核定人、辦公室助理:三區順序一模一樣(沒有薪資權限的助理少「每月薪資」四頁與日薪職等),「系統」都有帳號管理;核定人最前面多一格獨立的 AI 問答,工務多一頁「投標估價」,另多「財務」與後台各頁", () => {
    const owner = navFor(plain("owner"));
    expect(hrefsByZone(owner)).toEqual({
      ai: ["/ask"],
      ...MANAGER,
      office: [...MANAGER.office, "/bid"],
      finance: ["/finance"],
      system: CONSOLE,
    });
    expect(owner.zones.map((z) => z.key)).toEqual(["ai", "field", "office", "hr", "finance", "system"]);
    // 獨立一格:桌機上層直接連到 /ask,不是分區
    expect(owner.zones[0]).toMatchObject({ standalone: true, label: "AI 問答" });
    expect(owner.zones.slice(1).every((z) => !z.standalone)).toBe(true);
    // 助理多「打卡」與「我的資料」(核定人通常不打卡、沒有薪資單)
    expect(hrefsByZone(navFor(plain("office_staff")))).toEqual({
      ...MANAGER,
      field: ["/attendance", ...MANAGER.field],
      hr: [...MANAGER.hr.filter((p) => !MONEY.includes(p)), "/me"],
      system: ["/accounts"],
    });
    expect(navFor(plain("owner")).flat).toBe(false);
  });

  it("人事分組:出勤與申請 → 每月薪資→ 人員與設定;頁少的人不分組", () => {
    const hr = (role: string) => navFor(plain(role)).zones.find((z) => z.key === "hr")!.pages;
    expect(hr("owner").map((p) => [p.group, p.label])).toEqual([
      ["出勤與申請", "出勤登記"],
      ["出勤與申請", "請假"],
      ["出勤與申請", "加班"],
      ["出勤與申請", "預支與津貼"],
      ["出勤與申請", "證照與守則"],
      ["出勤與申請", "離職"],
      ["出勤與申請", "排班"],
      ["每月薪資", "加減項與勞健保"],
      ["每月薪資", "月結"],
      ["每月薪資", "每月薪資總表"],
      ["每月薪資", "年度薪資總表"],
      ["人員與設定", "人員管理"],
      ["人員與設定", "報到"],
      ["人員與設定", "日薪職等"],
      ["人員與設定", "打卡地點"],
      ["人員與設定", "薪資規則"],
      ["人員與設定", "假日行事曆"],
    ]);
    expect(hr("office_staff").at(-1)).toEqual({ href: "/me", label: "我的資料", group: "" });
    for (const role of ["site_supervisor", "field_assistant", "reviewer"]) {
      expect(hr(role).every((p) => p.group === undefined), role).toBe(true);
    }
  });

  it("財務系統個人開通給辦公室助理之後,他也多一區「財務」;個人關閉的核定人就沒有", () => {
    const granted = buildNav({
      role: "office_staff",
      perms: effectivePerms({
        role: "office_staff",
        overrides: [{ perm_key: "mod.finance", effect: "grant" }],
      }),
      approvalsBadge: 0,
      leavesBadge: 0,
      proxyActive: false,
    });
    expect(hrefsByZone(granted).finance).toEqual(["/finance"]);
    expect(granted.zones.map((z) => z.label)).toEqual(["現場", "工務", "人事", "財務", "系統"]);

    const denied = buildNav({
      role: "owner",
      perms: effectivePerms({
        role: "owner",
        overrides: [{ perm_key: "mod.finance", effect: "deny" }],
      }),
      approvalsBadge: 0,
      leavesBadge: 0,
      proxyActive: false,
    });
    expect(hrefsByZone(denied).finance).toBeUndefined();
  });

  it("工地主任:三區 14 頁", () => {
    const nav = navFor(plain("site_supervisor"));
    expect(hrefsByZone(nav)).toEqual({
      field: ["/attendance", "/day-check", "/logs", "/field-reports", "/my-cases"],
      office: ["/cases", "/approvals/history", "/reports"],
      hr: ["/leaves", "/overtime", "/requests", "/certs", "/schedule", "/me"],
    });
    expect(nav.flat).toBe(false);
  });

  it("審閱人:10 頁,分兩層(攤成一排會跟右邊的圖示重疊)", () => {
    const nav = navFor(plain("reviewer"));
    expect(hrefsByZone(nav)).toEqual({
      field: ["/logs"],
      office: ["/approvals", "/cases", "/approvals/history"],
      hr: ["/leaves", "/overtime", "/requests", "/certs", "/leaving", "/onboarding"],
    });
    expect(nav.flat).toBe(false);
  });

  it("現場人員:8 頁,分兩層;當請假代理人的期間多一格「代理日誌」", () => {
    const nav = navFor(plain("field_assistant"));
    expect(hrefsByZone(nav)).toEqual({
      field: ["/attendance", "/field-reports", "/my-cases"],
      hr: ["/leaves", "/overtime", "/requests", "/certs", "/me"],
    });
    expect(nav.flat).toBe(false);

    const proxy = navFor(plain("field_assistant", { proxyActive: true }));
    expect(hrefsByZone(proxy).field).toEqual([
      "/attendance",
      "/logs",
      "/field-reports",
      "/my-cases",
    ]);
    expect(proxy.zones[0].pages[1].label).toBe("代理日誌");
    expect(proxy.flat).toBe(false);
  });

  it("系統管理者的「系統」分區多一頁系統監控;不認得的角色什麼都沒有", () => {
    const nav = navFor(plain("owner", { systemAdmin: true }));
    expect(nav.zones.map((z) => z.label)).toEqual(["AI 問答", "現場", "工務", "人事", "財務", "系統"]);
    expect(hrefsByZone(nav).system).toEqual([...CONSOLE, "/system"]);
    // 不是核定人的系統管理者也有這一區
    expect(hrefsByZone(navFor(plain("office_staff", { systemAdmin: true }))).system).toEqual([
      ...CONSOLE,
      "/system",
    ]);

    const unknown = navFor(plain("unknown_role", { proxyActive: true }));
    expect(unknown.zones).toEqual([]);
    expect(unknown.mobileTabs).toEqual([]);
  });

  it(`不分層的門檻是 ${FLAT_MAX} 頁`, () => {
    for (const role of ROLES) {
      const nav = navFor(plain(role));
      const total = nav.zones.reduce((n, z) => n + z.pages.length, 0);
      expect(nav.flat, role).toBe(total <= FLAT_MAX);
    }
  });
});

describe("導覽列:名稱與紅色數字", () => {
  const badges = { approvalsBadge: 3, leavesBadge: 2 };
  const page = (nav: ReturnType<typeof buildNav>, href: string) =>
    nav.zones.flatMap((z) => z.pages).find((p) => p.href === href);

  it("同一頁、不同角色叫不同名字:待核定 / 待審核 / 加簽", () => {
    expect(page(navFor(plain("owner")), "/approvals")?.label).toBe("待核定");
    expect(page(navFor(plain("office_staff")), "/approvals")?.label).toBe("待審核");
    expect(page(navFor(plain("reviewer")), "/approvals")?.label).toBe("加簽");
    expect(page(navFor(plain("field_assistant")), "/field-reports")?.label).toBe("我的回報");
    expect(page(navFor(plain("site_supervisor")), "/field-reports")?.label).toBe("現場回報");
  });

  it("待辦數字掛在要處理的那一頁上;沒有待辦就不帶這個欄位", () => {
    const owner = navFor(plain("owner", badges));
    expect(page(owner, "/approvals")?.badge).toBe(3);
    expect(page(owner, "/leaves")?.badge).toBe(2);
    expect(page(owner, "/cases")).not.toHaveProperty("badge");
    expect(page(navFor(plain("owner")), "/approvals")).not.toHaveProperty("badge");
  });

  it("審閱人的加簽不算待辦,不掛數字", () => {
    expect(page(navFor(plain("reviewer", badges)), "/approvals")).not.toHaveProperty("badge");
  });
});

describe("導覽列:手機底部", () => {
  it("辦公室、審閱人、核定人是常用幾格再加「全部」;核定人有 AI 問答,多一格", () => {
    for (const role of ["office_staff", "reviewer", "owner"]) {
      const tabs = navFor(plain(role)).mobileTabs;
      expect(tabs.length, role).toBe(role === "owner" ? 6 : 5);
      expect(tabs.at(-1), role).toEqual({
        href: ALL_MODULES_PATH,
        label: MOBILE_ALL_LABEL,
        icon: "grid",
      });
    }
  });

  it("現場人員、工地主任第一格是「首頁」,同一頁不再放第二格「全部」", () => {
    const labels = (role: string, extra = {}) =>
      navFor(plain(role, extra)).mobileTabs.map((t) => t.label);
    expect(labels("field_assistant")).toEqual(["首頁", "打卡", "回報", "案場"]);
    expect(labels("site_supervisor")).toEqual(["首頁", "打卡", "日誌", "回報"]);
    // 請假代理人的期間多一格「日誌」
    expect(labels("field_assistant", { proxyActive: true })).toEqual(["首頁", "打卡", "日誌", "回報", "案場"]);
    // 主任的待簽假單:數字跟著掛在首頁
    const sup = navFor(plain("site_supervisor", { leavesBadge: 2 })).mobileTabs;
    expect(sup[0]).toMatchObject({ href: ALL_MODULES_PATH, badge: 2 });
    // 待簽的加班單、預支與津貼加在一起(手機都收在首頁)
    const both = buildNav({
      role: "site_supervisor",
      perms: effectivePerms({ role: "site_supervisor", overrides: [] }),
      approvalsBadge: 0,
      leavesBadge: 2,
      overtimeBadge: 3,
      requestsBadge: 1,
      proxyActive: false,
    });
    expect(both.mobileTabs[0].badge).toBe(6);
    expect(both.zones.flatMap((z) => z.pages).find((p) => p.href === "/overtime")?.badge).toBe(3);
  });

  it("核定人與辦公室助理前三格順序一樣;待辦數字跟電腦同一個", () => {
    const owner = navFor(plain("owner", { approvalsBadge: 3, leavesBadge: 2 })).mobileTabs;
    const office = navFor(plain("office_staff")).mobileTabs;
    expect(owner.map((t) => t.href)).toEqual([
      "/dashboard",
      "/approvals",
      "/ask",
      "/cases",
      "/logs",
      ALL_MODULES_PATH,
    ]);
    expect(owner[2]).toMatchObject({ label: "AI 問答", icon: "sparkles" });
    expect(office.slice(0, 3).map((t) => t.href)).toEqual(["/dashboard", "/approvals", "/cases"]);
    expect(owner[1].badge).toBe(3);
    // AI 問答的權限被關掉 → 那一格就不在
    const noAsk = navFor(plain("owner"), [{ perm_key: "mod.ask", effect: "deny" }]).mobileTabs;
    expect(noAsk.map((t) => t.href)).not.toContain("/ask");
    expect(office[1]).not.toHaveProperty("badge");
  });
});

describe("導覽列:排法與功能清單對得上", () => {
  it("分區的順序跟「全部功能」頁一樣(少了不放導覽列的「個人」)", () => {
    expect([...NAV_ZONE_ORDER]).toEqual(ZONE_ORDER.filter((z) => z !== "personal"));
  });

  it("每一格都指向清單裡的頁面,而且放在那個功能所屬的分區", () => {
    for (const zone of NAV_ZONE_ORDER) {
      for (const slot of ZONE_PAGES[zone]) {
        const page = pageByPath(slot.path);
        expect(page, `${slot.path} 不在功能清單裡`).toBeDefined();
        expect(page!.module.zone, `${slot.path} 的分區`).toBe(zone);
      }
    }
  });

  it("清單裡要放進導覽列的功能,每一個都排了位置", () => {
    const placed = new Set(
      NAV_ZONE_ORDER.flatMap((z) => ZONE_PAGES[z].map((s) => pageByPath(s.path)?.module.key)),
    );
    for (const m of MODULES) {
      if (m.nav === false) continue;
      expect(placed.has(m.key), `${m.title}(${m.path})還沒排進 ZONE_PAGES`).toBe(true);
    }
  });

  it("手機每一格都指向清單裡的頁面,而且那個角色預設就有權限(代理格除外)", () => {
    for (const [role, tabs] of Object.entries(MOBILE_TABS)) {
      const defaults = new Set(roleDefaultPerms(role));
      for (const slot of tabs) {
        if (slot.path === ALL_MODULES_PATH) continue; // 首頁不是清單裡的功能,登入的人都開得了
        const page = pageByPath(slot.path);
        expect(page, `${role} 的 ${slot.path} 不在功能清單裡`).toBeDefined();
        if (slot.via) continue;
        expect(defaults.has(page!.perm), `${role} 預設沒有 ${page!.perm}(${slot.path})`).toBe(true);
      }
    }
  });
});

describe("導覽列:個人開通 / 關閉", () => {
  const base = plain("office_staff");

  it("被關閉的功能從電腦與手機導覽列消失,其他不變", () => {
    const before = navFor(plain("owner"));
    const after = navFor(plain("owner"), [{ perm_key: "mod.cases", effect: "deny" }]);
    expect(hrefsByZone(after)).toEqual({
      ...hrefsByZone(before),
      office: hrefsByZone(before).office.filter((h) => h !== "/cases"),
    });
    expect(after.mobileTabs).toEqual(before.mobileTabs.filter((t) => t.href !== "/cases"));
  });

  it("開通角色預設以外的功能:出現在它那一區、排在固定的位置", () => {
    const after = navFor(plain("site_supervisor"), [
      { perm_key: "mod.dashboard", effect: "grant" },
    ]);
    expect(hrefsByZone(after).office).toEqual([
      "/dashboard",
      "/cases",
      "/approvals/history",
      "/reports",
    ]);
    expect(after.mobileTabs).toEqual(navFor(plain("site_supervisor")).mobileTabs);
  });

  it("不放進導覽列的功能(預計時程)開通了也不會出現", () => {
    const after = navFor(base, [{ perm_key: "mod.roadmap", effect: "grant" }]);
    expect(after).toEqual(navFor(base));
  });

  it("開通薪資金額 → 人事多「每月薪資」三頁,其他不變", () => {
    const after = navFor(base, [{ perm_key: "payroll.money", effect: "grant" }]);
    const money = ["/payroll/items", "/payroll/close", "/payroll/slips"];
    const added = after.zones.flatMap((z) => z.pages.map((p) => p.href));
    const before = navFor(base).zones.flatMap((z) => z.pages.map((p) => p.href));
    expect(added.filter((h) => !before.includes(h))).toEqual(money);
    expect(before.filter((h) => !added.includes(h))).toEqual([]);
  });

  it("系統監控只看系統管理者名單:資料庫裡的開通無效", () => {
    const after = navFor(base, [{ perm_key: "mod.system", effect: "grant" }]);
    expect(after.zones.flatMap((z) => z.pages.map((p) => p.href))).not.toContain("/system");
  });
});

describe("導覽列:現在在哪一區、哪一頁(locate)", () => {
  const zones = navFor(plain("owner", { systemAdmin: true })).zones;

  it("子頁算在它的上一層;兩個都符合時取最貼近的", () => {
    expect(locate(zones, "/cases/abc/edit")).toEqual({ zone: "office", href: "/cases" });
    expect(locate(zones, "/approvals/abc")).toEqual({ zone: "office", href: "/approvals" });
    expect(locate(zones, "/approvals/history")).toEqual({
      zone: "office",
      href: "/approvals/history",
    });
    expect(locate(zones, "/payroll/attendance")).toEqual({
      zone: "hr",
      href: "/payroll/attendance",
    });
    expect(locate(zones, "/payroll/close")).toEqual({ zone: "hr", href: "/payroll/close" });
    expect(locate(zones, "/logs/new")).toEqual({ zone: "field", href: "/logs" });
    expect(locate(zones, "/system/timeline/abc")).toEqual({ zone: "system", href: "/system" });
    expect(locate(zones, "/accounts/abc")).toEqual({ zone: "system", href: "/accounts" });
    expect(locate(zones, "/admin/roles")).toEqual({ zone: "system", href: "/admin/roles" });
  });

  it("不在任何一區的頁(全部功能、消息、我的帳號)→ 沒有第二層", () => {
    for (const path of [ALL_MODULES_PATH, "/messages", "/account", "/roadmap", "/logsx"]) {
      expect(locate(zones, path), path).toBeNull();
    }
  });
});
