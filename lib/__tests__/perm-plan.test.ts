import { describe, expect, it } from "vitest";
import { ALL_ROLES, PERMS, childPerms, modPerm } from "../modules";
import { effectivePerms, type PermOverride } from "../perms/effective";
import { planAccessChange } from "../perms/plan";

/** 對某個人按下「打開 / 關掉」,實際要改哪幾列(lib/perms/plan.ts) */
const owner = { id: "boss", role: "owner" };

function press(role: string, permKey: string, open: boolean, overrides: PermOverride[] = []) {
  const plan = planAccessChange({ actor: owner, target: { id: "t", role }, overrides, permKey, open });
  if (!plan.ok) return { ...plan, after: overrides, perms: effectivePerms({ role, overrides }) };
  const after = new Map(overrides.map((o) => [o.perm_key, o]));
  for (const w of plan.writes) {
    if (w.effect === null) after.delete(w.permKey);
    else after.set(w.permKey, { perm_key: w.permKey, effect: w.effect });
  }
  const list = [...after.values()];
  return { ...plan, after: list, perms: effectivePerms({ role, overrides: list }) };
}

describe("打開 / 關掉一個功能", () => {
  it("角色本來沒有的打開 = 記一列開通;再關掉 = 拿掉那一列,不留多餘的設定", () => {
    const on = press("office_staff", "payroll.money", true);
    expect(on.after).toEqual([{ perm_key: "payroll.money", effect: "grant" }]);
    expect(on.perms.has("payroll.money")).toBe(true);
    expect(press("office_staff", "payroll.money", false, on.after).after).toEqual([]);
  });

  it("角色本來就有的關掉 = 記一列關閉;再打開 = 拿掉那一列", () => {
    const off = press("office_staff", "mod.staff", false);
    expect(off.after).toEqual([{ perm_key: "mod.staff", effect: "deny" }]);
    expect(press("office_staff", "mod.staff", true, off.after).after).toEqual([]);
  });

  it("關掉「案件」,開案與修改一起關;重新打開,兩個一起回來", () => {
    const off = press("office_staff", "mod.cases", false);
    expect(off.perms.has("mod.cases")).toBe(false);
    expect(off.perms.has("cases.manage")).toBe(false);
    expect(press("office_staff", "mod.cases", true, off.after).after).toEqual([]);
  });

  it("單獨關掉的細項,不會因為別的功能打開就回來", () => {
    const off = press("office_staff", "cases.manage", false);
    expect(off.perms.has("mod.cases")).toBe(true);
    expect(press("office_staff", "mod.ask", true, off.after).perms.has("cases.manage")).toBe(false);
  });

  it("打開細項時,上一層沒有就一起開(現場人員開「排班編輯」→ 看得到排班)", () => {
    const on = press("field_assistant", "schedule.edit", true);
    expect(on.perms.has("schedule.edit")).toBe(true);
    expect(on.perms.has("mod.schedule")).toBe(true);
  });

  it("已經是那個樣子就什麼都不寫", () => {
    expect(press("owner", "mod.cases", true).after).toEqual([]);
    expect(press("office_staff", "payroll.money", false).after).toEqual([]);
  });

  it("不能改自己的、不能動跟著名單走的", () => {
    const self = planAccessChange({ actor: owner, target: owner, overrides: [], permKey: "mod.cases", open: false });
    expect(self.ok).toBe(false);
    expect(press("office_staff", "mod.system", true).ok).toBe(false);
    expect(press("field_assistant", "logs.write", true).ok).toBe(false);
  });

  it("每個角色、每個功能:按得下去的,按完真的變成那個樣子,而且按回來就跟原本一樣", () => {
    for (const role of ALL_ROLES) {
      const before = effectivePerms({ role });
      for (const p of PERMS) {
        const want = !before.has(p.key);
        const first = press(role, p.key, want);
        if (!first.ok) continue;
        expect(first.perms.has(p.key), `${role} ${p.key}`).toBe(want);
        // 沒有上一層功能就不會只剩細項
        if (p.kind === "module" && !want) {
          for (const c of childPerms(p.key)) expect(first.perms.has(c.key), `${role} ${c.key}`).toBe(false);
        }
        if (p.withModule && want) expect(first.perms.has(modPerm(p.module)), `${role} ${p.key}`).toBe(true);
        const back = press(role, p.key, !want, first.after);
        expect(back.ok, `${role} ${p.key} 按回來`).toBe(true);
        expect(back.perms.has(p.key), `${role} ${p.key} 按回來`).toBe(!want);
      }
    }
  });
});
