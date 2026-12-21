import { describe, expect, it } from "vitest";
import { parsePunchEnabled } from "@/lib/attendance/settings";
import { buildModuleCards } from "@/lib/module-cards";
import { buildNav, PUNCH_OFF_LABEL } from "@/lib/nav";
import { effectivePerms } from "@/lib/perms/effective";

describe("打卡功能開關", () => {
  it("沒設定過、設定壞掉 = 開著", () => {
    expect(parsePunchEnabled(null)).toBe(true);
    expect(parsePunchEnabled({ enabled: "no" })).toBe(true);
    expect(parsePunchEnabled({ enabled: true })).toBe(true);
    expect(parsePunchEnabled({ enabled: false })).toBe(false);
  });

  const nav = (role: string, punchOn?: boolean) =>
    buildNav({
      role,
      perms: effectivePerms({ role }),
      approvalsBadge: 0,
      leavesBadge: 0,
      proxyActive: false,
      punchOn,
    });
  const allItems = (n: ReturnType<typeof buildNav>) => n.zones.flatMap((z) => z.pages);

  it("關掉:手機底部不佔一格,電腦上改叫「我的班表」", () => {
    for (const role of ["field_assistant", "site_supervisor"]) {
      expect(nav(role).mobileTabs.some((t) => t.href === "/attendance")).toBe(true);
      const off = nav(role, false);
      expect(off.mobileTabs.some((t) => t.href === "/attendance")).toBe(false);
      expect(allItems(off).find((i) => i.href === "/attendance")?.label).toBe(PUNCH_OFF_LABEL);
    }
  });

  it("關掉:「全部功能」不再出現今日打卡、工時對帳", () => {
    const text = (punchOn: boolean) =>
      JSON.stringify(
        buildModuleCards({
          role: "owner",
          perms: effectivePerms({ role: "owner" }),
          systemAdmin: false,
          proxyActive: false,
          punchOn,
        }),
      );
    expect(text(false)).not.toContain("/reports/today-attendance");
    expect(text(false)).not.toContain("/reports/work-hours");
  });
});
