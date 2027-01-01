import type { Slip } from "./month-close";
import { shiftMonth } from "./pay-items";
import type { EmploymentType } from "./pay-profiles";

/**
 * 年度薪資總表 — 把 12 個月的薪資單加起來(不重算)。純函式。
 *   paid 依發薪日:薪水次月發,所以那一年領到的是前一年 12 月到當年 11 月的薪水(申報用)。
 *   work 依工作月份:1 月到 12 月。
 * 一家公司、一個人一列;年中換投保公司的人兩家各一列。
 */
export type YearBy = "paid" | "work";

export function yearMonths(year: number, by: YearBy): string[] {
  return Array.from({ length: 12 }, (_, i) => {
    const m = `${year}-${String(i + 1).padStart(2, "0")}`;
    return by === "paid" ? shiftMonth(m, -1) : m;
  });
}

/** closed 已鎖定、trial 試算、empty 沒有資料、later 還沒到、skipped 沒鎖定而且太久以前,不試算 */
export type MonthState = "closed" | "trial" | "empty" | "later" | "skipped";
export type YearMonth = { month: string; state: MonthState; slips: readonly Slip[] };

export type YearTotals = {
  gross: number;
  ot: number;
  labor: number;
  health: number;
  /** 直接填金額的勞健保(分不出勞保、健保) */
  insOther: number;
  /** 勞退自提 */
  pension: number;
  deduct: number;
  net: number;
};
export type YearRow = {
  id: string;
  company: string | null;
  name: string;
  type: EmploymentType;
  /** 12 格應發;沒有薪資單 = null */
  gross: (number | null)[];
  t: YearTotals;
};

const ZERO: YearTotals = { gross: 0, ot: 0, labor: 0, health: 0, insOther: 0, pension: 0, deduct: 0, net: 0 };
const isPension = (name: string) => /自提/.test(name);

export const insuranceOf = (t: YearTotals) => t.labor + t.health + t.insOther;

export function addTotals(list: readonly YearTotals[]): YearTotals {
  const out = { ...ZERO };
  for (const t of list) for (const k of Object.keys(out) as (keyof YearTotals)[]) out[k] += t[k];
  return out;
}

export function buildYear(months: readonly YearMonth[]): { company: string | null; rows: YearRow[] }[] {
  const rows = new Map<string, YearRow>();
  months.forEach((m, i) => {
    for (const s of m.slips) {
      const company = s.company?.trim() || null;
      const key = `${company ?? ""}|${s.user_id}`;
      let row = rows.get(key);
      if (!row) {
        row = { id: s.user_id, company, name: s.name, type: s.employment_type, gross: months.map(() => null), t: { ...ZERO } };
        rows.set(key, row);
      }
      // 名字、薪制以最近的一張為準
      row.name = s.name;
      row.type = s.employment_type;
      row.gross[i] = s.gross;
      const pension = s.lines.reduce((t, l) => t + (l.kind === "deduct" && isPension(l.name) ? l.amount : 0), 0);
      const split = s.insurance.source === "grade";
      row.t = addTotals([
        row.t,
        {
          gross: s.gross,
          ot: s.ot_pay,
          labor: split ? s.insurance.labor : 0,
          health: split ? s.insurance.health : 0,
          insOther: split ? 0 : s.insurance.total,
          pension,
          deduct: s.deduct_total - pension,
          net: s.net_pay,
        },
      ]);
    }
  });
  const groups = new Map<string | null, YearRow[]>();
  for (const r of rows.values()) (groups.get(r.company) ?? groups.set(r.company, []).get(r.company)!).push(r);
  return [...groups]
    .sort(([a], [b]) => Number(a === null) - Number(b === null))
    .map(([company, list]) => ({
      company,
      rows: list.sort((a, b) =>
        a.type === b.type ? a.name.localeCompare(b.name, "zh-Hant") : a.type === "daily" ? -1 : 1,
      ),
    }));
}

/** 「=」「+」開頭的字,試算表會當成公式跑 → 前面加一個單引號 */
function cell(v: string | number | null): string {
  if (v === null) return "";
  if (typeof v === "number") return String(v);
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** 下載用的表格:比畫面多到職日、離職日,勞保與健保分開 */
export function yearCsv(
  months: readonly YearMonth[],
  groups: readonly { company: string | null; rows: readonly YearRow[] }[],
  dates: ReadonlyMap<string, { hired: string | null; left: string | null }>,
): string {
  const label = (m: YearMonth) => `${Number(m.month.slice(0, 4))} 年 ${Number(m.month.slice(5))} 月${m.state === "trial" ? "（試算）" : ""}`;
  const lines: (string | number | null)[][] = [
    [
      "公司", "姓名", "薪制", "到職日", "離職日",
      ...months.map(label),
      "全年應發", "其中加班費", "勞保自付", "健保自付", "勞健保（直接填的金額）", "勞退自提", "其他扣項", "全年實領",
    ],
  ];
  const sums = (t: YearTotals) => [t.gross, t.ot, t.labor, t.health, t.insOther, t.pension, t.deduct, t.net];
  const monthSum = (rows: readonly YearRow[]) => months.map((_, i) => rows.reduce((t, r) => t + (r.gross[i] ?? 0), 0));
  for (const g of groups) {
    for (const r of g.rows) {
      const d = dates.get(r.id);
      lines.push([g.company ?? "沒填公司", r.name, r.type === "daily" ? "日薪" : "月薪", d?.hired ?? "", d?.left ?? "", ...r.gross, ...sums(r.t)]);
    }
    lines.push([`${g.company ?? "沒填公司"} 合計`, `${g.rows.length} 人`, "", "", "", ...monthSum(g.rows), ...sums(addTotals(g.rows.map((r) => r.t)))]);
  }
  const all = groups.flatMap((g) => g.rows);
  if (groups.length > 1) lines.push(["總計", `${all.length} 人`, "", "", "", ...monthSum(all), ...sums(addTotals(all.map((r) => r.t)))]);
  return `\uFEFF${lines.map((l) => l.map(cell).join(",")).join("\r\n")}\r\n`;
}
