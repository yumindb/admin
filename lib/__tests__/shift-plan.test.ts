import { describe, expect, it } from "vitest";
import { leaveDates } from "@/lib/leaves/rules";
import { overtimeDayKind } from "@/lib/overtime/form";
import {
  checkChange,
  checkPlan,
  defaultPlan,
  monthDates,
  nextMonth,
  planBook,
  planKinds,
  planProblems,
} from "@/lib/payroll/shift-plan";

/** 2027-02-01 是週一;2/3、2/4 當成國定假日 */
const feb = monthDates("2027-02");
const none = new Set<string>();
const holidays = new Set(["2027-02-03", "2027-02-04"]);
const d = (n: number) => `2027-02-${String(n).padStart(2, "0")}`;
const draft = (over = {}) => ({ month: "2027-02", from: d(1), around: [] as string[], holidays: none, ...over });

describe("每月班表:預設與月份", () => {
  it("跨年與二月的天數", () => {
    expect(nextMonth("2026-12")).toBe("2027-01");
    expect(nextMonth("2027-01", -1)).toBe("2026-12");
    expect(nextMonth("2027-01", 2)).toBe("2027-03");
    expect(feb).toHaveLength(28);
  });
  it("週一到週六,扣掉國定假日和標過的排休;月中才排就從那天開始", () => {
    const days = defaultPlan("2027-02", d(1), holidays, new Set([d(5)]));
    expect(days).not.toContain(d(7)); // 週日
    expect(days).not.toContain(d(3));
    expect(days).not.toContain(d(5));
    expect(days).toContain(d(6)); // 週六
    expect(defaultPlan("2027-02", d(20), none, none)[0]).toBe(d(20));
  });
  it("預設的班表一定送得出去", () => {
    expect(checkPlan(defaultPlan("2027-02", d(1), holidays, none), draft({ holidays }))).toBeNull();
    expect(checkPlan(defaultPlan("2027-02", d(1), none, none), draft())).toBeNull();
  });
});

describe("每月班表:能不能送出", () => {
  it("沒排、重複、不是這個月、已經過去的都擋", () => {
    expect(checkPlan([], draft())).toBe("還沒排要上班的日子");
    for (const days of [[d(1), d(1)], ["2027-03-01"], ["2027-02-30"]]) expect(checkPlan(days, draft())).toMatch("日期不對");
    expect(checkPlan([d(1)], draft({ from: d(2) }))).toMatch("日期不對");
  });
  it("一週 7 天都排 → 要空一天;連續 6 天可以", () => {
    expect(checkPlan(feb.slice(0, 7), draft())).toBe("2/7 那一週排太滿，要空一天休息");
    expect(checkPlan(feb.slice(0, 6), draft())).toBeNull();
  });
  it("跨週連續 7 天也不行", () => {
    // 週三到下週二,兩週各自都沒滿
    expect(checkPlan(feb.slice(2, 9), draft())).toBe("2/3 到 2/9 連續上班 7 天，最多 6 天，中間要休 1 天");
  });
  it("跟上個月接起來算;當週要連上個月的日子一起數", () => {
    const around = ["2027-01-27", "2027-01-28", "2027-01-29", "2027-01-30", "2027-01-31"];
    expect(checkPlan([d(1), d(2)], draft({ around }))).toMatch("1/27 到 2/2 連續上班 7 天");
    expect(checkPlan([d(1)], draft({ around }))).toBeNull();
  });
  it("國定假日放假也占那一週 1 天,不能拿來當休息日", () => {
    const one = new Set([d(3)]);
    const days = [1, 2, 4, 5, 6, 7].map(d);
    expect(planProblems(days, [], one)).toMatchObject({ mustRest: [d(7)], offHoliday: true });
    expect(checkPlan(days, draft({ holidays: one }))).toBe("2/7 那一週排太滿，除了國定假日，還要再空一天休息");
    expect(checkPlan(days.slice(0, 5), draft({ holidays: one }))).toBeNull();
  });
  it("主管看得到哪幾天是休息日上班、國定假日上班", () => {
    const kinds = planKinds([1, 2, 3, 4, 5, 6].map(d), [], new Set([d(3)]));
    expect(kinds[d(3)]).toBe("holiday");
    expect(kinds[d(6)]).toBe("rest");
    expect(kinds[d(5)]).toBe("work");
  });
});

