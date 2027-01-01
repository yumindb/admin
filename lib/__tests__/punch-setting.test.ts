import { describe, expect, it } from "vitest";
import { outOfRange } from "@/lib/attendance/range";
import { parsePunchEnabled, parsePunchSetting } from "@/lib/attendance/settings";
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

  it("範圍外能不能打:沒設過就是能打", () => {
    expect(parsePunchSetting({ enabled: true })).toEqual({ enabled: true, range_only: false });
    expect(parsePunchSetting({ enabled: false, range_only: true })).toEqual({ enabled: false, range_only: true });
    expect(parsePunchSetting({ enabled: true, range_only: "x" })).toEqual({ enabled: true, range_only: false });
  });

  it("擋不擋:太遠、沒定位、沒選工地要擋;工地沒座標照收;定位誤差最多讓 100 公尺", () => {
    const site = { lat: 24, lng: 120, geofence_radius_m: 200 };
    // 緯度差 0.001 度 ≈ 111 公尺
    const at = (meters: number, accuracy_m: number | null = null) => ({ lat: 24 + meters / 111_195, lng: 120, accuracy_m });
    expect(outOfRange(site, at(150))).toBe(false);
    expect(outOfRange(site, at(260))).toBe(true);
    expect(outOfRange(site, at(260, 80))).toBe(false);
    expect(outOfRange(site, at(900, 5000))).toBe(true);
    expect(outOfRange(site, null)).toBe(true);
    expect(outOfRange(null, at(0))).toBe(true);
    expect(outOfRange({ ...site, lat: null }, null)).toBe(false);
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
