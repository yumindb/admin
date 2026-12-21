import { describe, expect, it } from "vitest";
import { groupRejectedBySupervisor, type StuckRejectedLog } from "@/lib/alerts/rejected-groups";

const log = (id: string, supervisorId: string, days: number): StuckRejectedLog => ({
  id,
  supervisorId,
  supervisorName: supervisorId,
  caseTitle: "案件",
  logDate: "2026-12-01",
  days,
});

describe("groupRejectedBySupervisor", () => {
  it("同一位主任合成一組,最久的排前面", () => {
    const groups = groupRejectedBySupervisor([log("1", "甲", 5), log("2", "乙", 30), log("3", "甲", 40)]);
    expect(groups.map((g) => [g.supervisorId, g.maxDays, g.logs.map((l) => l.id)])).toEqual([
      ["甲", 40, ["3", "1"]],
      ["乙", 30, ["2"]],
    ]);
  });

  it("沒有退件 → 空的", () => {
    expect(groupRejectedBySupervisor([])).toEqual([]);
  });
});
