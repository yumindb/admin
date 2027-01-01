import type { PayProfile } from "@/lib/payroll/pay-profiles";
import type { LeavePayRatios } from "@/lib/payroll/settings";
import { serviceMonths } from "@/lib/requests/allowance";
import type { LeaveStatus, LeaveType } from "@/lib/types";
import {
  cutPlan,
  leaveTitle,
  payRatio,
  spreadLeave,
  type CutRow,
  type DayContext,
  type LeavePart,
  type PayType,
  type Relative,
  type StopReason,
} from "./rules";

/** 假單跟月結的關係(純函式):該扣多少,以及結算前還沒處理完的假單 */

export type CloseLeave = {
  id: string;
  applicant_id: string;
  applicant: string;
  leave_type: LeaveType;
  pay_type: PayType | null;
  other_name: string | null;
  relative: Relative | null;
  stop_reason: StopReason | null;
  from: string;
  to: string;
  part: LeavePart;
  days: number;
  status: LeaveStatus;
};

type PayFacts = {
  hiredOn: string | null;
  payProfiles: readonly PayProfile[];
  holidays: ReadonlyMap<string, boolean>;
  ratios: LeavePayRatios;
  divisor: number;
};

/** 這張假單照法令最多可以扣多少,一個月一列;日薪人員沒來本來就沒有薪水 */
export function leaveCuts(l: Pick<CloseLeave, "leave_type" | "pay_type" | "from" | "to" | "days">, p: PayFacts): CutRow[] {
  if (l.pay_type === "daily") return [];
  const ctx: DayContext = { payType: "monthly", holidays: p.holidays, dayOffs: new Set() };
  return cutPlan({
    type: l.leave_type,
    dates: spreadLeave({ type: l.leave_type, from: l.from, to: l.to, days: l.days }, ctx),
    payProfiles: p.payProfiles,
    divisor: p.divisor,
    ratio: payRatio(l.leave_type, p.ratios, p.hiredOn ? serviceMonths(p.hiredOn, l.from) : null),
  });
}

export type LeaveCloseChecks = {
  pending: string[];
  half: { name: string; dates: string[] }[];
  uncut: { name: string; title: string; amount: number }[];
};

export function leaveCloseChecks(input: {
  month: string;
  /** 碰到這個月的假單 */
  leaves: readonly CloseLeave[];
  /** 這個月已經記過扣項的假單 */
  cut: ReadonlySet<string>;
  /** 這個月要結算的人 */
  people: ReadonlyMap<string, { hiredOn: string | null; payProfiles: readonly PayProfile[] }>;
  /** 「人|日期」→ 出勤天數 */
  recorded: ReadonlyMap<string, number>;
  holidays: ReadonlyMap<string, boolean>;
  ratios: LeavePayRatios;
  divisor: number;
}): LeaveCloseChecks {
  const pending = new Set<string>();
  const half = new Map<string, string[]>();
  const uncut: LeaveCloseChecks["uncut"] = [];
  for (const l of input.leaves) {
    const person = input.people.get(l.applicant_id);
    if (!person) continue;
    if (l.status === "pending") pending.add(l.applicant);
    if (l.status !== "approved") continue;
    if (l.from === l.to && l.days >= 0.5 && l.days < 1 && input.recorded.get(`${l.applicant_id}|${l.from}`) !== 0.5) {
      half.set(l.applicant, [...(half.get(l.applicant) ?? []), l.from]);
    }
    if (input.cut.has(l.id)) continue;
    const row = leaveCuts(l, { ...input, ...person }).find((r) => r.month === input.month);
    if (row) uncut.push({ name: l.applicant, title: leaveTitle(l), amount: row.amount });
  }
  return { pending: [...pending], half: [...half].map(([name, dates]) => ({ name, dates })), uncut };
}
