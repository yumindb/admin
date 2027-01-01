import { describe, expect, it } from "vitest";
import { icons } from "lucide-react";
import {
  ALL_MODULES_PATH,
  ALL_PAGES,
  ALL_ROLES,
  MODULES,
  PERMS,
  SYSTEM_ADMIN_PERMS,
  homePathFor,
  homePathWith,
  modPerm,
  pageOpens,
  roleDefaultPerms,
} from "../modules";
import { ROUTE_LABELS } from "../monitor/labels";
import { effectivePerms } from "../perms/effective";

describe("功能清單(lib/modules.ts)", () => {
  it("key、網址不重複", () => {
    const keys = MODULES.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    const paths = ALL_PAGES.map((p) => p.path);
    expect(new Set(paths).size).toBe(paths.length);
    const perms = PERMS.map((p) => p.key);
    expect(new Set(perms).size).toBe(perms.length);
  });

  it("系統裡的每一頁都在清單裡,清單裡的每一頁也都真的存在", () => {
    // ROUTE_LABELS 有測試保證涵蓋 app/(app) 底下每一個 page.tsx(monitor.test.ts)
    // 「/」(自動導向)與「全部功能」(清單的目錄)不是清單裡的功能
    const routes = Object.keys(ROUTE_LABELS)
      .filter((r) => r !== "/" && r !== ALL_MODULES_PATH)
      .sort();
    expect(ALL_PAGES.map((p) => p.path).sort()).toEqual(routes);
  });

  it("每個功能都有一句給人看的說明,用詞照規矩(不寫「老闆」「您」)", () => {
    for (const m of MODULES) {
      expect(m.desc.length, m.key).toBeGreaterThan(10);
      expect(m.title.length, m.key).toBeGreaterThan(0);
    }
    const text = JSON.stringify(MODULES);
    expect(text).not.toMatch(/老闆|您/);
  });

  it("圖示名稱在 lucide-react 裡找得到", () => {
    for (const m of MODULES) {
      expect(Object.hasOwn(icons, m.icon), `${m.key}: ${m.icon}`).toBe(true);
    }
  });

  it("細項權限的 key 是「模組.動作」,而且掛在自己的模組底下", () => {
    for (const m of MODULES) {
      for (const a of m.actions ?? []) {
        expect(a.key.startsWith(`${m.key}.`), a.key).toBe(true);
        expect(a.key).toMatch(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9_-]*$/);
        // 能開給別人的權限,一定是三層都接好的
        if (a.grant) expect(a.wired, `${a.key} 開放個人開通但還沒接好`).toBe(true);
      }
    }
  });

  it("子頁指定的權限存在於功能清單;細項權限掛在同一個模組", () => {
    for (const p of ALL_PAGES) {
      if (p.perm === modPerm(p.module.key)) continue;
      const action = (p.module.actions ?? []).find((a) => a.key === p.perm);
      if (p.perm.startsWith("mod.")) expect(PERMS.some((x) => x.key === p.perm), p.path).toBe(true);
      else expect(action, `${p.path} 的 ${p.perm}`).toBeDefined();
      for (const k of p.orPerms) expect(PERMS.some((x) => x.key === k), `${p.path} ${k}`).toBe(true);
    }
  });

  it("alsoOpenTo 不跟權限的角色預設重複", () => {
    for (const p of ALL_PAGES) {
      const byDefault = PERMS.find((x) => x.key === p.perm)!.roles;
      for (const r of p.alsoOpenTo) expect(byDefault.includes(r), `${p.path} ${r}`).toBe(false);
    }
  });

  it("「跟著上一層一起關」的細項,角色預設不會比上一層多", () => {
    for (const p of PERMS.filter((x) => x.withModule)) {
      const parent = PERMS.find((x) => x.key === modPerm(p.module))!;
      for (const r of p.roles) expect(parent.roles.includes(r), `${p.key} ${r}`).toBe(true);
    }
  });

  it("首頁導向:現場人員與工地主任是大圖示首頁(2026-12-23),其他人不變", () => {
    expect(homePathFor("site_supervisor")).toBe("/home");
    expect(homePathFor("owner")).toBe("/dashboard");
    expect(homePathFor("reviewer")).toBe("/approvals");
    expect(homePathFor("field_assistant")).toBe("/home");
    expect(homePathFor("office_staff")).toBe("/dashboard");
    expect(homePathFor(undefined)).toBe("/cases");
    expect(homePathFor("unknown")).toBe("/cases");
  });

  it("每個角色的首頁,那個角色自己開得了", () => {
    for (const role of ALL_ROLES) {
      if (homePathFor(role) === ALL_MODULES_PATH) continue; // 登入的人都開得了
      const page = ALL_PAGES.find((p) => p.path === homePathFor(role))!;
      expect(pageOpens(page, { role, perms: effectivePerms({ role }), systemAdmin: false }), role).toBe(true);
    }
  });
});

