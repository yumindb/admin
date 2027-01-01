import { LEAVE_TYPE_LABEL, leaveHours, type LeaveDay } from "@/lib/leave";
import { annualBalance, annualYear } from "@/lib/leaving/annual";
import { compUsableOn, type CompLedger } from "@/lib/overtime/comp";
import { monthlyRateOn, roundHalfUp } from "@/lib/payroll/new-pay";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { addDays } from "@/lib/payroll/schedule";
import type { LeaveLimits, LeavePayRatios } from "@/lib/payroll/settings";
import { serviceMonths } from "@/lib/requests/allowance";
import type { LeaveType } from "@/lib/types";

/**
 * 請假規則(2027-01,業主定的規則)— 純函式,表單預覽、伺服器檢查、簽核頁、月結用同一份。
 *
 * 月薪和日薪的假單不一樣:日薪人員自己排班,只有臨時不能來、生病、工傷、留職停薪四種。
 * 天數只算本來要上班的日子;產假和留職停薪算日曆天。
 * 天數上限、給幾成薪只在簽核頁顯示;⚠ 送給員工的畫面和訊息不能帶這些數字(特休、補休剩多少除外)。
 */

export type PayType = "daily" | "monthly";
export type LeavePart = "all" | "am" | "pm" | "time";
export type LeaveStep = "lead" | "deputy" | "owner";
export type Relative = "close" | "near" | "far";
export type StopReason = "parental" | "sick" | "military" | "other";

export const PART_LABEL: Record<LeavePart, string> = { all: "全天", am: "上午", pm: "下午", time: "自訂時間" };
export const RELATIVE_LABEL: Record<Relative, string> = {
  close: "父母、配偶",
  near: "祖父母、子女、配偶的父母",
  far: "曾祖父母、兄弟姊妹、配偶的祖父母",
};
export const STOP_LABEL: Record<StopReason, string> = { parental: "育嬰", sick: "傷病", military: "服兵役", other: "其他" };

export const MONTHLY_TYPES = ["annual", "comp", "sick", "personal", "marriage", "bereavement", "maternity", "unpaid", "other"] as const;
export const DAILY_TYPES = ["absence", "sick", "injury", "unpaid"] as const;
/** 月薪人員寫「其他」的,會計判定成其中一種 */
export const KINDS = ["official", "family_care", "menstrual", "prenatal", "paternity", "injury", "personal", "sick"] as const;
export type LeaveKind = (typeof KINDS)[number];

export const typesFor = (payType: PayType): readonly LeaveType[] => (payType === "daily" ? DAILY_TYPES : MONTHLY_TYPES);

/** 要附的證明;must = 沒附不能送 */
const PROOF: Partial<Record<LeaveType, { text: string; must?: boolean }>> = {
  sick: { text: "就醫證明" },
  official: { text: "公文或通知", must: true },
  marriage: { text: "喜帖或結婚登記", must: true },
  bereavement: { text: "訃聞或死亡證明" },
  injury: { text: "診斷書" },
  prenatal: { text: "媽媽手冊" },
  maternity: { text: "出生證明或診斷書" },
  paternity: { text: "媽媽手冊或出生證明" },
  unpaid: { text: "相關證明" },
};
export function proofOf(type: LeaveType, payType: PayType): { text: string; must: boolean } | null {
  const p = payType === "daily" && type === "sick" ? null : PROOF[type];
  return p ? { text: p.text, must: p.must === true } : null;
}

export const isCalendarType = (type: LeaveType): boolean => type === "maternity" || type === "unpaid";

/** 日薪人員的「病假」寫「生病」 */
export function typeLabel(type: LeaveType, payType: PayType | null): string {
  return payType === "daily" && type === "sick" ? "生病" : LEAVE_TYPE_LABEL[type];
}

