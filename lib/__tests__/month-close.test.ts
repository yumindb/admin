import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { buildPayrollMonthXlsx } from "../excel/payroll-month";
import { defaultPayrollSettings } from "../payroll/settings";
import type { EmployeeInsurance } from "../payroll/insurance";
import type { PayLine } from "../payroll/pay-items";
import type { PayProfile } from "../payroll/pay-profiles";
import {
  checkBeforeClose,
  computeSlip,
  describeBase,
  groupByCompany,
  overtimePay,
  parseSlip,
  runTotals,
  type PayFormula,
  type SlipInput,
} from "../payroll/month-close";

const settings = defaultPayrollSettings();
const formula: PayFormula = {
  dailyHours: settings.work_rules.daily_hours,
  monthlyDivisorDays: settings.work_rules.monthly_divisor_days,
  otDivisor: settings.day_pay.ot_divisor,
  otMultiplier: settings.day_pay.ot_multiplier,
};
const END = "2026-10-31";

function profile(user: string, type: "monthly" | "daily", amount: number, from = "2026-01-01"): PayProfile {
  return {
    id: `${user}-${from}`,
    user_id: user,
    employment_type: type,
    amount,
    effective_from: from,
    note: null,
    created_by: null,
    created_at: `${from}T00:00:00Z`,
  };
}

function ins(user: string, salary: number, dependents = 0): EmployeeInsurance {
  return { user_id: user, mode: "grade", insured_salary: salary, dependents, fixed_amount: 0, note: null };
}

/** n 天全天(可帶半天),加班記在第一天 */
function days(full: number, half = 0, ot = 0): SlipInput["attendance"] {
  const rows: { work_date: string; days: number; ot_hours: number }[] = [];
  for (let i = 0; i < full + half; i++) {
    rows.push({
      work_date: `2026-10-${String(i + 1).padStart(2, "0")}`,
      days: i < full ? 1 : 0.5,
      ot_hours: i === 0 ? ot : 0,
    });
  }
  return rows;
}

function line(name: string, kind: "add" | "deduct", amount: number, scope: "recurring" | "month" = "recurring"): PayLine {
  return { key: `${scope}:${name}`, scope, id: name, item_id: name, name, kind, amount, note: null };
}

function slip(input: SlipInput) {
  const s = computeSlip(input, END, formula, settings.insurance);
  if (!s) throw new Error("沒有薪制");
  return s;
}

describe("加班費(照裕民現行公式)", () => {
  it("ROUNDUP(2450 / 8 / 1.33 * 1.67 * 25) = 9,614", () => {
    expect(overtimePay(2450, 25, formula)).toBe(9614);
  });
  it("無條件進位;沒有加班就是 0", () => {
    // 2450 / 8 / 1.33 * 1.67 = 384.54 → 385
    expect(overtimePay(2450, 1, formula)).toBe(385);
    expect(overtimePay(2450, 0, formula)).toBe(0);
    expect(overtimePay(0, 5, formula)).toBe(0);
  });
  it("剛好整數不會因為浮點誤差多進 1 元", () => {
    const f: PayFormula = { ...formula, otDivisor: 1, otMultiplier: 1 };
    expect(overtimePay(2400, 3, f)).toBe(900);
  });
});

