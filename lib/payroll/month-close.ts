import type { LeaveCloseChecks } from "@/lib/leaves/close";
import type { RosterGroup } from "./attendance-days";
import { insuranceBreakdown, type EmployeeInsurance, type InsuranceMode } from "./insurance";
import {
  isComp,
  isNewPayMonth,
  minMonthlyOn,
  monthlyBase,
  monthlyOtPay,
  newDailyMonth,
  roundHalfUp,
  type AttendanceInput,
  type NewDailyExtra,
  type QuarterInput,
  type StopPeriod,
} from "./new-pay";
import { payLineTotals, type PayItemKind, type PayLine, type PayLineScope } from "./pay-items";
import { payProfileOn, type EmploymentType, type PayProfile } from "./pay-profiles";
import type { InsuranceRules, NewPayRules } from "./settings";

/**
 * 月結(D3,migration-2.46):把一個薪資月份的出勤、薪制、加減項、勞健保算成每人一張薪資單。
 *
 * 照裕民現行做法(老闆娘的薪資 Excel):
 *   日薪人員  實領 = 出勤天數 × 日薪 + 加班費 + 加項 − 扣項 − 勞健保
 *   月薪人員  實領 = 月薪            + 加班費 + 加項 − 扣項 − 勞健保
 *   加班費    = 無條件進位( 日薪 ÷ 8 ÷ 1.33 × 1.67 × 加班小時 )
 *
 * 2027-01 起(formula.newPay.start_month)走新制,規則在 ./new-pay.ts:
 *   日薪再加 假日工資補差額 + 回報獎金 + 績效獎金,加班費改照勞基法;月薪的加班換補休。
 *
 * 純函式:結算前畫面上的試算、按下「確認鎖定」時 server 重算、單元測試,都走這一支。
 * 鎖定後畫面讀的是存下來的快照(pay_slips.detail = 這裡的 Slip),不再重算 —
 * 之後調薪、改固定項目、改費率,都不會動到已經結算的月份。
 */

export type PayFormula = {
  /** 每日工時(work_rules.daily_hours) */
  dailyHours: number;
  /** 月薪人員算加班時,日薪 = 月薪 ÷ 這個天數(work_rules.monthly_divisor_days) */
  monthlyDivisorDays: number;
  otDivisor: number;
  otMultiplier: number;
  /** 2027 新制;沒給 = 每個月都照舊制 */
  newPay?: NewPayRules;
  /** 每月加班上限(小時),超過只提醒;0 或沒給 = 不提醒 */
  otMonthCap?: number;
};

/**
 * 加班費:ROUNDUP(日薪 ÷ 每日工時 ÷ 除數 × 倍數 × 小時, 0)。
 * 減一點點再進位,免得浮點誤差把剛好整數的結果多進 1 元。
 */
export function overtimePay(dayRate: number, hours: number, f: PayFormula): number {
  if (!(dayRate > 0) || !(hours > 0) || !(f.dailyHours > 0) || !(f.otDivisor > 0)) return 0;
  const raw = (dayRate / f.dailyHours / f.otDivisor) * f.otMultiplier * hours;
  return Math.max(0, Math.ceil(raw - 1e-6));
}

/** 同一個月裡用同一個日薪算的那幾天(月中調薪時會有兩列) */
export type SlipRateRow = {
  rate: number;
  days: number;
  otHours: number;
  base: number;
  otPay: number;
};

export type SlipLine = {
  name: string;
  kind: PayItemKind;
  amount: number;
  note: string | null;
  scope: PayLineScope;
};

export type SlipInsurance = {
  source: "unset" | InsuranceMode;
  insuredSalary: number;
  dependents: number;
  labor: number;
  health: number;
  total: number;
};

export type SlipFlag =
  /** 還沒設定勞健保(以 0 計) */
  | "insurance_unset"
  /** 月薪人員有加班:日薪以月薪 ÷ 30 代入同一條公式(待確認的算法) */
  | "monthly_ot"
  /** 日薪人員這個月沒有任何出勤 */
  | "no_attendance"
  /** 實領是負的 */
  | "negative"
  /** 月薪人員月中到職或離職 */
  | "part_month"
  | "on_stop"
  /** 日薪 / 月薪低於最低工資 */
  | "below_min"
  /** 例假(一週第 7 天)有上班 */
  | "weekly_work"
  /** 加班超過每月上限 */
  | "over_cap";

