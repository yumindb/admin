import { describe, expect, it } from "vitest";
import { formatDateTW, formatTW } from "@/lib/datetime";

describe("給人看的時間", () => {
  it("只用一般空白(伺服器和瀏覽器寫出來的字要一樣)", () => {
    for (const iso of ["2027-01-01T04:25:00Z", "2026-12-31T16:05:00Z"]) {
      expect(formatTW(iso) + formatDateTW(iso, { weekday: "short", month: "numeric", day: "numeric" })).not.toMatch(/[^\S ]/);
    }
  });
  it("一律是台灣時間", () => {
    expect(formatTW("2027-01-01T04:25:00Z")).toBe("2027/1/1 下午12:25:00");
    expect(formatDateTW("2026-12-31T16:05:00Z")).toBe("2027/1/1");
  });
  it("沒有值就是空字串", () => {
    expect([formatTW(null), formatTW("亂寫"), formatDateTW(undefined)]).toEqual(["", "", ""]);
  });
});
