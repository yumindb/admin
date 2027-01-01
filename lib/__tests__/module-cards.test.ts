import { describe, expect, it } from "vitest";
import { buildModuleCards, MAX_CARD_LINKS, ZONE_ORDER, type ModuleCards } from "../module-cards";
import { MODULE_ICONS } from "../module-icons";
import {
  ALL_MODULES_PATH,
  ALL_PAGES,
  ALL_ROLES,
  MODULES,
  ZONE_LABEL,
  pageByPath,
  pageOpens,
} from "../modules";
import { effectivePerms, type PermOverride } from "../perms/effective";
import type { UserRole } from "../types";

/** 「全部功能」頁的卡片(lib/module-cards.ts)— 哪些角色看到哪些卡片、哪些上鎖、哪些不出現 */
function cardsFor(
  role: string,
  opts: { overrides?: PermOverride[]; systemAdmin?: boolean; proxyActive?: boolean } = {},
): ModuleCards {
  const systemAdmin = opts.systemAdmin ?? false;
  return buildModuleCards({
    role,
    perms: effectivePerms({ role, overrides: opts.overrides, systemAdmin }),
    systemAdmin,
    proxyActive: opts.proxyActive ?? false,
  });
}

const openKeys = (c: ModuleCards) => c.groups.flatMap((g) => g.cards.map((k) => k.key));
const lockedKeys = (c: ModuleCards) => c.locked.map((k) => k.key);
const findCard = (c: ModuleCards, key: string) =>
  [...c.groups.flatMap((g) => g.cards), ...c.locked].find((k) => k.key === key);

describe("全部功能:每個角色看到的卡片(現況快照)", () => {
  // 改 lib/modules.ts 的 roles 時這裡會失敗 — 提醒:這是不是你要每個人在首頁看到的樣子
  const expected: Record<UserRole, { open: string[]; locked: string[] }> = {
    field_assistant: {
      open: ["my-cases", "field-reports", "attendance", "leaves", "overtime", "requests", "certs", "me", "messages", "account"],
      locked: [
        "dashboard",
        "cases",
        "logs",
        "day-check",
        "reports",
        "ask",
        "payroll-attendance",
        "schedule",
        "payroll",
        "staff",
      ],
    },
    site_supervisor: {
      open: [
        "my-cases",
        "logs",
        "field-reports",
        "attendance",
        "day-check",
        "cases",
        "approvals", // 沒有「簽核」,但有底下的「我簽過的」
        "reports",
        "leaves",
        "overtime",
        "requests",
        "certs",
        "schedule",
        "me",
        "messages",
        "account",
      ],
      locked: ["dashboard", "ask", "payroll-attendance", "payroll", "staff"],
    },
    office_staff: {
      open: [
        "logs",
        "field-reports",
        "attendance",
        "day-check",
        "dashboard",
        "cases",
        "approvals",
        "reports",
        // 人事照左側選單的順序;薪資一頁一張,沒有薪資金額權限的助理只有規則與假日
        "payroll-attendance",
        "leaves",
        "overtime",
        "requests",
        "certs",
        "leaving",
        "schedule",
        "staff",
        "onboarding",
        "payroll:/payroll/settings",
        "payroll:/payroll/holidays",
        "me",
        "messages",
        "account",
        "accounts",
      ],
      // 投標估價、財務系統:誰都可以單獨打開,但上鎖的卡片只給助理看(lib/modules.ts 的 lockedFor)
      locked: ["ask", "bid", "finance"],
    },
    reviewer: {
      open: ["logs", "cases", "approvals", "leaves", "overtime", "requests", "certs", "leaving", "onboarding", "messages", "account"],
      locked: [
        "dashboard",
        "field-reports",
        "attendance",
        "day-check",
        "reports",
        "ask",
        "payroll-attendance",
        "schedule",
        "payroll",
        "staff",
        "me", // 核定人、審閱人通常不打卡、不在點名名單上 → 沒有入口(頁面本身不擋)
      ],
    },
    owner: {
      open: [
        "ask",
        "logs",
        "field-reports",
        "day-check",
        "dashboard",
        "cases",
        "approvals",
        "reports",
        "bid",
        "payroll-attendance",
        "leaves",
        "overtime",
        "requests",
        "certs",
        "leaving",
        "schedule",
        "payroll:/payroll/items",
        "payroll:/payroll/close",
        "payroll:/payroll/slips",
        "payroll:/payroll/yearly",
        "staff",
        "onboarding",
        "payroll:/staff/grades",
        "payroll:/payroll/settings",
        "payroll:/payroll/holidays",
        "finance",
        "messages",
        "account",
        "accounts",
        "admin",
        "roadmap",
      ],
      locked: ["attendance", "me"],
    },
  };

  for (const role of ALL_ROLES) {
    it(role, () => {
      const cards = cardsFor(role);
      expect(openKeys(cards)).toEqual(expected[role].open);
      expect(lockedKeys(cards)).toEqual(expected[role].locked);
      expect(cards.openCount).toBe(expected[role].open.length);
    });
  }

  it("分區照固定順序,名稱來自功能清單;沒有卡片的分區不出現", () => {
    for (const role of ALL_ROLES) {
      const { groups } = cardsFor(role);
      const zones = groups.map((g) => g.zone);
      expect(zones).toEqual(ZONE_ORDER.filter((z) => zones.includes(z)));
      for (const g of groups) {
        expect(g.label).toBe(ZONE_LABEL[g.zone]);
        expect(g.cards.length).toBeGreaterThan(0);
        for (const c of g.cards) expect(c.zone).toBe(g.zone);
      }
    }
  });

  it("不認得的角色:什麼都不能用,全部上鎖", () => {
    const cards = cardsFor("nobody");
    expect(cards.groups).toEqual([]);
    expect(cards.openCount).toBe(0);
    expect(cards.locked.length).toBeGreaterThan(0);
  });
});