export const SLIP_FLAG_LABEL: Record<SlipFlag, string> = {
  insurance_unset: "勞健保還沒設定，先以 0 計",
  monthly_ot: "月薪人員有加班費",
  no_attendance: "這個月沒有出勤紀錄",
  negative: "實領是負的，請確認扣項",
  part_month: "月中到職或離職，底薪照在職天數算",
  on_stop: "有留職停薪，底薪已扣",
  below_min: "薪水低於最低工資",
  weekly_work: "一週第 7 天有上班，照休息日的方式計算",
  over_cap: "加班超過每月上限（休息日的時數也算）",
};

export type Slip = {
  user_id: string;
  name: string;
  /** 結算當時的公司(薪資單上印的那一家);舊快照沒有 */
  company?: string | null;
  group: RosterGroup;
  employment_type: EmploymentType;
  /** 月底生效的日薪 / 月薪 */
  rate: number;
  /** 出勤天數(半天 0.5) */
  days: number;
  /** 算加班費的時數 */
  ot_hours: number;
  /** 換補休的時數(月薪);舊快照沒有 */
  comp_hours?: number;
  /** 月薪人員月中到離職時,這個月在職幾天;整月都在 = null */
  pay_days?: number | null;
  /** 月薪人員這個月留職停薪幾天 */
  stop_days?: number;
  /** 已點名的天數(含記沒來的) */
  recorded_days: number;
  rate_rows: SlipRateRow[];
  base_pay: number;
  ot_pay: number;
  lines: SlipLine[];
  add_total: number;
  deduct_total: number;
  insurance: SlipInsurance;
  /** 日薪新制多出來的部分;舊制與月薪 = null,舊快照沒有這一欄 */
  extra?: NewDailyExtra | null;
  /** 補差額 + 回報獎金 + 績效獎金 */
  extra_total?: number;
  /** 本薪 + 加班費 + 新制多出來的 + 加項 */
  gross: number;
  net_pay: number;
  flags: SlipFlag[];
};

export type SlipInput = {
  user: {
    id: string;
    name: string;
    company?: string | null;
    group: RosterGroup;
    hired_on?: string | null;
    left_on?: string | null;
    /** 已核准的留職停薪 */
    stops?: readonly StopPeriod[];
    /** 有沒有季績效獎金;沒給 = 有 */
    perf_bonus?: boolean;
  };
  /** 這個人全部的薪制列(月中調薪要逐日查) */
  payProfiles: readonly PayProfile[];
  /** 這個月的出勤登記 */
  attendance: readonly AttendanceInput[];
  /** 含前後 6 天的出勤(跨月那一週才判斷得出第幾天上班);沒給就只看這個月 */
  around?: readonly AttendanceInput[];
  /** 放假的國定假日(YYYY-MM-DD) */
  holidays?: readonly string[];
  /** 那一週有排班、這天卻沒排的國定假日:不給假日工資 */
  unplanned?: readonly string[];
  /** 發績效獎金的月份才有:上一季的出勤 */
  quarter?: QuarterInput | null;
  /** 這個月所在的那一季,累計到月底(只給薪資單顯示進度) */
  progress?: QuarterInput | null;
  /** 這個月的加減項(每月固定 + 當月單筆,已對到名稱與方向) */
  lines: readonly PayLine[];
  insurance: EmployeeInsurance | null;
};

/**
 * 算一個人的薪資單。monthEnd = 那個月最後一天(YYYY-MM-DD)。
 * 月底沒有生效的薪制 → null(呼叫端列為「沒設薪制、不列入」)。
 */
