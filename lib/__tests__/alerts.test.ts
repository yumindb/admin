import { describe, expect, it } from "vitest";
import { missingToday } from "../alerts/on-leave";
import {
  AlertThresholdsSchema,
  DEFAULT_ALERT_THRESHOLDS,
  parseAlertThresholds,
} from "../alerts/settings";
import { isOnMonthRoster } from "../payroll/attendance-days";
import { isCaseBehind, type CaseStats } from "../case-progress";

describe("提醒天數", () => {
  it("沒設定、設定壞掉 → 回預設(跟以前寫死的數字一樣)", () => {
    for (const raw of [null, undefined, "x", [], { pending_days: "abc" }, { pending_days: 0 }]) {
      expect(parseAlertThresholds(raw)).toEqual(DEFAULT_ALERT_THRESHOLDS);
    }
    expect(DEFAULT_ALERT_THRESHOLDS).toEqual({
      pending_days: 2,
      rejected_days: 2,
      stale_case_days: 5,
      due_soon_days: 7,
      snooze_days: 7,
      behind_gap_pp: 20,
      force_reject_days: 7,
      force_delete_days: 30,
    });
  });

  it("只改一格,其他照預設", () => {
    expect(parseAlertThresholds({ stale_case_days: 10 })).toEqual({
      ...DEFAULT_ALERT_THRESHOLDS,
      stale_case_days: 10,
    });
  });

  it("刪除的天數不能比強制退回短,錯誤掛在刪除那一格", () => {
    const res = AlertThresholdsSchema.safeParse({ force_reject_days: 10, force_delete_days: 5 });
    expect(res.success).toBe(false);
    expect(res.error?.issues[0].path).toEqual(["force_delete_days"]);
  });
});

describe("今日未打卡", () => {
  it("打過卡、請假的都不列", () => {
    const people = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(missingToday(people, new Set(["a"]), new Map([["b", "annual"]]))).toEqual([{ id: "c" }]);
  });
});

describe("停用的帳號在當月名單", () => {
  const rules = { included: [], excluded: ["x"] };
  const person = (id: string, isActive: boolean, role = "field_assistant") => ({ id, role, isActive });
  it("那個月有資料才列", () => {
    expect(isOnMonthRoster(person("a", false), rules, true)).toBe(true);
    expect(isOnMonthRoster(person("a", false), rules, false)).toBe(false);
    expect(isOnMonthRoster(person("a", true), rules, false)).toBe(true);
  });
  it("移出名單的人有資料也不列", () => {
    expect(isOnMonthRoster(person("x", false), rules, true)).toBe(false);
  });
});

describe("落後門檻可調", () => {
  it("差 25 個百分點:門檻 20 算落後、30 不算", () => {
    const stats = { progressPct: 25, startedDaysAgo: 50, plannedDays: 100 } as CaseStats;
    expect(isCaseBehind(stats)).toBe(true);
    expect(isCaseBehind(stats, 30)).toBe(false);
  });
});