describe("月結:重現老闆娘 2026-10 的六個數字", () => {
  it("A 工地:17 天 × 2,450 − 勞健保 1,654 = 39,996", () => {
    const s = slip({
      user: { id: "a", name: "A", group: "site" },
      payProfiles: [profile("a", "daily", 2450)],
      attendance: days(17),
      lines: [],
      insurance: ins("a", 29500, 1),
    });
    expect(s).toMatchObject({ days: 17, base_pay: 41650, ot_pay: 0, net_pay: 39996 });
    expect(describeBase(s)).toBe("17 天 × 2,450");
  });

  it("B 工地:29 天 × 2,450 + 加班 25 小時 9,614 − 1,196 = 79,468", () => {
    const s = slip({
      user: { id: "b", name: "B", group: "site" },
      payProfiles: [profile("b", "daily", 2450)],
      attendance: days(29, 0, 25),
      lines: [],
      insurance: ins("b", 29500),
    });
    expect(s).toMatchObject({ base_pay: 71050, ot_pay: 9614, ot_hours: 25, net_pay: 79468 });
  });

  it("C 工地:14 天 × 2,200 − 1,196 = 29,604", () => {
    const s = slip({
      user: { id: "c", name: "C", group: "site" },
      payProfiles: [profile("c", "daily", 2200)],
      attendance: days(14),
      lines: [],
      insurance: ins("c", 29500),
    });
    expect(s.net_pay).toBe(29604);
  });

  it("D、E、F 辦公室:月薪不看出勤天數,底薪 + 加減項 − 勞健保", () => {
    const d = slip({
      user: { id: "d", name: "D", group: "office" },
      payProfiles: [profile("d", "monthly", 31000)],
      attendance: [...days(17, 1)],
      lines: [line("績效獎金", "add", 6000), line("伙食津貼", "add", 3000), line("技能加給", "add", 2000), line("運動津貼", "add", 951, "month")],
      insurance: ins("d", 29500),
    });
    expect(d).toMatchObject({ days: 17.5, base_pay: 31000, add_total: 11951, net_pay: 41755 });
    expect(describeBase(d)).toBe("月薪");

    const e = slip({
      user: { id: "e", name: "E", group: "office" },
      payProfiles: [profile("e", "monthly", 30500)],
      attendance: days(19),
      lines: [line("績效獎金", "add", 2500), line("伙食津貼", "add", 3000)],
      insurance: ins("e", 33300),
    });
    expect(e.net_pay).toBe(34651);

    const f = slip({
      user: { id: "f", name: "F", group: "office" },
      payProfiles: [profile("f", "monthly", 31000)],
      attendance: days(19),
      lines: [line("績效獎金", "add", 6000), line("伙食津貼", "add", 3000), line("運動津貼", "add", 1267, "month")],
      insurance: ins("f", 29500, 1),
    });
    expect(f.net_pay).toBe(39613);

    expect(runTotals([d, e, f])).toMatchObject({ people: 3, net: 41755 + 34651 + 39613 });
  });
});

describe("月結:邊界", () => {
  it("月中調薪:日薪逐日查,調薪前後分開算", () => {
    const s = slip({
      user: { id: "x", name: "X", group: "site" },
      payProfiles: [profile("x", "daily", 2200), profile("x", "daily", 2450, "2026-10-11")],
      attendance: days(20, 0, 2), // 10/1–10/20,加班在 10/1(舊日薪)
      lines: [],
      insurance: null,
    });
    expect(s.rate_rows).toEqual([
      { rate: 2200, days: 10, otHours: 2, base: 22000, otPay: overtimePay(2200, 2, formula) },
      { rate: 2450, days: 10, otHours: 0, base: 24500, otPay: 0 },
    ]);
    expect(s.base_pay).toBe(46500);
    expect(s.rate).toBe(2450);
    expect(s.flags).toContain("insurance_unset");
  });

  it("半天算 0.5;記沒來的那天不算錢但算已點名", () => {
    const s = slip({
      user: { id: "x", name: "X", group: "site" },
      payProfiles: [profile("x", "daily", 2333)],
      attendance: [
        { work_date: "2026-10-01", days: 1, ot_hours: 0 },
        { work_date: "2026-10-02", days: 0.5, ot_hours: 0 },
        { work_date: "2026-10-03", days: 0, ot_hours: 0 },
      ],
      lines: [],
      insurance: { user_id: "x", mode: "none", insured_salary: 0, dependents: 0, fixed_amount: 0, note: null },
    });
    // 2333 × 1.5 = 3499.5 → 3,500
    expect(s).toMatchObject({ days: 1.5, recorded_days: 3, base_pay: 3500, net_pay: 3500, flags: [] });
  });

  it("月薪人員有加班:月薪 ÷ 30 當日薪套同一條公式,並標記", () => {
    const s = slip({
      user: { id: "x", name: "X", group: "office" },
      payProfiles: [profile("x", "monthly", 30000)],
      attendance: days(1, 0, 4),
      lines: [],
      insurance: ins("x", 29500),
    });
    expect(s.ot_pay).toBe(overtimePay(1000, 4, formula));
    expect(s.flags).toContain("monthly_ot");
  });

  it("扣到變負的要標出來;日薪整月沒出勤也標", () => {
    const s = slip({
      user: { id: "x", name: "X", group: "site" },
      payProfiles: [profile("x", "daily", 2450)],
      attendance: [],
      lines: [line("借支", "deduct", 5000, "month")],
      insurance: ins("x", 29500),
    });
    expect(s.net_pay).toBe(-6196);
    expect(s.flags).toEqual(expect.arrayContaining(["no_attendance", "negative"]));
  });

  it("月底還沒有生效的薪制 → 不列入", () => {
    expect(
      computeSlip(
        { user: { id: "x", name: "X", group: "site" }, payProfiles: [profile("x", "daily", 2450, "2026-11-01")], attendance: days(3), lines: [], insurance: null },
        END,
        formula,
        settings.insurance,
      ),
    ).toBeNull();
  });
});