describe("全部功能:卡片上的每一個連結,這個人都點得進去", () => {
  const combos = ALL_ROLES.flatMap((role) => [
    { role, systemAdmin: false },
    { role, systemAdmin: true },
  ]);

  for (const { role, systemAdmin } of combos) {
    it(`${role}${systemAdmin ? " + 系統管理者" : ""}`, () => {
      const cards = cardsFor(role, { systemAdmin });
      for (const card of cards.groups.flatMap((g) => g.cards)) {
        expect(card.locked).toBe(false);
        for (const href of [card.href!, ...card.links.map((l) => l.href)]) {
          const page = pageByPath(href);
          expect(page, `${card.key} → ${href} 不在功能清單裡`).toBeDefined();
          expect(page!.dynamic, href).toBe(false);
          expect(
            pageOpens(page!, { role, perms: effectivePerms({ role, systemAdmin }), systemAdmin }),
            `${role} 開不了 ${href}`,
          ).toBe(true);
        }
      }
      for (const card of cards.locked) {
        expect(card.href).toBeNull();
        expect(card.links).toEqual([]);
        expect(card.badge).toBeUndefined();
      }
    });
  }

  it("卡片不會連到自己(全部功能頁不在卡片裡)", () => {
    expect(ALL_PAGES.some((p) => p.path === ALL_MODULES_PATH)).toBe(false);
  });
});

