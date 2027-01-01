import { describe, expect, it } from "vitest";
import { noShowDays } from "@/lib/day-check/no-show";
import { returnDue } from "@/lib/leaves/stop-reminder";

describe("該來沒來、也沒請假的日子", () => {
  const plan = new Set(["2027-01-04", "2027-01-05", "2027-01-07"]);
  const base = { from: "2027-01-01", to: "2027-01-08", planned: (d: string) => plan.has(d) };
  it("只看有排班的日子,有交代的不算", () => {
    expect(noShowDays({ ...base, accounted: () => false })).toEqual([...plan]);
    expect(noShowDays({ ...base, accounted: (d) => d === "2027-01-05" })).toEqual(["2027-01-04", "2027-01-07"]);
  });
  it("到職前、離職後不算", () => {
    expect(noShowDays({ ...base, hired: "2027-01-05", left: "2027-01-06", accounted: () => false })).toEqual(["2027-01-05"]);
  });
});

describe("留職停薪快復職的提醒", () => {
  const on = "2027-02-01";
  it("7 天內一次、前一天一次;那天到了就不提醒", () => {
    expect(returnDue(on, "2027-01-24", null)).toBe(false);
    expect(returnDue(on, "2027-01-25", null)).toBe(true);
    expect(returnDue(on, "2027-01-26", "2027-01-25")).toBe(false);
    expect(returnDue(on, "2027-01-31", "2027-01-25")).toBe(true);
    expect(returnDue(on, "2027-01-31", "2027-01-31")).toBe(false);
    expect(returnDue(on, on, null)).toBe(false);
  });
  it("排程有一天沒跑,隔天補;延長過的重新提醒", () => {
    expect(returnDue(on, "2027-01-28", null)).toBe(true);
    expect(returnDue("2027-03-01", "2027-02-22", "2027-01-31")).toBe(true);
  });
});