type Titled = {
  leave_type: LeaveType;
  pay_type: PayType | null;
  other_name?: string | null;
  relative?: Relative | null;
  stop_reason?: StopReason | null;
};
/** 「喪假（父母、配偶）」「其他（開庭）」 */
export function leaveTitle(l: Titled): string {
  const extra =
    l.leave_type === "other"
      ? l.other_name
      : l.leave_type === "bereavement" && l.relative
        ? RELATIVE_LABEL[l.relative]
        : l.leave_type === "unpaid" && l.stop_reason
          ? STOP_LABEL[l.stop_reason]
          : null;
  const name = typeLabel(l.leave_type, l.pay_type);
  return extra ? `${name}（${extra}）` : name;
}

/* ---------------- 算幾天 ---------------- */

export type DayContext = {
  payType: PayType;
  /** 假日行事曆:日期 → 是不是補班日(false = 放假) */
  holidays: ReadonlyMap<string, boolean>;
  /** 本人標的排休,以及班表雙方確認過、沒有排班的日子 */
  dayOffs: ReadonlySet<string>;
};

/** 這一天本來要不要上班。月薪:週一到週五扣掉放假、加上補班;日薪:沒有標排休、也不是班表上沒排的每一天 */
export function worksOn(date: string, ctx: DayContext): boolean {
  if (ctx.payType === "daily") return !ctx.dayOffs.has(date);
  const makeup = ctx.holidays.get(date);
  if (makeup !== undefined) return makeup;
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day >= 1 && day <= 5;
}

const MAX_SPAN = 1100;

/** 這張假單算到的日期 */
export function leaveDates(type: LeaveType, from: string, to: string, ctx: DayContext): string[] {
  const out: string[] = [];
  for (let d = from, n = 0; d <= to && n < MAX_SPAN; d = addDays(d, 1), n++) {
    if (isCalendarType(type) || worksOn(d, ctx)) out.push(d);
  }
  return out;
}

const hm = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;
const at = (date: string, time: string) => `${date}T${time}:00+08:00`;

export type Span = { days: number; hours: number; startAt: string; endAt: string };

/** 一天 8 小時、半天 4 小時(辦公室上午 3.5 小時也算半天);自訂時間只算上班時間裡的 */
export function leaveSpan(
  l: { type: LeaveType; from: string; to: string; part: LeavePart; t1: string; t2: string },
  ctx: DayContext,
  work: LeaveDay,
): Span {
  const n = leaveDates(l.type, l.from, l.to, ctx).length;
  const [open, close] = [hm(work.start), hm(work.end)];
  const whole = l.from !== l.to || isCalendarType(l.type) || l.part === "all";
  let a = open;
  let b = close;
  let hours = n * 8;
  if (!whole) {
    if (l.part === "am") b = hm(work.lunchStart);
    else if (l.part === "pm") a = hm(work.lunchEnd);
    else {
      a = l.t1 > open ? l.t1 : open;
      b = l.t2 < close ? l.t2 : close;
    }
    hours = n === 0 || b <= a ? 0 : l.part === "time" ? leaveHours(at(l.from, a), at(l.from, b), work) : 4;
  }
  return { hours, days: hours / 8, startAt: at(l.from, a), endAt: at(l.to, b) };
}

/** 假單拆成一天一列(算特休餘額、寫進出勤、分月扣款用) */
export function spreadLeave(
  l: { type: LeaveType; from: string; to: string; days: number },
  ctx: DayContext,
): { date: string; days: number }[] {
  if (l.from === l.to) return [{ date: l.from, days: Math.min(1, l.days) }];
  return leaveDates(l.type, l.from, l.to, ctx).map((date) => ({ date, days: 1 }));
}

/* ---------------- 還能請幾天 ---------------- */

/** 簽核中與已核准的假(不含正在看的這一張) */
export type PastLeave = { type: LeaveType; from: string; days: number; startAt: string; endAt: string };

