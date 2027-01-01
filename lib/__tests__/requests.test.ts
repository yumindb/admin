import { describe, expect, it } from "vitest";
import type { PayProfile } from "@/lib/payroll/pay-profiles";
import { payItemNameProblem } from "@/lib/payroll/pay-items";
import { RequestRulesSchema } from "@/lib/payroll/settings";
import {
  advanceLimit,
  advancePlan,
  advanceProblem,
  earnedThisMonth,
  movePlan,
  needsPlan,
  planNotes,
  planText,
} from "@/lib/requests/advance";
import {
  NOT_ELIGIBLE,
  byReceipt,
  checkAllowance,
  paidAmount,
  reasonForEmployee,
  serviceMonths,
  type AllowancePerson,
  type Claim,
} from "@/lib/requests/allowance";

/* 這裡的金額、門檻都是編的。實際的只在資料庫 */
const rules = RequestRulesSchema.parse({
  advance_open: true,
  advance_pct: 40,
  allowance_open: true,
  attend_year_days: 200,
  attend_month_days: 20,
  health_years: 1,
  health_aid: 1000,
  marry_years: 1,
  marry_aid: 1100,
  birth_years: 1,
  birth_aid: 1200,
  trip_years: 2,
  trip_aid: 1300,
  trip_lead_years: 4,
  trip_lead_aid: 2600,
  school_years: 2,
  school_aid: 1400,
  school_top_years: 5,
  school_top_aid: 2800,
  school_month: 8,
  sport_aid: 0,
  refer_3: 100,
  refer_6: 200,
  refer_12: 300,
  trip_held_years: [2029],
});

const profile = (type: "daily" | "monthly", amount: number, from = "2026-01-01"): PayProfile =>
  ({
    id: `${type}${from}`,
    user_id: "a",
    employment_type: type,
    amount,
    effective_from: from,
    note: null,
    created_by: null,
    created_at: `${from}T00:00:00Z`,
  }) as PayProfile;

describe("設定的預設值", () => {
  it("沒設定 = 都不開放,金額與門檻都是 0(程式是公開的,不能寫實際數字)", () => {
    const d = RequestRulesSchema.parse({});
    expect(d.advance_open || d.allowance_open).toBe(false);
    for (const [k, v] of Object.entries(d)) if (typeof v === "number" && k !== "school_month") expect(v, k).toBe(0);
  });
});

describe("預支:怎麼扣回", () => {
  it("每月扣一樣的,最後一期扣剩下的,跨年", () => {
    const plan = advancePlan(10000, 4000, "2027-11");
    expect(plan).toEqual([
      { month: "2027-11", amount: 4000 },
      { month: "2027-12", amount: 4000 },
      { month: "2028-01", amount: 2000 },
    ]);
    expect(planText(plan)).toBe("11 月薪水開始，每月扣 4,000 元，共 3 期，最後一期 2,000 元，2028 年 1 月還完");
    expect(planNotes(plan)).toEqual(["第 1／3 期，扣完還剩 6,000 元", "第 2／3 期，扣完還剩 2,000 元", "第 3／3 期，扣完還清"]);
  });

  it("一次扣完", () => {
    expect(planText(advancePlan(5000, 5000, "2027-01"))).toBe("1 月薪水一次扣回 5,000 元");
    expect(advancePlan(5000, 0, "2027-01")).toEqual([]);
  });

  it("總額永遠等於預支金額", () => {
    for (const [a, p] of [[9999, 1], [1, 1], [12345, 678], [3000, 1000]]) {
      expect(advancePlan(a, p, "2027-01").reduce((t, r) => t + r.amount, 0)).toBe(a);
    }
  });

  it("這一期少扣:剩下的從下個月照原本的重排;不扣就整期往後", () => {
    const open = advancePlan(9000, 3000, "2027-03");
    expect(movePlan({ open, per: 3000, to: 1000, active: true })).toEqual({
      rows: [
        { month: "2027-03", amount: 1000 },
        { month: "2027-04", amount: 3000 },
        { month: "2027-05", amount: 3000 },
        { month: "2027-06", amount: 2000 },
      ],
      due: 0,
    });
    expect(movePlan({ open, per: 3000, to: 0, active: true }).rows[0].month).toBe("2027-04");
    expect(movePlan({ open, per: 3000, to: 9000, active: true }).rows).toHaveLength(1);
  });

  it("已離職:扣不到的變成要本人另外還", () => {
    const open = advancePlan(9000, 9000, "2027-03");
    expect(movePlan({ open, per: 9000, to: 4000, active: false })).toEqual({
      rows: [{ month: "2027-03", amount: 4000 }],
      due: 5000,
    });
  });
});

