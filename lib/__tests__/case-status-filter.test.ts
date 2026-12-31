import { describe, expect, it } from "vitest";
import { countByStatus, parseCaseStatusFilter } from "@/lib/reports/case-status-filter";

describe("報表的案件狀態篩選", () => {
  it("預設進行中;認得網址上的狀態;舊網址 all=1 = 全部", () => {
    expect(parseCaseStatusFilter({})).toBe("active");
    expect(parseCaseStatusFilter({ status: "paused" })).toBe("paused");
    expect(parseCaseStatusFilter({ status: "亂填" })).toBe("active");
    expect(parseCaseStatusFilter({ all: "1" })).toBe("all");
  });

  it("各狀態件數,全部 = 總和", () => {
    expect(countByStatus([{ status: "active" }, { status: "active" }, { status: "closed" }])).toEqual({
      active: 2,
      paused: 0,
      closed: 1,
      all: 3,
    });
  });
});