export type AnnualSource = {
  hiredOn: string | null;
  leaves: readonly { date: string; days: number }[];
  noted: readonly { date: string; days: number }[];
  before: { days: number; from: string } | null;
};

export type LeaveRules = DayContext & {
  today: string;
  work: LeaveDay;
  limits: LeaveLimits;
  past: readonly PastLeave[];
  annual: AnnualSource;
  /** 月薪人員才有 */
  comp: CompLedger | null;
};

type Kind = { type: LeaveType; from: string; relative?: Relative | null; stop?: StopReason | null };

/** 上限;null = 沒有 */
export function limitOf(l: Kind, limits: LeaveLimits): { days: number; per: string } | null {
  switch (l.type) {
    case "personal":
      return { days: limits.personal, per: "一年" };
    case "family_care":
      return { days: limits.family_care, per: "一年" };
    case "sick":
      return { days: limits.sick, per: "一年" };
    case "menstrual":
      return { days: limits.menstrual, per: "每個月" };
    case "marriage":
      return { days: limits.marriage, per: "每次結婚" };
    case "bereavement":
      return { days: limits[`bereavement_${l.relative ?? "close"}`], per: "每次" };
    case "prenatal":
      return { days: limits.prenatal, per: "每次懷孕" };
    case "maternity":
      return { days: limits.maternity, per: "每次" };
    case "paternity":
      return { days: limits.paternity, per: "每次" };
    case "unpaid":
      return l.stop === "parental"
        ? { days: limits.unpaid_parental, per: "最長" }
        : l.stop === "sick"
          ? { days: limits.unpaid_sick, per: "最長" }
          : null;
    default:
      return null;
  }
}

/** 這一張之前還剩幾天;null = 沒有上限。特休、補休另外算 */
export function leftDays(l: Kind, rules: Pick<LeaveRules, "limits" | "past">): number | null {
  const limit = limitOf(l, rules.limits);
  if (!limit) return null;
  const used = (types: readonly LeaveType[], inside: (from: string) => boolean) =>
    rules.past.reduce((t, p) => t + (types.includes(p.type) && inside(p.from) ? p.days : 0), 0);
  const sameYear = (d: string) => d.slice(0, 4) === l.from.slice(0, 4);
  switch (l.type) {
    case "personal":
      return limit.days - used(["personal", "family_care"], sameYear);
    case "family_care":
      return Math.min(
        limit.days - used(["family_care"], sameYear),
        rules.limits.personal - used(["personal", "family_care"], sameYear),
      );
    case "sick":
      return limit.days - used(["sick"], sameYear);
    case "menstrual":
      return limit.days - used(["menstrual"], (d) => d.slice(0, 7) === l.from.slice(0, 7));
    case "bereavement":
    case "unpaid":
      return limit.days;
    default:
      return limit.days - used([l.type], (d) => d > addDays(l.from, -365));
  }
}

/**
 * 特休夠不夠。跨過到職週年的假,前後兩個年度各算各的。
 * 回傳最少剩幾天(含這一張);沒有到職日 → null(算不出來,不擋,簽核的人會看到)。
 */
export function annualLeftAfter(dates: readonly { date: string; days: number }[], source: AnnualSource): { left: number; before: number } | null {
  if (!source.hiredOn) return null;
  const byYear = new Map<string, { on: string; need: number }>();
  for (const d of dates) {
    const year = annualYear(source.hiredOn, d.date)?.from ?? "";
    const g = byYear.get(year) ?? { on: d.date, need: 0 };
    g.need += d.days;
    byYear.set(year, g);
  }
  let worst: { left: number; before: number } | null = null;
  for (const g of byYear.values()) {
    const b = annualBalance({ ...source, hiredOn: source.hiredOn, on: g.on })!;
    const before = b.days - b.used;
    const left = before - g.need;
    if (!worst || left < worst.left) worst = { left, before };
  }
  return worst;
}

/* ---------------- 送出前的檢查 ---------------- */