describe("預支:這個月做到多少、要不要還款計畫", () => {
  it("日薪看出勤登記;未來、上個月的不算;月中調薪分開算", () => {
    const r = earnedThisMonth({
      today: "2027-02-10",
      hiredOn: "2026-01-01",
      payProfiles: [profile("daily", 1000), profile("daily", 1200, "2027-02-05")],
      attendance: [
        { work_date: "2027-01-31", days: 1 },
        { work_date: "2027-02-01", days: 1 },
        { work_date: "2027-02-05", days: 0.5 },
        { work_date: "2027-02-11", days: 1 },
      ],
      monthlyDivisor: 30,
    });
    expect(r).toEqual({ daily: true, days: 1.5, pay: 1600 });
  });

  it("月薪看在職天數,月中到職從到職日算,31 天的月份不超過整個月", () => {
    const base = { payProfiles: [profile("monthly", 30000)], attendance: [], monthlyDivisor: 30 };
    expect(earnedThisMonth({ ...base, today: "2027-01-10", hiredOn: "2026-05-01" })).toEqual({ daily: false, days: 10, pay: 10000 });
    expect(earnedThisMonth({ ...base, today: "2027-01-10", hiredOn: "2027-01-06" }).pay).toBe(5000);
    expect(earnedThisMonth({ ...base, today: "2027-01-31", hiredOn: "2026-05-01" }).pay).toBe(30000);
    expect(earnedThisMonth({ ...base, today: "2027-01-10", hiredOn: "2027-02-01" }).pay).toBe(0);
  });

  it("剛好到上限不用寫,多一塊就要;之前沒扣完的也算", () => {
    const limit = advanceLimit(10001, 40);
    expect(limit).toBe(4000);
    expect(needsPlan(4000, 0, limit)).toBe(false);
    expect(needsPlan(4001, 0, limit)).toBe(true);
    expect(needsPlan(1000, 3500, limit)).toBe(true);
  });

  it("填錯的訊息,而且不透露上限", () => {
    const ok = { amount: 5000, reason: "急用", needPlan: false, per: 0 };
    expect(advanceProblem(ok)).toBeNull();
    expect(advanceProblem({ ...ok, amount: 0 })).toBe("要填預支金額");
    expect(advanceProblem({ ...ok, reason: " " })).toBe("要寫為什麼要預支");
    expect(advanceProblem({ ...ok, per: 6000, needPlan: true })).toBe("每個月扣的比預支的還多");
    const plan = advanceProblem({ ...ok, needPlan: true });
    expect(plan).toBe("這個金額要寫還款計畫，填每個月扣多少");
    expect(plan).not.toMatch(/[0-9%％]/);
  });
});