describe("全部功能:子頁的小連結", () => {
  it("人事:跟左側選單同一份分組與順序,薪資一頁一張;沒有薪資金額權限的看不到「每月薪資」", () => {
    const hr = (c: ModuleCards) =>
      c.groups.find((g) => g.zone === "hr")!.cards.map((k) => [k.group, k.title, k.href]);
    const daily = [
      ["出勤與申請", "出勤登記", "/payroll/attendance"],
      ["出勤與申請", "請假", "/leaves"],
      ["出勤與申請", "加班", "/overtime"],
      ["出勤與申請", "預支與津貼", "/requests"],
      ["出勤與申請", "證照與守則", "/certs"],
      ["出勤與申請", "離職", "/leaving"],
      ["出勤與申請", "排班", "/schedule"],
    ];
    const monthly = [
      ["每月薪資", "加減項與勞健保", "/payroll/items"],
      ["每月薪資", "月結", "/payroll/close"],
      ["每月薪資", "每月薪資總表", "/payroll/slips"],
    ];
    const yearly = ["每月薪資", "年度薪資總表", "/payroll/yearly"];
    const grades = ["人員與設定", "日薪職等", "/staff/grades"];
    const setup = [
      ["人員與設定", "人員管理", "/staff"],
      ["人員與設定", "報到與員工資料", "/onboarding"],
      ["人員與設定", "薪資規則", "/payroll/settings"],
      ["人員與設定", "假日行事曆", "/payroll/holidays"],
    ];
    const own = [undefined, "我的資料", "/me"];
    expect(hr(cardsFor("owner"))).toEqual([...daily, ...monthly, yearly, ...setup.slice(0, 2), grades, ...setup.slice(2)]);
    expect(hr(cardsFor("office_staff"))).toEqual([...daily, ...setup, own]);
    expect(
      hr(cardsFor("office_staff", { overrides: [{ perm_key: "payroll.money", effect: "grant" }] })),
    ).toEqual([...daily, ...monthly, ...setup, own]);
    expect(
      hr(cardsFor("owner", { overrides: [{ perm_key: "payroll.money", effect: "deny" }] })),
    ).toEqual([...daily, monthly[2], yearly, ...setup.slice(0, 2), grades, ...setup.slice(2)]);
    // 登記成會計、協理的人(自動開通 payroll.totals):多兩張總表與職等,沒有加減項、月結
    expect(
      hr(cardsFor("office_staff", { overrides: [{ perm_key: "payroll.totals", effect: "grant" }] })),
    ).toEqual([...daily, monthly[2], yearly, ...setup.slice(0, 2), grades, ...setup.slice(2), own]);
    expect(
      hr(cardsFor("reviewer", { overrides: [{ perm_key: "payroll.totals", effect: "grant" }] })).map((k) => k[2]),
    ).toEqual(expect.arrayContaining(["/payroll/slips", "/payroll/yearly", "/staff/grades"]));
    // 工地主任只有出勤與申請那一組的幾頁 → 不分組
    expect(hr(cardsFor("site_supervisor")).map((x) => x[0])).toEqual(Array(6).fill(undefined));
  });

  it("有權限但頁面自己會擋的不列:核定人沒有「申請請假」、工地主任沒有「簽核延遲分析」", () => {
    expect(findCard(cardsFor("owner"), "leaves")!.links).toEqual([]);
    expect(findCard(cardsFor("office_staff"), "leaves")!.links).toEqual([
      { href: "/leaves/new", title: "申請請假" },
    ]);
    const sup = findCard(cardsFor("site_supervisor"), "reports")!;
    expect(sup.links.map((l) => l.href)).toEqual(["/reports/work-items", "/reports/unsigned"]);
    expect(sup.moreLinks).toBe(2);
  });

  it("小連結上的字:最後面重複功能名稱的拿掉(報表卡片裡不用每個都寫「報表」),剩不到三個字的不縮", () => {
    const reports = findCard(cardsFor("owner"), "reports")!;
    expect(reports.links.map((l) => l.title)).toEqual(["工項累計", "合約外／未簽約"]);
    expect(findCard(cardsFor("site_supervisor"), "logs")!.links).toEqual([
      { href: "/logs/new", title: "寫施工日誌" },
    ]);
    expect(findCard(cardsFor("owner"), "field-reports")!.links).toEqual([
      { href: "/field-reports/new", title: "新增現場回報" },
    ]);
  });

  it("每張卡片最多列兩個子頁(卡片一樣大,小連結只有一排),其餘算進「＋N」", () => {
    for (const role of ALL_ROLES) {
      for (const c of cardsFor(role, { systemAdmin: true }).groups.flatMap((g) => g.cards)) {
        expect(c.links.length, `${role} ${c.key}`).toBeLessThanOrEqual(MAX_CARD_LINKS);
      }
    }
    const reports = findCard(cardsFor("owner"), "reports")!;
    expect(reports.links).toHaveLength(2);
    expect(reports.moreLinks).toBe(8);
    const system = findCard(cardsFor("office_staff", { systemAdmin: true }), "system")!;
    expect(system.links).toHaveLength(2);
    expect(system.moreLinks).toBe(3);
    // 兩個以內全部列出來
    const cases = findCard(cardsFor("office_staff"), "cases")!;
    expect(cases.links).toEqual([{ href: "/cases/new", title: "新增案件" }]);
    expect(cases.moreLinks).toBe(0);
  });

  it("帶 [id] 的頁面不會變成小連結", () => {
    for (const role of ALL_ROLES) {
      const cards = cardsFor(role, { systemAdmin: true });
      for (const c of cards.groups.flatMap((g) => g.cards)) {
        for (const l of c.links) expect(l.href).not.toContain("[");
      }
    }
  });
});

describe("全部功能:只有底下某一頁的功能", () => {
  it("工地主任沒有「簽核」但有「我簽過的」:卡片就是那一頁,不掛待辦數字", () => {
    const card = findCard(cardsFor("site_supervisor"), "approvals")!;
    expect(card).toMatchObject({
      locked: false,
      title: "我簽過的",
      desc: "回頭看自己簽過、退回過的日誌。",
      href: "/approvals/history",
      links: [],
    });
    expect(card.badge).toBeUndefined();
  });

  it("有整個功能的人,「我簽過的」是卡片裡的小連結", () => {
    const card = findCard(cardsFor("office_staff"), "approvals")!;
    expect(card).toMatchObject({ title: "簽核", href: "/approvals" });
    expect(card.links).toEqual([{ href: "/approvals/history", title: "我簽過的" }]);
  });
});

