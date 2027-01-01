import { monthlyRateOn, weekdayOtWeight } from "@/lib/payroll/new-pay";
import type { PayProfile } from "@/lib/payroll/pay-profiles";

/**
 * 補休(純函式)。月薪人員的加班換補休,1 小時換 1 小時。
 *
 * 不另外存餘額:賺的從出勤登記來、休的從「補休」假單來(簽核中的先保留)、結清的從 comp_payouts 來,
 * 每次重算。所以會計改了那天的加班、假單被退回、結清那一筆被刪掉,時數自己會對。
 *
 * 先賺的先用;只能用同一年、休假那天以前賺的;每年 12/31 到期,沒休完的改發加班費。
 */

export type CompEntry = { date: string; hours: number };
export type CompRow = CompEntry & {
  used: number;
  paid: number;
  /** 還沒休、也還沒結清。出勤改少了可能是負的 */
  left: number;
  due: string;
};

export type CompLedger = {
  rows: CompRow[];
  /** 今天還能休的(沒過期的) */
  left: number;
  /** 過了期限還沒休、也還沒結清 */
  overdue: number;
  /** 最早到期的那一批 */
  next: { due: string; hours: number } | null;
  /** 休掉或結清的比賺的多(事後把加班改少了),要會計看一下 */
  short: number;
};

export const COMP_LEAVE_UNIT = 4;

export function compDue(date: string): string {
  return `${date.slice(0, 4)}-12-31`;
}

const sum = (list: readonly number[]) => Math.round(list.reduce((t, n) => t + n, 0) * 10) / 10;

export function compLedger(input: {
  entries: readonly CompEntry[];
  /** 簽核中與已核准的補休;date = 第一天 */
  leaves: readonly CompEntry[];
  payouts: readonly { lines: readonly CompEntry[] }[];
  today: string;
}): CompLedger {
  const rows: CompRow[] = [...input.entries]
    .filter((e) => e.hours > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => ({ ...e, used: 0, paid: 0, left: e.hours, due: compDue(e.date) }));
  let short = 0;
  for (const line of input.payouts.flatMap((p) => p.lines)) {
    const row = rows.find((r) => r.date === line.date);
    if (!row) short += line.hours;
    else {
      row.paid += line.hours;
      row.left -= line.hours;
    }
  }
  for (const leave of [...input.leaves].sort((a, b) => a.date.localeCompare(b.date))) {
    let need = leave.hours;
    for (const row of rows) {
      if (need <= 0) break;
      if (row.left <= 0 || row.date > leave.date || row.date.slice(0, 4) !== leave.date.slice(0, 4)) continue;
      const use = Math.min(row.left, need);
      row.used += use;
      row.left -= use;
      need -= use;
    }
    short += Math.max(0, need);
  }
  short += sum(rows.filter((r) => r.left < 0).map((r) => -r.left));
  const open = rows.filter((r) => r.left > 0);
  const usable = open.filter((r) => r.due >= input.today);
  const due = usable[0]?.due;
  return {
    rows,
    left: sum(usable.map((r) => r.left)),
    overdue: sum(open.filter((r) => r.due < input.today).map((r) => r.left)),
    next: due ? { due, hours: sum(usable.filter((r) => r.due === due).map((r) => r.left)) } : null,
    short: sum([short]),
  };
}

/** 這一天請補休,最多可以用幾小時 */
export function compUsableOn(ledger: CompLedger, date: string): number {
  return sum(
    ledger.rows
      .filter((r) => r.left > 0 && r.date <= date && r.date.slice(0, 4) === date.slice(0, 4))
      .map((r) => r.left),
  );
}

/** 過了期限還沒休完的那幾批(自動改發加班費的就是這些) */
export function overdueRows(ledger: CompLedger, today: string): CompRow[] {
  return ledger.rows.filter((r) => r.left > 0 && r.due < today);
}

/**
 * 沒休完的補休改發多少錢:照加班那天生效的月薪、平日加班的倍數,那天剩幾小時就算幾小時的比例。
 * 合計無條件進位到元。
 */
export function compPayout(
  rows: readonly CompRow[],
  payProfiles: readonly PayProfile[],
  current: number,
  divisor: number,
  dailyHours: number,
): { amount: number; hours: number; lines: CompEntry[] } {
  const open = rows.filter((r) => r.left > 0);
  const total = open.reduce(
    (t, r) =>
      t + (monthlyRateOn(payProfiles, r.date, current) / divisor / dailyHours) * weekdayOtWeight(r.hours) * (r.left / r.hours),
    0,
  );
  return {
    amount: Math.max(0, Math.ceil(total - 1e-6)),
    hours: sum(open.map((r) => r.left)),
    lines: open.map((r) => ({ date: r.date, hours: Math.round(r.left * 10) / 10 })),
  };
}