describe("結算前檢查", () => {
  const ok = slip({
    user: { id: "a", name: "A", group: "site" },
    payProfiles: [profile("a", "daily", 2450)],
    attendance: days(17),
    lines: [],
    insurance: ins("a", 29500, 1),
  });

  it("月份過完、資料齊 → 可以鎖", () => {
    expect(checkBeforeClose({ today: "2026-10-31", monthEnd: END, slips: [ok], unpaid: [] })).toEqual({ blockers: [], warnings: [] });
  });

  it("月份還沒過完不能鎖", () => {
    expect(checkBeforeClose({ today: "2026-10-30", monthEnd: END, slips: [ok], unpaid: [] }).blockers).toHaveLength(1);
  });

  it("帳號停用但這個月有資料 → 只提醒,不擋", () => {
    const r = checkBeforeClose({ today: "2026-11-03", monthEnd: END, slips: [ok], unpaid: [], inactiveNames: ["離職的人"] });
    expect(r.blockers).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("離職的人");
  });

  it("有出勤卻沒設薪制 → 擋;完全沒資料的只提醒", () => {
    const r = checkBeforeClose({
      today: "2026-11-03",
      monthEnd: END,
      slips: [ok],
      unpaid: [
        { id: "n", name: "新人", hasData: true },
        { id: "t", name: "測試帳號", hasData: false },
      ],
    });
    expect(r.blockers.join()).toContain("新人");
    expect(r.blockers.join()).not.toContain("測試帳號");
    expect(r.warnings.join()).toContain("測試帳號");
  });

  it("沒有人可以結 → 擋", () => {
    expect(checkBeforeClose({ today: "2026-11-03", monthEnd: END, slips: [], unpaid: [] }).blockers).toHaveLength(1);
  });
});

describe("薪資單上的公司", () => {
  it("結算當時的公司存進薪資單;沒填就是 null", () => {
    const base = { payProfiles: [profile("a", "daily", 2450)], attendance: days(1), lines: [], insurance: null };
    expect(slip({ ...base, user: { id: "a", name: "甲", company: "甲公司", group: "site" } }).company).toBe("甲公司");
    expect(slip({ ...base, user: { id: "a", name: "甲", group: "site" } }).company).toBeNull();
  });
});

