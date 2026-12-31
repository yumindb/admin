import { describe, expect, it } from "vitest";
import {
  canActOnLeave,
  canApplyLeave,
  fullDayLeaveDates,
  getApprovalChain,
  hoursBetween,
  isLateLeave,
  leaveDayOf,
  leaveHours,
  nextStep,
} from "@/lib/leave";

describe("getApprovalChain — 簽核鏈依申請人角色往上送", () => {
  it("現場人員:主任 → 助理 → 老闆", () => {
    expect(getApprovalChain("field_assistant")).toEqual([
      "site_supervisor",
      "office_staff",
      "owner",
    ]);
  });

  it("工地主任:助理 → 老闆", () => {
    expect(getApprovalChain("site_supervisor")).toEqual(["office_staff", "owner"]);
  });

  it("辦公室助理:老闆", () => {
    expect(getApprovalChain("office_staff")).toEqual(["owner"]);
  });

  it("老闆沒有上層 → 空鏈,不能申請", () => {
    expect(getApprovalChain("owner")).toEqual([]);
    expect(canApplyLeave("owner")).toBe(false);
    expect(canApplyLeave("field_assistant")).toBe(true);
  });

  it("審閱人不在階層裡:自己請假直接給老闆,也不會出現在別人的鏈上", () => {
    expect(getApprovalChain("reviewer")).toEqual(["owner"]);
    expect(canApplyLeave("reviewer")).toBe(true);
    expect(getApprovalChain("office_staff")).not.toContain("reviewer");
    expect(getApprovalChain("field_assistant")).not.toContain("reviewer");
  });
});

describe("nextStep — 推進簽核鏈", () => {
  const chain = getApprovalChain("field_assistant");

  it("逐關推進,最後一關回 null(整份 approved)", () => {
    expect(nextStep(chain, "site_supervisor")).toBe("office_staff");
    expect(nextStep(chain, "office_staff")).toBe("owner");
    expect(nextStep(chain, "owner")).toBeNull();
  });

  it("current 為 null 或不在鏈上 → null(防呆)", () => {
    expect(nextStep(chain, null)).toBeNull();
    expect(nextStep(["owner"], "site_supervisor")).toBeNull();
  });
});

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

describe("canActOnLeave — 誰能簽這筆假單", () => {
  const base = {
    status: "pending" as const,
    current_step: "office_staff" as const,
    applicant_id: "user-a",
  };

  it("pending + 輪到我的 role + 不是本人 → 可簽", () => {
    expect(canActOnLeave(base, "office_staff", "user-b")).toBe(true);
  });

  it("不是我的關卡 → 不可簽", () => {
    expect(canActOnLeave(base, "owner", "user-b")).toBe(false);
  });

  it("自己不能簽自己的假單", () => {
    expect(canActOnLeave(base, "office_staff", "user-a")).toBe(false);
  });

  it("已核准 / 已退回的單不能再簽", () => {
    expect(canActOnLeave({ ...base, status: "approved" }, "office_staff", "user-b")).toBe(false);
    expect(canActOnLeave({ ...base, status: "rejected" }, "office_staff", "user-b")).toBe(false);
  });
});