describe("登入後去哪一頁", () => {
  it("角色的首頁被關掉的人改去「全部功能」", () => {
    for (const role of ALL_ROLES) {
      expect(homePathWith(role, effectivePerms({ role })), role).toBe(homePathFor(role));
    }
    const perms = effectivePerms({ role: "office_staff", overrides: [{ perm_key: "mod.dashboard", effect: "deny" }] });
    expect(homePathWith("office_staff", perms)).toBe(ALL_MODULES_PATH);
  });
});

describe("角色預設權限(現況快照)", () => {
  // 這張表就是「現在每個角色預設能用什麼」。改 lib/modules.ts 的 roles 時這裡會失敗 —
  // 那是提醒:(1) 這是不是你要的 (2) 資料庫的 role_perm_defaults 要補一支 migration。
  const expected: Record<string, string[]> = {
    field_assistant: [
      "field-reports.create",
      "mod.account",
      "mod.attendance",
      "mod.certs",
      "mod.field-reports",
      "mod.leaves",
      "mod.me",
      "mod.messages",
      "mod.my-cases",
      "mod.overtime",
      "mod.payslip",
      "mod.requests",
    ],
    site_supervisor: [
      "approvals.history",
      "field-reports.create",
      "logs.write",
      "mod.account",
      "mod.attendance",
      "mod.cases",
      "mod.certs",
      "mod.day-check",
      "mod.field-reports",
      "mod.leaves",
      "mod.logs",
      "mod.me",
      "mod.messages",
      "mod.my-cases",
      "mod.overtime",
      "mod.payslip",
      "mod.reports",
      "mod.requests",
      "mod.schedule",
    ],
    office_staff: [
      "approvals.history",
      "cases.manage",
      "leaves.all",
      "mod.account",
      "mod.accounts",
      "mod.approvals",
      "mod.attendance",
      "mod.cases",
      "mod.certs",
      "mod.dashboard",
      "mod.day-check",
      "mod.field-reports",
      "mod.leaves",
      "mod.leaving",
      "mod.logs",
      "mod.me",
      "mod.messages",
      "mod.onboarding",
      "mod.overtime",
      "mod.payroll",
      "mod.payroll-attendance",
      "mod.payslip",
      "mod.reports",
      "mod.requests",
      "mod.schedule",
      "mod.staff",
      "overtime.all",
      "reports.manage",
      "schedule.edit",
    ],
    reviewer: [
      "approvals.history",
      "mod.account",
      "mod.approvals",
      "mod.cases",
      "mod.certs",
      "mod.leaves",
      "mod.leaving",
      "mod.logs",
      "mod.messages",
      "mod.onboarding",
      "mod.overtime",
      "mod.requests",
    ],
    owner: [
      "approvals.history",
      "cases.manage",
      "field-reports.create",
      "leaves.all",
      "logs.write",
      "mod.account",
      "mod.accounts",
      "mod.admin",
      "mod.approvals",
      "mod.ask",
      "mod.bid",
      "mod.cases",
      "mod.certs",
      "mod.dashboard",
      "mod.day-check",
      "mod.field-reports",
      "mod.finance",
      "mod.leaves",
      "mod.leaving",
      "mod.logs",
      "mod.messages",
      "mod.onboarding",
      "mod.overtime",
      "mod.payroll",
      "mod.payroll-attendance",
      "mod.reports",
      "mod.requests",
      "mod.roadmap",
      "mod.schedule",
      "mod.staff",
      "overtime.all",
      "payroll.money",
      "payroll.totals",
      "reports.manage",
      "roadmap.rank",
      "schedule.edit",
    ],
  };

  for (const role of ALL_ROLES) {
    it(role, () => {
      expect(roleDefaultPerms(role).sort()).toEqual(expected[role]);
    });
  }

  it("不認得的角色什麼都沒有", () => {
    expect(roleDefaultPerms("nobody")).toEqual([]);
    expect(roleDefaultPerms(undefined)).toEqual([]);
  });

  it("系統管理者名單帶來的權限:系統監控 + 看預計時程 + 管理員後台 + 帳號管理", () => {
    expect([...SYSTEM_ADMIN_PERMS].sort()).toEqual(["mod.accounts", "mod.admin", "mod.roadmap", "mod.system"]);
  });
});

