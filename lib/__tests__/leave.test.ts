import { describe, expect, it } from "vitest";
import {
  fullDayLeaveDates,
  hoursBetween,
  isLateLeave,
  leaveDayOf,
  leaveHours,
} from "@/lib/leave";

describe("leaveHours — 請假時數(扣午休、一天 8 小時)", () => {
  const h = (a: string, b: string) => leaveHours(`${a}:00+08:00`, `${b}:00+08:00`);
  it("整天 8 小時,上下午各 4 小時", () => {
    expect(h("2026-05-01T08:00", "2026-05-01T17:00")).toBe(8);
    expect(h("2026-05-01T09:00", "2026-05-01T18:00")).toBe(8);
    expect(h("2026-05-01T08:00", "2026-05-01T12:00")).toBe(4);
    expect(h("2026-05-01T13:00", "2026-05-01T17:00")).toBe(4);
  });
  it("同一天最多 8 小時;晚上照實際時間", () => {
    expect(h("2026-05-01T07:00", "2026-05-01T20:00")).toBe(8);
    expect(h("2026-05-01T18:00", "2026-05-01T21:30")).toBe(3.5);
    expect(h("2026-05-01T00:00", "2026-05-02T00:00")).toBe(8);
  });
  it("跨好幾天:每天 8 小時,頭尾照上班時間算", () => {
    expect(h("2026-05-04T08:00", "2026-05-06T17:00")).toBe(24);
    expect(h("2026-05-04T13:00", "2026-05-05T12:00")).toBe(8);
  });
  it("跨日晚班照實際時間差", () => {
    expect(h("2026-05-04T22:00", "2026-05-05T02:00")).toBe(4);
  });
  it("只碰到午休、結束早於開始、無效輸入 → 0", () => {
    expect(h("2026-05-01T12:00", "2026-05-01T13:00")).toBe(0);
    expect(h("2026-05-02T08:00", "2026-05-01T08:00")).toBe(0);
    expect(leaveHours("not-a-date", "2026-05-01T08:00:00+08:00")).toBe(0);
  });
});

describe("hoursBetween — 時數計算(四捨五入到 0.5)", () => {
  it("一般工作日 08:30 → 17:30 = 9 小時", () => {
    expect(hoursBetween("2026-05-01T08:30:00+08:00", "2026-05-01T17:30:00+08:00")).toBe(9);
  });

  it("跨到 0.25 小時會捨入到最近的 0.5", () => {
    // 8:00 → 12:15 = 4.25 → 4.5(Math.round(8.5)/2)
    expect(hoursBetween("2026-05-01T08:00:00+08:00", "2026-05-01T12:15:00+08:00")).toBe(4.5);
  });

  it("結束早於開始 / 無效輸入 → 0", () => {
    expect(hoursBetween("2026-05-02T08:00:00+08:00", "2026-05-01T08:00:00+08:00")).toBe(0);
    expect(hoursBetween("not-a-date", "2026-05-01T08:00:00+08:00")).toBe(0);
  });
});

describe("辦公室 8:30–17:30", () => {
  const h = (a: string, b: string, role: "office_staff" | "field_assistant" = "office_staff") =>
    leaveHours(`2027-01-${a}:00+08:00`, `2027-01-${b}:00+08:00`, leaveDayOf(role));

  it("整天、半天、跨好幾天都照自己的上班時間算", () => {
    expect(h("05T08:30", "05T17:30")).toBe(8);
    expect(h("05T08:30", "05T12:00")).toBe(3.5);
    expect(h("05T13:00", "05T17:30")).toBe(4.5);
    expect(h("05T13:00", "07T12:00")).toBe(4.5 + 8 + 3.5);
    // 現場照舊
    expect(h("05T13:00", "07T12:00", "field_assistant")).toBe(4 + 8 + 4);
  });
});

describe("事先申請、整天假", () => {
  it("第一天已經過了才送 = 沒有事先申請;當天臨時送的不算", () => {
    const start_at = "2027-01-05T08:00:00+08:00";
    expect(isLateLeave({ start_at, submitted_at: "2027-01-04T20:00:00+08:00" })).toBe(false);
    expect(isLateLeave({ start_at, submitted_at: "2027-01-05T23:50:00+08:00" })).toBe(false);
    expect(isLateLeave({ start_at, submitted_at: "2027-01-06T00:10:00+08:00" })).toBe(true);
  });

  it("整天假涵蓋哪幾天:現場、辦公室的一天都算;半天不算", () => {
    const f = (a: string, b: string) => fullDayLeaveDates(`2027-01-${a}:00+08:00`, `2027-01-${b}:00+08:00`);
    expect(f("05T08:00", "05T17:00")).toEqual(["2027-01-05"]);
    expect(f("05T08:30", "05T17:30")).toEqual(["2027-01-05"]);
    expect(f("05T08:00", "05T12:00")).toEqual([]);
    expect(f("05T13:00", "07T12:00")).toEqual(["2027-01-06"]);
    expect(f("05T00:00", "07T00:00")).toEqual(["2027-01-05", "2027-01-06"]);
  });
});