export const REASON_MAX = 120;
export const NOTE_MAX = 60;
export const OTHER_MAX = 20;
export const NOT_QUALIFIED = "目前尚未符合申請資格，請洽管理處";

export type LeaveInput = {
  type: LeaveType | null;
  from: string;
  to: string;
  part: LeavePart;
  t1: string;
  t2: string;
  otherName: string;
  relative: Relative | null;
  stop: StopReason | null;
  reason: string;
  phone: string;
  agentId: string | null;
  note: string;
  hasProof: boolean;
};

export const num = (n: number): string => String(Math.round(n * 100) / 100);

/** 不用查資料就看得出來的問題(表單按送出時先擋);null = 可以 */
export function formProblem(l: LeaveInput, payType: PayType): string | null {
  if (!l.type || !typesFor(payType).includes(l.type)) return "先選請假類別";
  if (!l.from || !l.to) return "要選請假日期";
  if (l.to < l.from) return "結束日期比開始早";
  if (l.type === "bereavement" && !l.relative) return "要選過世的親屬";
  if (l.type === "unpaid" && !l.stop) return "要選留停原因";
  if (l.type === "other" && !l.otherName.trim()) return "要寫是什麼假";
  if (!l.reason.trim()) return "要寫請假事由";
  if (!l.phone.trim()) return "要填聯絡電話";
  if (payType === "monthly" && !l.agentId) return "要選代理人";
  const proof = proofOf(l.type, payType);
  if (proof?.must && !l.hasProof) return `要附${proof.text}`;
  return null;
}

/** 送出時的完整檢查。錯誤訊息是給員工看的,不能帶上限數字 */
export function checkLeave(l: LeaveInput, rules: LeaveRules): { ok: true; type: LeaveType; span: Span } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error });
  const problem = formProblem(l, rules.payType);
  if (problem) return no(problem);
  const type = l.type!;
  if (l.from < addDays(rules.today, -400) || l.to > addDays(rules.today, 1100)) return no("請假日期不對，請再檢查一次");

  const span = leaveSpan({ ...l, type }, rules, rules.work);
  if (span.hours <= 0) return no("這段時間本來就不用上班，不用請假");
  const [a, b] = [Date.parse(span.startAt), Date.parse(span.endAt)];
  if (rules.past.some((p) => Date.parse(p.startAt) < b && Date.parse(p.endAt) > a)) return no("這段時間已經請過假了");

  if (type === "unpaid" && l.stop === "parental" && rules.annual.hiredOn && serviceMonths(rules.annual.hiredOn, l.from) < 6) {
    return no(NOT_QUALIFIED);
  }
  if (type === "comp") {
    if (!rules.comp) return no("補休是月薪人員拿加班換的，目前不能請");
    if (l.from === l.to && l.part === "time") return no("補休以半天為單位，請選全天、上午或下午");
    if (l.from.slice(0, 4) !== l.to.slice(0, 4)) return no("補休不能跨年度，請分成兩張");
    const usable = compUsableOn(rules.comp, l.from);
    if (span.hours > usable) return no(`補休只剩 ${num(usable)} 小時，不夠休這麼多`);
  } else if (type === "annual") {
    const after = annualLeftAfter(spreadLeave({ type, from: l.from, to: l.to, days: span.days }, rules), rules.annual);
    if (after && after.left < 0) return no(`特休只剩 ${num(Math.max(0, after.before))} 天`);
  } else if (rules.payType === "monthly" || type === "unpaid") {
    const left = leftDays({ type, from: l.from, relative: l.relative, stop: l.stop }, rules);
    // 病假可以超過,要在備註寫原因
    if (left !== null && span.days > left && !(type === "sick" && l.note.trim())) {
      return no(
        type === "sick" ? "超過可以請的天數，請先跟主管確認，並在備註寫明原因" : "超過可以請的天數，請先跟主管確認",
      );
    }
  }
  return { ok: true, type, span };
}

