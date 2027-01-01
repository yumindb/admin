import { describe, expect, it } from "vitest";
import {
  agreementClauses,
  expiringCerts,
  expiryOf,
  handbookParts,
  serviceUntil,
  trainBack,
  trainYears,
  trainingReady,
} from "@/lib/certs/rules";
import { PAYROLL_SCHEMAS } from "@/lib/payroll/settings";

// 測試用的數字,不是公司實際的門檻
const RULES = PAYROLL_SCHEMAS.training.parse({ train_hi: 9000, years_hi: 4, train_mid: 5000, years_mid: 3, years_low: 1 });

describe("公司出錢進修:約定服務幾年", () => {
  it("照費用分三級,剛好到門檻算上面那一級;沒花錢不約定", () => {
    expect([0, 1, 4999, 5000, 8999, 9000].map((c) => trainYears(c, RULES))).toEqual([0, 1, 1, 3, 3, 4]);
  });

  it("門檻或年數沒填完就不能約定", () => {
    expect(trainingReady(RULES)).toBe(true);
    expect(trainingReady(PAYROLL_SCHEMAS.training.parse({}))).toBe(false);
    expect(trainingReady({ ...RULES, years_low: 0 })).toBe(false);
    expect(trainingReady({ ...RULES, train_mid: 9000 })).toBe(false);
  });
});

describe("離職要繳回多少", () => {
  const c = { cost: 60000, years: 5, gotOn: "2024-03-15" };
  it("照還沒做滿的月數比例,從取得證照那天算", () => {
    expect(trainBack(c, "2026-03-15")).toBe(36000); // 做了 24 個月,剩 36／60
    expect(trainBack(c, "2026-03-14")).toBe(37000); // 差一天不滿 24 個月
    expect(trainBack(c, "2024-03-20")).toBe(60000);
  });
  it("做滿就不用;還沒取得證照是全額;沒有約定的是 0", () => {
    expect(trainBack(c, "2029-03-15")).toBe(0);
    expect(trainBack(c, "2031-01-01")).toBe(0);
    expect(trainBack({ ...c, gotOn: null }, "2026-03-15")).toBe(60000);
    expect(trainBack({ ...c, years: 0 }, "2026-03-15")).toBe(0);
    expect(trainBack({ ...c, cost: 0 }, "2026-03-15")).toBe(0);
  });
  it("約定服務到哪一天;2/29 遇到平年用 2/28", () => {
    expect(serviceUntil("2024-03-15", 5)).toBe("2029-03-15");
    expect(serviceUntil("2024-02-29", 1)).toBe("2025-02-28");
  });
  it("約定書寫的是那一筆的金額與年數", () => {
    const text = agreementClauses(c).join("\n");
    expect(text).toContain("60,000 元");
    expect(text).toContain("服務滿 5 年");
  });
});

describe("證照到期", () => {
  const filed = (exp_on: string | null) => ({ status: "filed" as const, exp_on });
  it("過了才算過期,當天還有效;設定的天數內算快到期", () => {
    expect(expiryOf(filed("2026-12-31"), "2027-01-01", 60)).toBe("expired");
    expect(expiryOf(filed("2027-01-01"), "2027-01-01", 60)).toBe("soon");
    expect(expiryOf(filed("2027-03-02"), "2027-01-01", 60)).toBe("soon");
    expect(expiryOf(filed("2027-03-03"), "2027-01-01", 60)).toBeNull();
    expect(expiryOf(filed(null), "2027-01-01", 60)).toBeNull();
    expect(expiryOf({ status: "review", exp_on: "2020-01-01" }, "2027-01-01", 60)).toBeNull();
  });
});

describe("首頁的到期提醒", () => {
  const c = (name: string, exp_on: string | null, status = "filed") => ({ name, exp_on, status });
  const names = (list: ReturnType<typeof c>[]) => expiringCerts(list, "2027-01-01", 60).map((x) => x.name);
  it("快到期與過期 30 天內的,早到期的在前", () => {
    expect(names([c("甲", "2027-02-09"), c("乙", "2026-12-20"), c("丙", "2026-11-01"), c("丁", "2027-06-01"), c("戊", null)])).toEqual(["乙", "甲"]);
  });
  it("同名的換過新的就不提醒;新的還在等會計確認也一樣", () => {
    expect(names([c("甲", "2027-01-10"), c("甲", "2030-01-10")])).toEqual([]);
    expect(names([c("甲", "2027-01-10"), c("甲", "2030-01-10", "review")])).toEqual([]);
    expect(names([c("甲", "2027-01-10"), c("甲", null, "review")])).toEqual([]);
    expect(names([c("甲", "2027-01-10"), c("甲", "2024-01-10")])).toEqual(["甲"]);
  });
});

describe("員工守則", () => {
  it("一行一條,# 是標題,空行不算", () => {
    expect(handbookParts("第一條\r\n\n# 標題\n  甲 \n乙\n#標題二\n丙")).toEqual([
      { title: null, items: ["第一條"] },
      { title: "標題", items: ["甲", "乙"] },
      { title: "標題二", items: ["丙"] },
    ]);
    expect(handbookParts("  \n")).toEqual([]);
  });
});