describe("兩家公司", () => {
  const of = (id: string, company: string | undefined, rate: number) =>
    slip({
      user: { id, name: id, company, group: "site" },
      payProfiles: [profile(id, "daily", rate)],
      attendance: days(10),
      lines: [],
      insurance: ins(id, 29500),
    });
  const list = [of("甲", "甲公司", 2000), of("乙", undefined, 2100), of("丙", "乙公司", 2200), of("丁", "甲公司", 2300)];

  it("照公司分組,沒填的放最後", () => {
    expect(groupByCompany(list).map((g) => [g.company, g.slips.map((s) => s.name)])).toEqual([
      ["甲公司", ["甲", "丁"]],
      ["乙公司", ["丙"]],
      [null, ["乙"]],
    ]);
  });

  it("Excel 照公司分段、各有小計,最後的合計是全部", () => {
    const read = (slips: typeof list) => {
      const wb = XLSX.read(buildPayrollMonthXlsx({ month: "2026-10", statusLabel: "試算", slips, formula }), { type: "buffer" });
      return XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets["薪資總表"], { header: 1 });
    };
    const rows = read(list);
    const net = (rows[3] as string[]).indexOf("實領");
    const by = (name: string) => rows.find((r) => r[0] === name)?.[net];
    expect(by("甲公司 小計")).toBe(list[0].net_pay + list[3].net_pay);
    expect(by("沒填公司 小計")).toBe(list[1].net_pay);
    expect(by("合計")).toBe(list.reduce((n, s) => n + s.net_pay, 0));
    // 只有一家就沒有小計
    expect(read([list[0], list[3]]).filter((r) => String(r[0]).includes("小計"))).toEqual([]);
  });

  it("請整天假又有打卡、曠職的人列進結算前的提醒", () => {
    const r = checkBeforeClose({
      today: "2026-11-03",
      monthEnd: END,
      slips: list,
      unpaid: [],
      leavePunches: [{ name: "甲", dates: ["2026-10-05", "2026-10-06"] }],
      awol: [{ name: "丁", dates: ["2026-10-07", "2026-10-08", "2026-10-09"] }],
    });
    expect(r.warnings).toContain("甲 10/5、10/6 請整天假，但是有打卡，請確認那天算請假還是上班");
    expect(r.warnings).toContain("丁 曠職 3 天（10/7、10/8、10/9）");
    expect(r.blockers).toEqual([]);
  });
});

describe("快照讀回", () => {
  it("存進 jsonb 再讀出來是同一張", () => {
    const s = slip({
      user: { id: "b", name: "B", group: "site" },
      payProfiles: [profile("b", "daily", 2450)],
      attendance: days(29, 0, 25),
      lines: [line("借支", "deduct", 1000, "month")],
      insurance: ins("b", 29500),
    });
    expect(parseSlip(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });
  it("形狀不對回 null", () => {
    expect(parseSlip(null)).toBeNull();
    expect(parseSlip({ user_id: "x" })).toBeNull();
  });
});

describe("月結 Excel", () => {
  it("總表一人一列,加減項各一欄,最後一列是合計", () => {
    const b = slip({
      user: { id: "b", name: "B", group: "site" },
      payProfiles: [profile("b", "daily", 2450)],
      attendance: days(29, 0, 25),
      lines: [line("借支", "deduct", 5000, "month")],
      insurance: ins("b", 29500),
    });
    const d = slip({
      user: { id: "d", name: "D", group: "office" },
      payProfiles: [profile("d", "monthly", 31000)],
      attendance: days(17, 1),
      lines: [line("績效獎金", "add", 6000), line("運動津貼", "add", 951, "month")],
      insurance: ins("d", 29500),
    });
    const buf = buildPayrollMonthXlsx({ month: "2026-10", statusLabel: "試算", slips: [b, d], formula });
    const wb = XLSX.read(buf, { type: "buffer" });
    expect(wb.SheetNames).toEqual(["薪資總表", "明細"]);
    const rows = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets["薪資總表"], { header: 1 });
    const header = rows[3] as string[];
    expect(header).toEqual(expect.arrayContaining(["績效獎金", "運動津貼", "扣：借支", "勞保", "健保", "實領"]));
    const col = (name: string) => header.indexOf(name);
    const rowB = rows[4];
    const rowD = rows[5];
    const total = rows[6];
    expect(rowB[col("加班費")]).toBe(9614);
    expect(rowB[col("扣：借支")]).toBe(5000);
    expect(rowB[col("實領")]).toBe(79468 - 5000);
    expect(rowD[col("績效獎金")]).toBe(6000);
    expect(rowD[col("實領")]).toBe(31000 + 6951 - 1196);
    expect(total[0]).toBe("合計");
    expect(total[col("實領")]).toBe(b.net_pay + d.net_pay);
    // 應發 − 扣項 − 勞健保 = 實領(合計列自己對得起來)
    expect(
      (total[col("應發合計")] as number) - (total[col("扣：借支")] as number) - (total[col("勞健保合計")] as number),
    ).toBe(total[col("實領")]);
  });
});