export function computeSlip(
  input: SlipInput,
  monthEnd: string,
  formula: PayFormula,
  insuranceRules: InsuranceRules,
): Slip | null {
  const current = payProfileOn(input.payProfiles, monthEnd);
  if (!current) return null;
  const type = current.employment_type;
  const month = monthEnd.slice(0, 7);
  const newPay = formula.newPay && formula.dailyHours > 0 && isNewPayMonth(formula.newPay, month) ? formula.newPay : null;
  const employment = { hired_on: input.user.hired_on, left_on: input.user.left_on, stops: input.user.stops };

  let days = 0;
  let otHours = 0;
  let compHours = 0;
  const byRate = new Map<number, { days: number; otHours: number }>();
  for (const a of input.attendance) {
    days += a.days;
    if (type === "monthly" && newPay && isComp(a, newPay)) compHours += a.ot_hours;
    else otHours += a.ot_hours;
    // 日薪:那一天生效的日薪(月中調薪前後分開算);那天還沒有日薪制就用月底的
    let rate = current.amount;
    if (type === "daily") {
      const onDay = payProfileOn(input.payProfiles, a.work_date);
      if (onDay && onDay.employment_type === "daily") rate = onDay.amount;
    }
    const g = byRate.get(rate) ?? { days: 0, otHours: 0 };
    g.days += a.days;
    g.otHours += a.ot_hours;
    byRate.set(rate, g);
  }

  const rate_rows: SlipRateRow[] = [];
  let base_pay = 0;
  let ot_pay = 0;
  let pay_days: number | null = null;
  let stop_days = 0;
  let extra: NewDailyExtra | null = null;
  if (type === "daily") {
    for (const [rate, g] of [...byRate.entries()].sort((a, b) => a[0] - b[0])) {
      if (g.days === 0 && g.otHours === 0) continue;
      const base = roundHalfUp(rate * g.days);
      const otPay = overtimePay(rate, g.otHours, formula);
      rate_rows.push({ rate, days: g.days, otHours: g.otHours, base, otPay });
      base_pay += base;
      ot_pay += otPay;
    }
    if (newPay) {
      const r = newDailyMonth({
        month,
        monthEnd,
        payProfiles: input.payProfiles,
        employment,
        perfEligible: input.user.perf_bonus !== false,
        attendance: input.attendance,
        around: input.around,
        holidays: input.holidays ?? [],
        unplanned: input.unplanned,
        quarter: input.quarter,
        progress: input.progress,
        rules: newPay,
        dailyHours: formula.dailyHours,
      });
      ot_pay = r.otPay;
      extra = r.extra;
    }
  } else {
    const divisor = formula.monthlyDivisorDays;
    const b = monthlyBase({ payProfiles: input.payProfiles, employment, current: current.amount, monthEnd, divisor });
    base_pay = b.base;
    pay_days = b.payDays;
    stop_days = b.stopDays;
    if (newPay) {
      ot_pay = monthlyOtPay({
        rows: input.attendance.filter((a) => !isComp(a, newPay)),
        payProfiles: input.payProfiles,
        current: current.amount,
        divisor,
        dailyHours: formula.dailyHours,
      });
    } else {
      ot_pay = overtimePay(divisor > 0 ? current.amount / divisor : 0, otHours, formula);
    }
  }
  const extra_total = extra ? extra.topup + extra.report_pay + extra.perf_pay : 0;

  const lines: SlipLine[] = input.lines.map((l) => ({
    name: l.name,
    kind: l.kind,
    amount: l.amount,
    note: l.note,
    scope: l.scope,
  }));
  const totals = payLineTotals(lines);
  const ins = insuranceBreakdown(input.insurance, insuranceRules);
  const insurance: SlipInsurance = {
    source: ins.source,
    insuredSalary: ins.source === "grade" ? Math.round(input.insurance?.insured_salary ?? 0) : 0,
    dependents: ins.source === "grade" ? Math.max(0, ins.heads - 1) : 0,
    labor: ins.labor,
    health: ins.health,
    total: ins.total,
  };

  const gross = base_pay + ot_pay + extra_total + totals.add;
  const net_pay = gross - totals.deduct - insurance.total;

  const flags: SlipFlag[] = [];
  if (insurance.source === "unset") flags.push("insurance_unset");
  if (type === "monthly" && ot_pay > 0) flags.push("monthly_ot");
  if (type === "daily" && days === 0) flags.push("no_attendance");
  if (net_pay < 0) flags.push("negative");
  if (pay_days !== null) flags.push("part_month");
  if (stop_days > 0) flags.push("on_stop");
  if (extra?.below_min || (type === "monthly" && formula.newPay && current.amount < minMonthlyOn(formula.newPay, monthEnd))) {
    flags.push("below_min");
  }
  if (extra && extra.weekly_dates.length > 0) flags.push("weekly_work");
  const capHours = extra ? extra.ot_cap_hours : type === "monthly" ? otHours + compHours : 0;
  if (formula.otMonthCap && capHours > formula.otMonthCap) flags.push("over_cap");

  return {
    user_id: input.user.id,
    name: input.user.name,
    company: input.user.company ?? null,
    group: input.user.group,
    employment_type: type,
    rate: current.amount,
    days,
    ot_hours: otHours,
    comp_hours: compHours,
    pay_days,
    stop_days,
    recorded_days: input.attendance.length,
    rate_rows,
    base_pay,
    ot_pay,
    lines,
    add_total: totals.add,
    deduct_total: totals.deduct,
    insurance,
    extra,
    extra_total,
    gross,
    net_pay,
    flags,
  };
}