describe("全部功能:待辦數字掛在哪", () => {
  it("簽核:辦公室助理「待審核」、核定人「待核定」;審閱人的加簽不算待辦", () => {
    expect(findCard(cardsFor("office_staff"), "approvals")!.badge).toEqual({
      source: "approvals",
      label: "待審核",
    });
    expect(findCard(cardsFor("owner"), "approvals")!.badge).toEqual({
      source: "approvals",
      label: "待核定",
    });
    expect(findCard(cardsFor("reviewer"), "approvals")!.badge).toBeUndefined();
  });

  it("請假待簽、未讀消息:每個人都有(直屬主管是登記的人,現場人員也可能要簽)", () => {
    for (const role of ALL_ROLES) {
      const cards = cardsFor(role);
      expect(findCard(cards, "messages")!.badge).toEqual({ source: "messages", label: "未讀" });
      expect(findCard(cards, "leaves")!.badge).toEqual({ source: "leaves", label: "待簽" });
    }
  });

  it("其他卡片都不掛數字", () => {
    for (const role of ALL_ROLES) {
      for (const c of cardsFor(role).groups.flatMap((g) => g.cards)) {
        if (!["approvals", "leaves", "overtime", "requests", "leaving", "onboarding", "certs", "messages", "payroll:/staff/grades", "day-check"].includes(c.key)) expect(c.badge).toBeUndefined();
      }
    }
  });
});

describe("全部功能:系統監控、預計時程、請假代理", () => {
  it("系統監控:不在名單上的人完全看不到(連鎖頭都沒有),資料庫裡的開通也無效", () => {
    for (const role of ALL_ROLES) {
      const cards = cardsFor(role, { overrides: [{ perm_key: "mod.system", effect: "grant" }] });
      expect(findCard(cards, "system"), role).toBeUndefined();
    }
  });

  it("系統監控:名單上的人有卡片,連到 /system", () => {
    for (const role of ALL_ROLES) {
      const card = findCard(cardsFor(role, { systemAdmin: true }), "system")!;
      expect(card).toMatchObject({ locked: false, href: "/system", zone: "system" });
    }
  });

  it("預計時程(選單上不公開):核定人與系統管理者有卡片,其他人不顯示鎖頭", () => {
    expect(findCard(cardsFor("owner"), "roadmap")).toMatchObject({ locked: false, href: "/roadmap" });
    expect(findCard(cardsFor("site_supervisor", { systemAdmin: true }), "roadmap")).toMatchObject({
      locked: false,
    });
    for (const role of ["field_assistant", "site_supervisor", "office_staff", "reviewer"]) {
      expect(findCard(cardsFor(role), "roadmap"), role).toBeUndefined();
    }
  });

  it("現場人員當請假代理人的期間:施工日誌從上鎖變成可以用(只有入口,不能新建以外的子頁)", () => {
    expect(findCard(cardsFor("field_assistant"), "logs")).toMatchObject({ locked: true, href: null });
    const proxy = findCard(cardsFor("field_assistant", { proxyActive: true }), "logs")!;
    expect(proxy).toMatchObject({ locked: false, href: "/logs", links: [] });
  });

  it("代理只對現場人員有意義:其他角色帶 proxyActive 不改變任何東西", () => {
    for (const role of ALL_ROLES) {
      if (role === "field_assistant") continue;
      expect(cardsFor(role, { proxyActive: true })).toEqual(cardsFor(role));
    }
  });
});

describe("全部功能:個人開通 / 關閉", () => {
  it("被關閉的功能掉到「未開通」", () => {
    const cards = cardsFor("office_staff", { overrides: [{ perm_key: "mod.staff", effect: "deny" }] });
    expect(openKeys(cards)).not.toContain("staff");
    expect(lockedKeys(cards)).toContain("staff");
  });

  it("單獨打開的功能:卡片從上鎖變成可以用", () => {
    const cards = cardsFor("site_supervisor", {
      overrides: [{ perm_key: "mod.dashboard", effect: "grant" }],
    });
    expect(findCard(cards, "dashboard")).toMatchObject({ locked: false, href: "/dashboard" });
  });
});

describe("功能圖示", () => {
  it("功能清單裡每個 icon 都有對應的圖示元件", () => {
    for (const m of MODULES) {
      expect(Object.hasOwn(MODULE_ICONS, m.icon), `${m.key}: ${m.icon}`).toBe(true);
    }
  });
});
