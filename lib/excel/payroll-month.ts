/**
 * 月結 Excel(D3)。兩張 sheet:
 *   薪資總表  一人一列:出勤、本薪、加班費、每個加減項各一欄、勞健保、實領 — 對照老闆娘原本的表
 *   明細      一筆一列:每個人的每一行(本薪算式、加班、各加減項、勞保、健保),給對帳用
 */
import * as XLSX from "xlsx";
import { ROSTER_GROUP_LABEL } from "@/lib/payroll/attendance-days";
import { describeBase, runTotals, type PayFormula, type Slip } from "@/lib/payroll/month-close";
import { EMPLOYMENT_TYPE_LABEL } from "@/lib/payroll/pay-profiles";

type Cell = string | number;

/** 依第一次出現的順序收集項目名稱(slip.lines 已照目錄順序排) */
function itemNames(slips: readonly Slip[], kind: "add" | "deduct"): string[] {
  const seen: string[] = [];
  for (const s of slips) {
    for (const l of s.lines) {
      if (l.kind === kind && !seen.includes(l.name)) seen.push(l.name);
    }
  }
  return seen;
}

function sumOf(s: Slip, kind: "add" | "deduct", name: string): number {
  return s.lines.filter((l) => l.kind === kind && l.name === name).reduce((n, l) => n + l.amount, 0);
}

export function buildPayrollMonthXlsx(input: {
  month: string;
  /** 「已鎖定(2026-11-03)」/「試算(尚未鎖定)」 */
  statusLabel: string;
  slips: readonly Slip[];
  formula: PayFormula | null;
}): Buffer {
  const { month, statusLabel, slips, formula } = input;
  const [y, m] = month.split("-").map(Number);
  const wb = XLSX.utils.book_new();
  const adds = itemNames(slips, "add");
  const deducts = itemNames(slips, "deduct");
  const totals = runTotals(slips);

  const header: Cell[] = [
    "姓名",
    "類別",
    "薪制",
    "日薪／月薪",
    "出勤天數",
    "加班小時",
    "本薪",
    "加班費",
    ...adds,
    "應發合計",
    ...deducts.map((d) => `扣：${d}`),
    "勞保",
    "健保",
    "勞健保合計",
    "實領",
  ];
  const rows: Cell[][] = [[`${y} 年 ${m} 月薪資總表`], [statusLabel], [], header];
  for (const s of slips) {
    rows.push([
      s.name,
      ROSTER_GROUP_LABEL[s.group],
      EMPLOYMENT_TYPE_LABEL[s.employment_type],
      s.rate,
      s.days,
      s.ot_hours,
      s.base_pay,
      s.ot_pay,
      ...adds.map((a) => sumOf(s, "add", a) || ""),
      s.gross,
      ...deducts.map((d) => sumOf(s, "deduct", d) || ""),
      // 直接填金額的人沒有勞保 / 健保拆項,整筆放合計
      s.insurance.source === "grade" ? s.insurance.labor : "",
      s.insurance.source === "grade" ? s.insurance.health : "",
      s.insurance.total,
      s.net_pay,
    ]);
  }
  rows.push([
    "合計",
    `${totals.people} 人`,
    "",
    "",
    "",
    "",
    totals.base,
    totals.ot,
    ...adds.map((a) => slips.reduce((n, s) => n + sumOf(s, "add", a), 0)),
    totals.base + totals.ot + totals.add,
    ...deducts.map((d) => slips.reduce((n, s) => n + sumOf(s, "deduct", d), 0)),
    "",
    "",
    totals.insurance,
    totals.net,
  ]);
  if (formula) {
    rows.push(
      [],
      [
        `加班費 = 無條件進位（日薪 ÷ ${formula.dailyHours} ÷ ${formula.otDivisor} × ${formula.otMultiplier} × 加班小時）；月薪人員的日薪以月薪 ÷ ${formula.monthlyDivisorDays} 計。`,
      ],
    );
  }
  const ws1 = XLSX.utils.aoa_to_sheet(rows);
  ws1["!cols"] = header.map((_, i) => ({ wch: i === 0 ? 12 : i < 4 ? 10 : 11 }));
  XLSX.utils.book_append_sheet(wb, ws1, "薪資總表");

  const detail: Cell[][] = [["姓名", "項目", "說明", "加", "扣"]];
  for (const s of slips) {
    detail.push([s.name, "本薪", describeBase(s), s.base_pay, ""]);
    if (s.ot_pay > 0 || s.ot_hours > 0) detail.push([s.name, "加班費", `${s.ot_hours} 小時`, s.ot_pay, ""]);
    for (const l of s.lines) {
      const what = [l.scope === "recurring" ? "每月固定" : "當月", l.note].filter(Boolean).join("・");
      detail.push([s.name, l.name, what, l.kind === "add" ? l.amount : "", l.kind === "deduct" ? l.amount : ""]);
    }
    if (s.insurance.source === "grade") {
      const who = s.insurance.dependents > 0 ? `本人＋眷屬 ${s.insurance.dependents} 人` : "本人";
      detail.push([s.name, "勞保", `投保 ${s.insurance.insuredSalary}`, "", s.insurance.labor]);
      detail.push([s.name, "健保", who, "", s.insurance.health]);
    } else if (s.insurance.source === "fixed") {
      detail.push([s.name, "勞健保", "直接指定金額", "", s.insurance.total]);
    } else {
      detail.push([s.name, "勞健保", s.insurance.source === "none" ? "不在公司投保" : "還沒設定", "", 0]);
    }
    detail.push([s.name, "實領", "", s.net_pay, ""], []);
  }
  const ws2 = XLSX.utils.aoa_to_sheet(detail);
  ws2["!cols"] = [12, 14, 28, 11, 11].map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws2, "明細");

  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