export type RunTotals = {
  people: number;
  base: number;
  ot: number;
  /** 新制的補差額 + 回報獎金 + 績效獎金 */
  extra: number;
  add: number;
  deduct: number;
  insurance: number;
  net: number;
};

export function runTotals(slips: readonly Slip[]): RunTotals {
  const t: RunTotals = { people: slips.length, base: 0, ot: 0, extra: 0, add: 0, deduct: 0, insurance: 0, net: 0 };
  for (const s of slips) {
    t.base += s.base_pay;
    t.ot += s.ot_pay;
    t.extra += s.extra_total ?? 0;
    t.add += s.add_total;
    t.deduct += s.deduct_total;
    t.insurance += s.insurance.total;
    t.net += s.net_pay;
  }
  return t;
}

/** 照公司分組(照第一次出現的順序,沒填公司的放最後)。只有一家公司時就是一組 */
export function groupByCompany(slips: readonly Slip[]): { company: string | null; slips: Slip[] }[] {
  const map = new Map<string | null, Slip[]>();
  for (const s of slips) {
    const k = s.company?.trim() || null;
    (map.get(k) ?? map.set(k, []).get(k)!).push(s);
  }
  return [...map.entries()]
    .sort((a, b) => Number(a[0] === null) - Number(b[0] === null))
    .map(([company, list]) => ({ company, slips: list }));
}

/** 名單上沒設薪制的人。hasData = 這個月有出勤 / 加減項(不處理的話會漏發) */
export type UnpaidPerson = { id: string; name: string; hasData: boolean };

export type CloseCheck = {
  /** 擋住「確認鎖定」的原因 */
  blockers: string[];
  /** 可以鎖,但值得先看一眼 */
  warnings: string[];
};

export type NamedDates = { name: string; dates: readonly string[] };
export type DayCloseChecks = {
  requests: readonly NamedDates[];
  undecided: readonly NamedDates[];
  todo: readonly NamedDates[];
  fixes: number;
  /** 班表沒排、所以沒給假日工資的國定假日 */
  unplanned: readonly NamedDates[];
  /** 會計記的出勤,之後才核准的加班單時數比較多 */
  otLate: readonly NamedDates[];
  /** 這個月要發的績效獎金,因為有排班沒來也沒請假的日子而不發 */
  noShows: readonly NamedDates[];
};

/**
 * 結算前的檢查。today / monthEnd 都是 YYYY-MM-DD。
 *   擋:月份還沒過完、沒有人可以結、有人有出勤或加減項卻沒設薪制、薪水低於最低工資、實領為負、
 *      有沒有出勤紀錄的日子還沒確認(確認在鎖定的視窗裡做,見 needsMissingAck)
 *   提醒:已離職但這個月要結、勞健保沒設定、日薪人員整月沒出勤、月中到離職、第 7 天上班、加班超過上限、月薪人員加班
 */