/* ---------------- 簽核的人看的 ---------------- */

const GENDER_LAW: readonly LeaveType[] = ["menstrual", "prenatal", "maternity", "paternity", "family_care"];

/** 到職未滿 6 個月的產假給一半 */
export function payRatio(type: LeaveType, ratios: LeavePayRatios, months: number | null): number {
  return type === "maternity" && months !== null && months < 6 ? ratios.maternity / 2 : ratios[type];
}

export function payText(type: LeaveType, ratio: number, months: number | null): string {
  if (type === "unpaid") return "停薪";
  if (type === "injury") return "由公司補助";
  const text = ratio >= 1 ? "全薪" : ratio === 0.5 ? "半薪" : ratio <= 0 ? "不給薪" : `${num(ratio * 100)}% 薪`;
  return type === "maternity" && months !== null && months < 6 ? `${text}（到職未滿 6 個月）` : text;
}

export type SignFacts = {
  rows: { label: string; value: string; bad?: boolean }[];
  /** 簽核前要知道的 */
  notes: string[];
};

/** 月薪人員的假單:薪水怎麼給、上限、請完剩幾天、法律規定不能拒絕的 */
export function signFacts(
  l: { type: LeaveType; from: string; to: string; days: number; relative: Relative | null; stop: StopReason | null },
  rules: LeaveRules,
  ratios: LeavePayRatios,
): SignFacts {
  const rows: SignFacts["rows"] = [];
  const notes: string[] = [];
  const months = rules.annual.hiredOn ? serviceMonths(rules.annual.hiredOn, l.from) : null;
  rows.push({ label: "薪水", value: payText(l.type, payRatio(l.type, ratios, months), months) });
  const after = (left: number, unit: string) =>
    rows.push({ label: "請完剩下", value: left < 0 ? `超過 ${num(-left)} ${unit}` : `${num(left)} ${unit}`, bad: left < 0 });

  if (l.type === "annual") {
    const a = annualLeftAfter(spreadLeave(l, rules), rules.annual);
    if (a) after(a.left, "天");
    else notes.push("沒有到職日，算不出特休剩幾天。請會計到「人員管理」補上。");
  } else if (l.type === "comp") {
    after(rules.comp ? compUsableOn(rules.comp, l.from) - l.days * 8 : -l.days * 8, "小時");
  } else {
    const limit = limitOf({ ...l }, rules.limits);
    const left = leftDays({ ...l }, rules);
    if (limit && left !== null) {
      rows.push({ label: "上限", value: `${limit.per} ${num(limit.days)} 天` });
      if (l.type === "unpaid" || l.type === "bereavement") {
        if (l.days > left) after(left - l.days, "天");
      } else after(left - l.days, "天");
    }
  }
  if (l.type === "family_care") notes.push("家庭照顧假併入事假的天數計算。");
  if (l.type === "maternity") notes.push("含流產假，天數照懷孕週數。");
  if (l.type === "unpaid") notes.push("核准後底薪自動停；勞健保要辦續保或退保。");
  if (GENDER_LAW.includes(l.type) || (l.type === "unpaid" && l.stop === "parental")) {
    notes.push("依性別平等工作法，符合條件就不能拒絕。");
  }
  return { rows, notes };
}

/** 判定成這種假之後有沒有超過天數 */
export function overLimit(kind: LeaveKind, l: { from: string; days: number }, rules: Pick<LeaveRules, "limits" | "past">): boolean {
  const left = leftDays({ type: kind, from: l.from }, rules);
  return left !== null && l.days > left;
}

/* ---------------- 核准之後 ---------------- */

/** 寫進出勤登記的備註 */
export function attendanceNote(type: LeaveType): string {
  return type === "absence" ? "排了沒來" : LEAVE_TYPE_LABEL[type];
}