describe("有效權限 = (角色預設 ∪ 個人開通) − 個人關閉", () => {
  it("沒有個人設定 = 角色預設", () => {
    for (const role of ALL_ROLES) {
      expect([...effectivePerms({ role })].sort()).toEqual(roleDefaultPerms(role).sort());
    }
  });

  it("開通加進來、關閉拿掉", () => {
    const perms = effectivePerms({
      role: "office_staff",
      overrides: [
        { perm_key: "payroll.money", effect: "grant" },
        { perm_key: "mod.reports", effect: "deny" },
      ],
    });
    expect(perms.has("payroll.money")).toBe(true);
    expect(perms.has("mod.reports")).toBe(false);
    expect(perms.has("mod.cases")).toBe(true);
  });

  it("同一個權限同時有開通與關閉 → 關閉優先;角色預設也關得掉", () => {
    const both = effectivePerms({
      role: "site_supervisor",
      overrides: [
        { perm_key: "mod.dashboard", effect: "grant" },
        { perm_key: "mod.dashboard", effect: "deny" },
      ],
    });
    expect(both.has("mod.dashboard")).toBe(false);
    const owner = effectivePerms({
      role: "owner",
      overrides: [{ perm_key: "payroll.money", effect: "deny" }],
    });
    expect(owner.has("payroll.money")).toBe(false);
  });

  it("清單裡沒有的 key 不會生效", () => {
    const perms = effectivePerms({
      role: "reviewer",
      overrides: [{ perm_key: "mod.nonexistent", effect: "grant" }],
    });
    expect(perms.has("mod.nonexistent")).toBe(false);
  });

  it("系統監控只看系統管理者名單:資料庫開通無效、關閉也無效", () => {
    expect(
      effectivePerms({
        role: "owner",
        overrides: [{ perm_key: "mod.system", effect: "grant" }],
      }).has("mod.system"),
    ).toBe(false);
    expect(
      effectivePerms({
        role: "office_staff",
        systemAdmin: true,
        overrides: [{ perm_key: "mod.system", effect: "deny" }],
      }).has("mod.system"),
    ).toBe(true);
  });

  it("系統管理者不會因此多出薪資金額、AI 問答或其他業務權限", () => {
    const perms = effectivePerms({ role: "office_staff", systemAdmin: true });
    expect(perms.has("payroll.money")).toBe(false);
    expect([...perms].filter((k) => !roleDefaultPerms("office_staff").includes(k)).sort()).toEqual([
      "mod.admin",
      "mod.roadmap",
      "mod.system",
    ]);
  });
});