export function checkBeforeClose(input: {
  today: string;
  monthEnd: string;
  slips: readonly Slip[];
  unpaid: readonly UnpaidPerson[];
  /** 已離職、但這個月有出勤或加減項的人(月中離職)*/
  inactiveNames?: readonly string[];
  /** 照新制算的月份:月薪的加班換補休,提醒的文字不一樣 */
  newPay?: boolean;
  /** 請整天假、那天又有打卡的人 */
  leavePunches?: readonly { name: string; dates: readonly string[] }[];
  /** 曠職滿 3 個工作日(連續)或一個月 6 天的人 */
  awol?: readonly { name: string; dates: readonly string[] }[];
  /** 過期或離職、還沒結清的補休 */
  compLeft?: readonly { name: string; hours: number; left: boolean }[];
  /** 這個月的假單還有沒處理完的 */
  leaves?: LeaveCloseChecks;
  /** 打卡、出工核對還沒處理完的 */
  days?: DayCloseChecks;
}): CloseCheck {
  const { today, monthEnd, slips, unpaid, inactiveNames = [] } = input;
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (today < monthEnd) blockers.push("這個月還沒過完，月底最後一天點完名才能結算");
  if (slips.length === 0) blockers.push("沒有可以結算的人：名單上的人都還沒設定薪制");
  const missing = unpaid.filter((u) => u.hasData);
  if (missing.length > 0) {
    blockers.push(`${missing.map((u) => u.name).join("、")} 這個月有出勤或加減項，但還沒設定薪制（到「人事 → 人員管理」設定）`);
  }

  const names = (flag: SlipFlag) => slips.filter((s) => s.flags.includes(flag)).map((s) => s.name);
  const belowMin = names("below_min");
  if (belowMin.length > 0) {
    blockers.push(`${belowMin.join("、")} 的薪水低於最低工資，先到「人事 → 人員管理」調整薪制`);
  }
  const negative = names("negative");
  if (negative.length > 0) {
    blockers.push(`${negative.join("、")} 的實領是負的，先到「加減項與勞健保」調整扣項（扣不完的留到下個月再扣；預支的扣款到「預支與津貼」那張申請單改）`);
  }

  if (inactiveNames.length > 0) {
    warnings.push(`${inactiveNames.join("、")} 已離職，但這個月有出勤或加減項，所以照樣列入。月薪人員要填離職日，底薪才會照在職天數算`);
  }
  for (const p of input.leavePunches ?? []) {
    warnings.push(`${p.name} ${shortDates(p.dates)} 請整天假，但是有打卡，請確認那天算請假還是上班`);
  }
  if (input.days) {
    const { requests, undecided, todo, fixes, unplanned, otLate, noShows } = input.days;
    const who = (list: readonly NamedDates[]) => list.map((p) => `${p.name}（${shortDates(p.dates)}）`).join("、");
    if (requests.length > 0) warnings.push(`補打卡還在等主管：${who(requests)}`);
    if (undecided.length > 0) warnings.push(`沒排班來上班，主管還沒選改班或核准：${who(undecided)}`);
    if (todo.length > 0) warnings.push(`假單或加班單核准時這個月已經鎖定，出勤登記還沒改：${who(todo)}`);
    if (otLate.length > 0) warnings.push(`加班單核准的時數比出勤登記多，請到「出勤登記」核對：${who(otLate)}`);
    if (noShows.length > 0) {
      warnings.push(`有排班、沒來也沒請假，這一季的績效獎金不發：${who(noShows)}。不是曠職的話，到「出勤登記」補紀錄；那個月已經鎖定的，用「加減項」補獎金`);
    }
    if (unplanned.length > 0) warnings.push(`國定假日班表沒有排，沒給假日工資：${who(unplanned)}`);
    if (fixes > 0) warnings.push(`這個月改過 ${fixes} 筆出勤，原因在「出勤登記 → 整月總表」最下面`);
  }
  for (const a of input.awol ?? []) warnings.push(`${a.name} 曠職 ${a.dates.length} 天（${shortDates(a.dates)}）`);
  for (const c of input.compLeft ?? []) {
    warnings.push(
      c.left
        ? `${c.name} 已離職，還有 ${c.hours} 小時補休沒休完，先到「加班 → 補休餘額」按結清，改發加班費`
        : `${c.name} 還有 ${c.hours} 小時過期的補休沒改發加班費。有補休假單在簽核中的話，簽完會自動改發`,
    );
  }
  if (input.leaves) {
    const { pending, half, uncut } = input.leaves;
    if (pending.length > 0) warnings.push(`${pending.join("、")} 這個月有假單還在簽核中`);
    for (const h of half) warnings.push(`${h.name} ${shortDates(h.dates)} 請半天假，出勤登記還沒記成半天，請核對`);
    for (const u of uncut) warnings.push(`${u.name} 的${u.title}還沒記扣項，照法令最多可扣 ${ntd(u.amount)} 元。要扣的話到那張假單按「記扣項」`);
  }
  const weekly = names("weekly_work");
  if (weekly.length > 0) warnings.push(`${weekly.join("、")} 有一週第 7 天上班，照休息日的方式計算，請主管確認原因`);
  const part = names("part_month");
  if (part.length > 0) {
    warnings.push(`${part.join("、")} 月中到職或離職，底薪用月薪 ÷ 30 × 在職天數；每月固定的津貼和勞健保沒有照天數算，請看一下`);
  }
  const stopped = names("on_stop");
  if (stopped.length > 0) {
    warnings.push(`${stopped.join("、")} 有留職停薪，底薪已經扣掉；每月固定的津貼和勞健保請確認`);
  }
  const over = names("over_cap");
  if (over.length > 0) warnings.push(`${over.join("、")} 這個月的加班超過上限（休息日的時數也算）`);
  const unset = names("insurance_unset");
  if (unset.length > 0) warnings.push(`${unset.join("、")} 還沒設定勞健保，先以 0 計`);
  const idle = names("no_attendance");
  if (idle.length > 0) warnings.push(`${idle.join("、")} 是日薪但這個月沒有出勤紀錄，本薪是 0`);
  const monthlyOt = names("monthly_ot");
  if (monthlyOt.length > 0) {
    warnings.push(
      input.newPay
        ? `${monthlyOt.join("、")} 是月薪，有加班選了給加班費（月薪 ÷ 30 ÷ 8，照平日加班計算）`
        : `${monthlyOt.join("、")} 是月薪但有加班，加班費用月薪 ÷ 30 當日薪計算`,
    );
  }
  const skipped = unpaid.filter((u) => !u.hasData);
  if (skipped.length > 0) {
    // 人多的時候只列前幾個,不然一整排名字把真正要看的提醒擠掉
    const shown = skipped.slice(0, 4).map((u) => u.name).join("、");
    warnings.push(
      skipped.length > 4
        ? `${skipped.length} 人沒設薪制，這個月不列入（${shown} 等）`
        : `${shown} 沒設薪制，這個月不列入`,
    );
  }

  return { blockers, warnings };
}

