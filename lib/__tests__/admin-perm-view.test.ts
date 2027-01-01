import { beforeEach, describe, expect, it, vi } from "vitest";
import { overrideSummary, personAccess } from "../admin/perm-view";
import { ALL_ROLES } from "../modules";
import { effectivePerms, type PermOverride } from "../perms/effective";
import { planAccessChange } from "../perms/plan";

/** 「某個人的權限」頁:一個功能一個開關,畫面上按得下去的跟真正寫入時的規則一致 */
vi.mock("../finance/enabled", () => ({ financeEnabled: () => enabled }));
vi.mock("../bid/enabled", () => ({ bidEnabled: () => enabled }));
let enabled = true;
beforeEach(() => void (enabled = true));

const owner = { id: "o", role: "owner" };
const view = (target: { id: string; role: string }, overrides: PermOverride[] = [], actor = owner) =>
  personAccess({ actor, target, overrides, systemAdmin: false });
const rows = (...a: Parameters<typeof view>) => view(...a).zones.flatMap((z) => z.rows);

describe("一個功能一個開關", () => {
  it("開著沒開,跟實際的有效權限一樣;跟角色不同的標出來", () => {
    const over: PermOverride[] = [
      { perm_key: "payroll.money", effect: "grant" },
      { perm_key: "mod.staff", effect: "deny" },
    ];
    for (const role of ALL_ROLES) {
      const perms = effectivePerms({ role, overrides: over });
      for (const r of rows({ id: "t", role }, over)) expect(r.open, `${role} ${r.key}`).toBe(perms.has(r.key));
    }
    const office = rows({ id: "s", role: "office_staff" }, over);
    expect(office.find((r) => r.key === "payroll.money")).toMatchObject({ open: true, custom: "grant" });
    expect(office.find((r) => r.key === "mod.staff")).toMatchObject({ open: false, custom: "deny" });
    expect(office.find((r) => r.key === "mod.cases")).toMatchObject({ open: true, custom: null });
  });

  it("核定人看別人:每一列都按得下去,而且寫入規則放行", () => {
    for (const role of ALL_ROLES) {
      const target = { id: "t", role };
      const list = rows(target);
      expect(list.length, role).toBeGreaterThan(5);
      for (const r of list) {
        expect(r.canToggle, `${role} ${r.key}`).toBe(true);
        expect(planAccessChange({ actor: owner, target, overrides: [], permKey: r.key, open: !r.open }).ok).toBe(true);
      }
    }
  });

  it("看自己、或不是核定人:都不能按", () => {
    expect(rows(owner).every((r) => !r.canToggle)).toBe(true);
    expect(rows({ id: "s", role: "office_staff" }, [], { id: "x", role: "office_staff" }).every((r) => !r.canToggle)).toBe(true);
  });

  it("跟著角色走、這個角色沒有的不列(現場人員看不到「簽核」「寫施工日誌」)", () => {
    const keys = rows({ id: "f", role: "field_assistant" }).map((r) => r.key);
    expect(keys).not.toContain("mod.approvals");
    expect(keys).not.toContain("logs.write");
    expect(keys).toContain("mod.logs");
  });

  it("這個環境沒開的功能不出現,也不算在摘要裡", () => {
    enabled = false;
    const keys = rows({ id: "s", role: "office_staff" }).map((r) => r.key);
    expect(keys).not.toContain("mod.finance");
    expect(keys).not.toContain("mod.bid");
    expect(overrideSummary([{ perm_key: "mod.finance", effect: "grant" }])).toBeNull();
  });
});

describe("另外固定有的、摘要", () => {
  it("每個人都有的列在最後一行,不在開關裡", () => {
    const { always, zones } = view({ id: "f", role: "field_assistant" });
    expect(always).toEqual(["消息", "我的帳號", "我的資料"]);
    const keys = zones.flatMap((z) => z.rows.map((r) => r.key));
    // 請假 2027-01 起可以對個人關掉,所以在開關裡
    expect(keys).toContain("mod.leaves");
    for (const k of ["mod.messages", "mod.account", "mod.system", "mod.admin"]) expect(keys).not.toContain(k);
  });

  it("摘要", () => {
    expect(overrideSummary([])).toBeNull();
    expect(
      overrideSummary([
        { perm_key: "mod.finance", effect: "grant" },
        { perm_key: "payroll.money", effect: "deny" },
      ]),
    ).toBe("單獨打開 1 項、關掉 1 項");
  });
});