/**
 * 核准時要寫進出勤的整天。半天假不寫(那天有上班,由會計點名);
 * 同一天已核准的幾張半天加起來滿一天才寫。
 */
export function attendanceRows(
  l: { type: LeaveType; from: string; to: string; part: LeavePart; days: number },
  ctx: DayContext,
  sameDay: readonly { type: LeaveType; days: number }[],
): { date: string; note: string }[] {
  const note = attendanceNote(l.type);
  if (l.from !== l.to || l.part === "all" || isCalendarType(l.type)) {
    return leaveDates(l.type, l.from, l.to, ctx).map((date) => ({ date, note }));
  }
  if (l.days + sameDay.reduce((t, s) => t + s.days, 0) < 1) return [];
  return [{ date: l.from, note: [...new Set([...sameDay.map((s) => attendanceNote(s.type)), note])].join("、") }];
}

export type CutRow = { month: string; days: number; amount: number; from: string; to: string };

/**
 * 月薪人員請假,照法令最多可以扣多少:月薪 ÷ 30 × 天數 ×(1 − 給薪比例)。
 * 跨月的分開算;假中間調過薪,前後照各自的月薪。不用扣的回空陣列。
 */
export function cutPlan(input: {
  type: LeaveType;
  dates: readonly { date: string; days: number }[];
  payProfiles: readonly PayProfile[];
  divisor: number;
  ratio: number;
}): CutRow[] {
  const { type, dates, payProfiles, divisor, ratio } = input;
  if (["comp", "unpaid", "absence", "other"].includes(type) || ratio >= 1 || !(divisor > 0)) return [];
  const months = new Map<string, { days: number; from: string; to: string; byRate: Map<number, number> }>();
  for (const d of dates) {
    if (payProfileOn(payProfiles, d.date)?.employment_type !== "monthly") continue;
    const rate = monthlyRateOn(payProfiles, d.date, 0);
    const key = d.date.slice(0, 7);
    const m = months.get(key) ?? { days: 0, from: d.date, to: d.date, byRate: new Map<number, number>() };
    m.days += d.days;
    m.to = d.date;
    m.byRate.set(rate, (m.byRate.get(rate) ?? 0) + d.days);
    months.set(key, m);
  }
  return [...months].flatMap(([month, m]) => {
    const amount = [...m.byRate].reduce((t, [rate, days]) => t + roundHalfUp((rate / divisor) * days * (1 - ratio)), 0);
    return amount > 0 ? [{ month, days: m.days, amount, from: m.from, to: m.to }] : [];
  });
}

/* ---------------- 顯示 ---------------- */

const WEEKDAYS = "日一二三四五六";
export function dayLabel(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}（${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}）`;
}

type Period = { from: string; to: string; part: LeavePart; startAt: string; endAt: string };
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit" });

/** 「上午」「08:00–10:00」;整天 → 空字串 */
export function partText(l: Period): string {
  if (l.from !== l.to || l.part === "all") return "";
  return l.part === "time" ? `${clock(l.startAt)}–${clock(l.endAt)}` : PART_LABEL[l.part];
}

/** 「1/5（二）上午」「1/5（二）到 1/8（五）」;不同年的寫出年份 */
export function periodText(l: Period): string {
  if (l.from === l.to) return [dayLabel(l.from), partText(l)].filter(Boolean).join(" ");
  const year = (d: string) => (l.from.slice(0, 4) === l.to.slice(0, 4) ? "" : `${d.slice(0, 4)}/`);
  return `${year(l.from)}${dayLabel(l.from)}到 ${year(l.to)}${dayLabel(l.to)}`;
}

/** 「3 天」「2 小時」 */
export function lengthText(l: { type: LeaveType; part: LeavePart; from: string; to: string; days: number }): string {
  if (l.from === l.to && l.part === "time") return `${num(l.days * 8)} 小時`;
  return `${num(l.days)} 天${isCalendarType(l.type) ? "（含假日）" : ""}`;
}