describe("津貼:資格", () => {
  const office: AllowancePerson = { id: "me", office: true, rank: "staff", hiredOn: "2024-03-15", active: true, yearDays: 0 };
  const field: AllowancePerson = { ...office, office: false, yearDays: 210 };
  const ask = (
    key: Parameters<typeof checkAllowance>[0],
    person: AllowancePerson,
    more: Partial<Parameters<typeof checkAllowance>[1]> = {},
  ) => checkAllowance(key, { person, date: "2027-06-10", eventOn: null, claims: [], ...more }, rules);
  const mine = (key: Claim["key"], eventOn: string): Claim => ({ applicantId: "me", key, eventOn, friendId: null, stage: null });

  it("年資照日算", () => {
    expect(serviceMonths("2026-01-15", "2026-04-14")).toBe(2);
    expect(serviceMonths("2026-01-15", "2026-04-15")).toBe(3);
    expect(serviceMonths(null, "2026-04-15")).toBe(0);
  });

  it("離職、沒有到職日、年資不夠 → 員工只看到同一句話", () => {
    for (const r of [
      ask("health", { ...office, active: false }),
      ask("health", { ...office, hiredOn: null }),
      ask("marry", { ...office, hiredOn: "2027-01-01" }),
      ask("health", { ...field, yearDays: 10 }),
      ask("sport", field),
      ask("school", office, { date: "2027-08-01" }),
    ]) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(reasonForEmployee(r)).toBe(NOT_ELIGIBLE);
    }
  });

  it("現場人員:全年天數或每月平均,有一個夠就可以;辦公室不看出勤", () => {
    expect(ask("birth", field)).toMatchObject({ ok: true, amount: 1200 });
    // 滿 1 年 2 個月,近 12 個月 200 天不到、平均也不到
    expect(ask("birth", { ...field, hiredOn: "2026-04-01", yearDays: 199 }).ok).toBe(false);
    expect(ask("birth", office).ok).toBe(true);
  });

  it("一年一次、一個月一次、同一件事一次", () => {
    const dup = ask("health", office, { eventOn: "2027-05-01", claims: [mine("health", "2027-01-05")] });
    expect(dup).toMatchObject({ ok: false, tell: true });
    expect(ask("health", office, { eventOn: "2027-05-01", claims: [mine("health", "2026-12-31")] }).ok).toBe(true);
    expect(ask("sport", office, { eventOn: "2027-05-01", claims: [mine("sport", "2027-05-31")] }).ok).toBe(false);
    expect(ask("sport", office, { eventOn: "2027-05-01", claims: [mine("sport", "2027-04-30")] }).ok).toBe(true);
    expect(ask("marry", office, { eventOn: "2027-05-01", claims: [mine("marry", "2027-05-01")] }).ok).toBe(false);
  });

  it("日期:還沒到、到職之前都不行,可以直接告訴員工", () => {
    expect(ask("marry", office, { eventOn: "2027-06-11" })).toMatchObject({ ok: false, tell: true });
    expect(ask("marry", office, { eventOn: "2024-03-14" })).toMatchObject({ ok: false, tell: true });
  });

  it("旅遊:公司有辦的年度不發;專案負責人、主管年資夠才領高的", () => {
    expect(ask("trip", office)).toMatchObject({ ok: true, amount: 1300 });
    expect(ask("trip", { ...office, rank: "lead" })).toMatchObject({ amount: 1300 });
    expect(ask("trip", { ...office, rank: "lead", hiredOn: "2022-01-01" })).toMatchObject({ amount: 2600 });
    expect(ask("trip", { ...office, hiredOn: "2022-01-01" }, { date: "2029-06-10" }).ok).toBe(false);
  });

  it("學費:只給主管、只有那個月", () => {
    const boss = { ...office, rank: "manager" as const };
    expect(ask("school", boss).ok).toBe(false);
    expect(ask("school", boss, { date: "2027-08-31" })).toMatchObject({ ok: true, amount: 1400 });
    expect(ask("school", { ...boss, hiredOn: "2020-01-01" }, { date: "2027-08-31" })).toMatchObject({ amount: 2800 });
  });

  it("照收據:健檢、運動、辦公室的旅遊;0 = 沒有上限", () => {
    expect([byReceipt("health", false), byReceipt("sport", true), byReceipt("trip", true), byReceipt("trip", false)]).toEqual([true, true, true, false]);
    expect(paidAmount(1000, 800)).toBe(800);
    expect(paidAmount(1000, 1800)).toBe(1000);
    expect(paidAmount(0, 1800)).toBe(1800);
    expect(paidAmount(1100, null)).toBe(1100);
  });

  it("介紹獎金:滿 3、6、12 個月依序各一次,一個人只能由一位介紹人領", () => {
    const friend = { id: "f", hiredOn: "2026-12-01", active: true };
    const got = (applicantId: string, stage: number): Claim => ({ applicantId, key: "refer", eventOn: "2027-03-01", friendId: "f", stage });
    expect(ask("refer", field, { friend })).toMatchObject({ ok: true, amount: 100, stage: 3 });
    expect(ask("refer", field, { friend, claims: [got("me", 3)] })).toMatchObject({ ok: true, amount: 200, stage: 6 });
    expect(ask("refer", field, { friend, claims: [got("me", 3), got("me", 6)] })).toMatchObject({ ok: false, tell: false });
    expect(ask("refer", field, { friend, claims: [got("other", 3)] })).toMatchObject({ ok: false, tell: true });
    expect(ask("refer", field, { friend: { ...friend, id: "me" } }).ok).toBe(false);
    expect(ask("refer", field, { friend: { ...friend, hiredOn: "2024-01-01" } }).ok).toBe(false);
    expect(ask("refer", field, { friend: { ...friend, active: false } }).ok).toBe(false);
  });
});

describe("加減項", () => {
  it("預支、借支不能手動加成項目", () => {
    for (const name of ["借支", "預支扣回", "預借薪水"]) expect(payItemNameProblem(name)).toMatch(/預支與津貼/);
    expect(payItemNameProblem("交通費")).toBeNull();
  });
});