describe("改班", () => {
  const plan = { days: [1, 2, 3, 4, 5, 8, 9, 10, 11, 12].map(d), around: [], holidays: none, today: d(2) };
  it("過去的、本來就是那樣的不能改;改成不上班都可以", () => {
    expect(checkChange(d(1), false, plan, [])).toMatch("已經過了");
    expect(checkChange(d(3), true, plan, [])).toBe("那天本來就要上班");
    expect(checkChange(d(6), false, plan, [])).toBe("那天本來就沒有排班");
    expect(checkChange(d(3), false, plan, [])).toBeNull();
  });
  it("加一天可以;等同意的改班當作會通過一起算", () => {
    expect(checkChange(d(6), true, plan, [])).toBeNull();
    expect(checkChange(d(7), true, plan, [{ work_date: d(6), to_work: true }])).toMatch("那一週已經排滿");
    // 2/7(日)接著下一週 5 天 = 6 天連續;2/6 也在等 → 變成 12 天
    const week2 = { ...plan, days: [4, 5, 8, 9, 10].map(d) };
    expect(checkChange(d(7), true, week2, [{ work_date: d(6), to_work: true }])).toMatch("會連續上班 7 天");
    expect(checkChange(d(7), true, week2, [{ work_date: d(6), to_work: false }])).toBeNull();
  });
});

describe("那天有沒有排班", () => {
  const book = planBook(
    [
      { user_id: "a", work_date: d(1) },
      { user_id: "b", work_date: d(1) },
      { user_id: "b", work_date: "2027-01-28" },
    ],
    [{ user_id: "a", month: "2027-02", from_date: d(1) }],
  );
  it("沒有確認過:那一週有排班、這天沒排才算沒排班;整週都沒排 = 不知道", () => {
    expect(book.off("b", d(3))).toBe(true);
    expect(book.off("b", d(1))).toBe(false);
    expect(book.off("b", d(10))).toBe(false);
  });
  it("雙方確認過:整個月沒排的都算沒排班,確認以前的日子不算", () => {
    expect(book.off("a", d(20))).toBe(true);
    expect(book.off("a", d(1))).toBe(false);
    expect(book.confirmed("a", d(20))).toBe(true);
    expect(book.confirmed("a", "2027-01-31")).toBe(false);
  });
  it("確認過的月份只管自己那幾天:月底那一週上個月的日子還是不知道", () => {
    // 2027-04-01 是週四,同一週的 3/30 屬於上個月
    const mid = planBook([{ user_id: "c", work_date: "2027-04-01" }], [{ user_id: "c", month: "2027-04", from_date: "2027-04-01" }]);
    expect(mid.off("c", "2027-03-30")).toBe(false);
    expect(mid.off("c", "2027-04-02")).toBe(true);
  });
});

describe("班表接到請假和加班", () => {
  it("沒有排班的日子不算請假天數;留職停薪算日曆天", () => {
    const ctx = { payType: "daily" as const, holidays: new Map<string, boolean>(), dayOffs: new Set([d(6), d(7)]) };
    expect(leaveDates("absence", d(5), d(8), ctx)).toEqual([d(5), d(8)]);
    expect(leaveDates("unpaid", d(5), d(8), ctx)).toHaveLength(4);
  });
  const ctx = (planned: [number, boolean][], recorded: [number, number][] = []) => ({
    holidays: new Map<string, boolean>(),
    recorded: new Map(recorded.map(([n, v]) => [d(n), v])),
    planned: new Map(planned.map(([n, v]) => [d(n), v])),
  });
  const week = (on: number[]) => [1, 2, 3, 4, 5, 6, 7].map((n): [number, boolean] => [n, on.includes(n)]);
  it("照班表算那一週第幾天:第 6 天是假日加班,排班少的那一週週六還是平日", () => {
    expect(overtimeDayKind(d(6), "daily", ctx(week([1, 2, 3, 4, 5, 6])))).toBe("rest");
    expect(overtimeDayKind(d(6), "daily", ctx(week([1, 2, 6])))).toBe("weekday");
  });
  it("沒有排班的日子來上班 → 假日加班;加上那天就滿 7 天 → 一定要休息", () => {
    expect(overtimeDayKind(d(3), "daily", ctx(week([1, 2, 4, 5])))).toBe("rest");
    expect(overtimeDayKind(d(3), "daily", ctx(week([1, 2, 4, 5, 6, 7])))).toBe("weekly");
  });
  it("沒有確認過的班表照原本的算法;月薪不看班表", () => {
    expect(overtimeDayKind(d(3), "daily", ctx([]))).toBe("weekday");
    expect(overtimeDayKind(d(6), "daily", ctx([]))).toBe("rest");
    expect(overtimeDayKind(d(3), "monthly", ctx(week([1])))).toBe("weekday");
  });
});
