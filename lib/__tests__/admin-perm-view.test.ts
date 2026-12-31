import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overrideSummary, personAccess } from "../admin/perm-view";
import { ALL_ROLES } from "../modules";
import { checkOverrideChange } from "../perms/rules";

/** 管理員後台「某個人的權限」:畫面上給的選項,跟真正寫入時的規則一致 */
vi.mock("../finance/enabled", () => ({ financeEnabled: () => enabled }));
vi.mock("../bid/enabled", () => ({ bidEnabled: () => enabled }));
let enabled = true;
beforeEach(() => void (enabled = true));
afterEach(() => vi.clearAllMocks());

const owner = { id: "o", role: "owner" };
const view = (target: { id: string; role: string }, over: Parameters<typeof overrideSummary>[0] = [], actor = owner) =>
  personAccess({ actor, target, overrides: over, systemAdmin: false });

describe("可以單獨調整", () => {
  it("助理:三個都可以開通;已開通的可以改回照角色", () => {
    const rows = view({ id: "s", role: "office_staff" }).adjustable;
    expect(rows.map((r) => r.key).sort()).toEqual(["mod.bid", "mod.finance", "payroll.money"]);
    for (const r of rows) expect(r).toMatchObject({ byRole: false, effective: false, choices: [null, "grant"] });

    const granted = view({ id: "s", role: "office_staff" }, [{ perm_key: "mod.finance", effect: "grant" }]);
    expect(granted.adjustable.find((r) => r.key === "mod.finance")).toMatchObject({
      current: "grant",
      effective: true,
      choices: [null, "grant"],
    });
  });

  it("不能改自己的;不是核定人也不能改", () => {
    for (const [target, actor] of [
      [owner, owner],
      [{ id: "s", role: "office_staff" }, { id: "x", role: "office_staff" }],
    ] as const) {
      for (const r of view(target, [], actor).adjustable) {
        expect(r.choices).toEqual([]);
        expect(r.locked).toBeTruthy();
      }
    }
  });

  it("畫面給的每一個選項,寫入規則都會放行(已經是現況的除外)", () => {
    for (const role of ALL_ROLES) {
      for (const over of [[], [{ perm_key: "mod.finance", effect: "grant" as const }]]) {
        for (const r of view({ id: "t", role }, over).adjustable) {
          for (const c of r.choices) {
            if (c === r.current) continue;
            const ok = checkOverrideChange({ actor: owner, target: { id: "t", role }, permKey: r.key, effect: c });
            expect(ok.ok, `${role} ${r.key} ${c}`).toBe(true);
          }
        }
      }
    }
  });

  it("這個環境沒開的功能不出現,也不算在摘要裡", () => {
    enabled = false;
    expect(view({ id: "s", role: "office_staff" }).adjustable.map((r) => r.key)).toEqual(["payroll.money"]);
    expect(overrideSummary([{ perm_key: "mod.finance", effect: "grant" }])).toBeNull();
  });
});

describe("照角色的功能", () => {
  it("現場人員看不到系統監控、管理員後台;核定人有管理員後台", () => {
    const keys = (role: string) => view({ id: "t", role }).zones.flatMap((z) => z.modules.map((m) => m.key));
    expect(keys("field_assistant")).not.toContain("admin");
    expect(keys("field_assistant")).not.toContain("system");
    expect(keys("owner")).toContain("admin");
    expect(keys("owner")).not.toContain("finance"); // 上面那一區已經列了
  });

  it("摘要", () => {
    expect(overrideSummary([])).toBeNull();
    expect(
      overrideSummary([
        { perm_key: "mod.finance", effect: "grant" },
        { perm_key: "payroll.money", effect: "deny" },
      ]),
    ).toBe("開通 1 項、關閉 1 項");
  });
});