/** 「17 天 × 2,450」「月薪」這種一句話(表格用) */
export function describeBase(s: Pick<Slip, "employment_type" | "rate" | "days" | "rate_rows" | "pay_days" | "stop_days">): string {
  const n = (v: number) => Math.round(v).toLocaleString("zh-TW");
  const d = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  if (s.employment_type === "monthly") {
    return ["月薪", typeof s.pay_days === "number" && `在職 ${s.pay_days} 天`, s.stop_days && `留職停薪 ${s.stop_days} 天`]
      .filter(Boolean)
      .join("，");
  }
  if (s.rate_rows.length > 1) return s.rate_rows.map((r) => `${d(r.days)} 天 × ${n(r.rate)}`).join(" + ");
  return `${d(s.days)} 天 × ${n(s.rate)}`;
}

const num = (v: number) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100));
const ntd = (v: number) => Math.round(v).toLocaleString("zh-TW");

/** 2027-01-05、2027-01-06 → 「1/5、1/6」 */
const shortDates = (dates: readonly string[]) => dates.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`).join("、");

/** 績效獎金那一行的說明:有發 → 怎麼算;沒發 → 為什麼 */
export function perfHint(x: NewDailyExtra): string {
  const p = x.perf;
  if (!p) return "2、5、8、11 月的薪水才發";
  if (p.status === "none") return "沒有這一項";
  if (p.status === "newcomer") return "做滿一整季後開始算";
  if (x.perf_pay > 0) return `${p.label}上班 ${num(p.days)} 天${x.perf_rate ? ` × ${ntd(x.perf_rate)}` : ""}`;
  if (p.absent) return `${p.label}有曠職${p.absent_dates?.length ? `（${shortDates(p.absent_dates)}）` : ""}`;
  if (!(p.std > 0)) return `${p.label}還沒設定標準天數`;
  return `${p.label}上班 ${num(p.days)} 天，標準 ${num(p.std)} 天`;
}

/** 薪資單最下面的「工資明細」:日薪怎麼拆、假日工資怎麼補。照 Phil 的寫法,沒有的也寫 0,本人才對得起來 */
export function wageDetailText(rate: number, x: NewDailyExtra): string {
  const day = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const weekly =
    x.weekly_dates.length > 0
      ? `其中例假上班 ${num(x.weekly_days)} 天（${x.weekly_dates.map(day).join("、")}）${ntd(x.weekly_pay)} 元。`
      : "";
  return (
    `日薪 ${ntd(rate)} 元＝正常工資 ${ntd(x.split.normal)}＋定額假日工資 ${ntd(x.split.quota)}。` +
    `休息日上班 ${num(x.rest_days)} 天 ${ntd(x.rest_pay)} 元、` +
    `國定假日上班 ${num(x.holiday_work)} 天 ${ntd(x.holiday_work_pay)} 元、國定假日放假 ${num(x.holiday_off)} 天 ${ntd(x.holiday_off_pay)} 元，` +
    `假日應付 ${ntd(x.due)} 元，日薪已含 ${ntd(x.quota_total)} 元，補 ${ntd(x.topup)} 元。${weekly}`
  );
}

/** 日薪怎麼拆、假日工資怎麼補(月結展開、Excel 明細用的短版) */
export function holidayPayLines(rate: number, x: NewDailyExtra): string[] {
  const out = [`日薪 ${ntd(rate)}＝正常工資 ${ntd(x.split.normal)}＋定額假日工資 ${ntd(x.split.quota)}`];
  const parts = [
    x.rest_days > 0 ? `休息日上班 ${num(x.rest_days)} 天 ${ntd(x.rest_pay)}` : "",
    x.weekly_days > 0 ? `第 7 天上班 ${num(x.weekly_days)} 天 ${ntd(x.weekly_pay)}` : "",
    x.holiday_work > 0 ? `國定假日上班 ${num(x.holiday_work)} 天 ${ntd(x.holiday_work_pay)}` : "",
    x.holiday_off > 0 ? `國定假日放假 ${num(x.holiday_off)} 天 ${ntd(x.holiday_off_pay)}` : "",
  ].filter(Boolean);
  if (parts.length > 0) {
    out.push(`${parts.join("、")}，假日應付 ${ntd(x.due)}，日薪已含 ${ntd(x.quota_total)}，補 ${ntd(x.topup)}`);
  }
  return out;
}

/** DB 讀回來的 detail(jsonb)→ Slip;形狀不對回 null(不讓一筆壞資料把整頁弄壞) */
export function parseSlip(raw: unknown): Slip | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<Slip>;
  if (typeof r.user_id !== "string" || typeof r.name !== "string") return null;
  if (r.employment_type !== "monthly" && r.employment_type !== "daily") return null;
  if (typeof r.net_pay !== "number" || typeof r.base_pay !== "number") return null;
  if (!Array.isArray(r.lines) || !Array.isArray(r.rate_rows) || !r.insurance) return null;
  return {
    ...(r as Slip),
    group: r.group === "office" ? "office" : "site",
    flags: Array.isArray(r.flags) ? r.flags : [],
  };
}
