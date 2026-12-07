import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildNav, NAV_LAYOUTS } from "../nav";
import { pageByPath, roleDefaultPerms } from "../modules";
import { effectivePerms, type PermOverride } from "../perms/effective";

/** 基準檔的一組輸入(跟改寫前的函式參數一樣) */
type BaselineInput = {
  role: string;
  systemAdmin: boolean;
  proxyActive: boolean;
  approvalsBadge: number;
  leavesBadge: number;
};

/** 現在的產生方式:角色 + 系統管理者 →(沒有任何個人開通 / 關閉的)有效權限 → 導覽列 */
function navFor(input: BaselineInput, overrides: PermOverride[] = []) {
  return buildNav({
    role: input.role,
    perms: effectivePerms({ role: input.role, systemAdmin: input.systemAdmin, overrides }),
    approvalsBadge: input.approvalsBadge,
    leavesBadge: input.leavesBadge,
    proxyActive: input.proxyActive,
  });
}

/**
 * 導覽列基準測試。
 *
 * fixtures/nav-baseline.json 是 2026-12-07 用「改寫前」的程式(每個角色一份寫死的清單)
 * 產生的:五個角色 + 不認得的角色 × 代理中 / 否 × 系統管理者 / 否 × 有 / 沒有待辦數字。
 * 之後導覽列不管怎麼重構,這份輸出(項目、順序、分組、名稱、紅色數字)都要一模一樣。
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

describe("導覽列:排法與功能清單對得上", () => {
  it("每一格都指向清單裡的頁面,而且那個角色預設就有那一頁的權限(代理格除外)", () => {
    for (const [role, layout] of Object.entries(NAV_LAYOUTS)) {
      const defaults = new Set(roleDefaultPerms(role));
      for (const slot of [...layout.desktop, ...layout.mobile]) {
        const page = pageByPath(slot.path);
        expect(page, `${role} 的 ${slot.path} 不在功能清單裡`).toBeDefined();
        if (slot.via) continue;
        expect(defaults.has(page!.perm), `${role} 預設沒有 ${page!.perm}(${slot.path})`).toBe(true);
      }
    }
  });
});

describe("導覽列:個人開通 / 關閉", () => {
  const base: BaselineInput = {
    role: "office_staff",
    systemAdmin: false,
    proxyActive: false,
    approvalsBadge: 0,
    leavesBadge: 0,
  };

  it("被關閉的功能從桌機與手機導覽列消失,其他不變", () => {
    const before = navFor(base);
    const after = navFor(base, [{ perm_key: "mod.staff", effect: "deny" }]);
    expect(after.desktopNav).toEqual(before.desktopNav.filter((l) => l.href !== "/staff"));
    expect(after.mobileTabs).toEqual(before.mobileTabs.filter((l) => l.href !== "/staff"));
  });

  it("開通角色預設以外的功能:接在桌機導覽列最後面", () => {
    const before = navFor({ ...base, role: "site_supervisor" });
    const after = navFor({ ...base, role: "site_supervisor" }, [
      { perm_key: "mod.dashboard", effect: "grant" },
    ]);
    expect(after.desktopNav).toEqual([
      ...before.desktopNav,
      { href: "/dashboard", label: "儀表板", tier: "secondary" },
    ]);
    expect(after.mobileTabs).toEqual(before.mobileTabs);
  });

  it("不放進導覽列的功能(預計時程)開通了也不會出現", () => {
    const after = navFor(base, [{ perm_key: "mod.roadmap", effect: "grant" }]);
    expect(after).toEqual(navFor(base));
  });

  it("薪資金額的開通不影響導覽列(薪資入口本來就看得到,金額在頁面裡擋)", () => {
    expect(navFor(base, [{ perm_key: "payroll.money", effect: "grant" }])).toEqual(navFor(base));
  });

  it("系統監控只看系統管理者名單:資料庫裡的開通無效", () => {
    const after = navFor(base, [{ perm_key: "mod.system", effect: "grant" }]);
    expect(after.desktopNav.some((l) => l.href === "/system")).toBe(false);
  });
});
