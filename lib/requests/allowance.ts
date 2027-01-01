import type { RequestRules } from "@/lib/payroll/settings";

/**
 * 津貼申請:有沒有資格、可以領多少(純函式,2027-01)。
 *
 * 年資、出勤、金額都是設定 payroll.requests,程式裡不寫預設數字。
 * 資格由系統判斷;不符合的原因**只給簽核的人看**,員工只看得到 tell = true 的那幾種
 * (日期填錯、已經申請過),其他一律說「目前尚未符合申請資格」。
 */

export const ALLOWANCES = [
  { key: "health", name: "健檢補助", docs: "健檢收據", date: "健檢日期" },
  { key: "marry", name: "結婚津貼", docs: "喜帖或登記證明", date: "結婚日期" },
  { key: "birth", name: "生育津貼", docs: "出生證明影本", date: "小孩出生日期" },
  { key: "trip", name: "員工旅遊津貼", docs: "出遊證明（辦公室附發票）", date: "出遊日期" },
  { key: "school", name: "子女學費補助", docs: "學費繳費單影本", date: "繳費日期" },
  { key: "sport", name: "運動津貼", docs: "國民運動中心收費收據", date: "收據日期" },
  { key: "refer", name: "介紹獎金", docs: null, date: null },
] as const;

export type AllowanceKey = (typeof ALLOWANCES)[number]["key"];

export function allowanceOf(key: string) {
  return ALLOWANCES.find((a) => a.key === key);
}

/** 員工身分(津貼用):旅遊津貼、子女學費看這個 */
export const RANKS = ["staff", "lead", "manager"] as const;
export type Rank = (typeof RANKS)[number];
export const RANK_LABEL: Record<Rank, string> = { staff: "員工", lead: "專案負責人", manager: "主管" };
export function parseRank(v: unknown): Rank {
  return (RANKS as readonly unknown[]).includes(v) ? (v as Rank) : "staff";
}

/** 介紹獎金的三次:做滿幾個月 */
export const REFER_STAGES = [3, 6, 12] as const;

export const NOT_ELIGIBLE = "目前尚未符合申請資格";

/** 照收據核發(設定的金額是上限,0 = 沒有上限) */
export function byReceipt(key: AllowanceKey, office: boolean): boolean {
  return key === "health" || key === "sport" || (key === "trip" && office);
}

export function paidAmount(cap: number, receipt: number | null): number {
  if (receipt === null) return cap;
  return cap > 0 ? Math.min(receipt, cap) : receipt;
}

/** 做滿幾個月(1/15 到職,4/15 滿 3 個月) */
export function serviceMonths(from: string | null, to: string): number {
  if (!from || to < from) return 0;
  const [a, b] = [from, to].map((d) => d.split("-").map(Number));
  return (b[0] - a[0]) * 12 + b[1] - a[1] - (b[2] < a[2] ? 1 : 0);
}

export type AllowancePerson = {
  id: string;
  office: boolean;
  rank: Rank;
  hiredOn: string | null;
  active: boolean;
  /** 到上個月底近 12 個月的出勤天數 */
  yearDays: number;
};

/** 還有效的申請(簽核中、已核准)。不含正在檢查的這一張 */
export type Claim = {
  applicantId: string;
  key: AllowanceKey;
  eventOn: string;
  friendId: string | null;
  stage: number | null;
};

export type AllowanceFriend = { id: string; hiredOn: string | null; active: boolean };

export type AllowanceResult =
  | { ok: true; amount: number; stage: number | null }
  | {
      ok: false;
      reason: string;
      /** 可以直接告訴員工 */
      tell: boolean;
    };

export function checkAllowance(
  key: AllowanceKey,
  input: {
    person: AllowancePerson;
    /** 申請日 */
    date: string;
    /** 事情發生的日期;null = 還沒填 */
    eventOn: string | null;
    claims: readonly Claim[];
    friend?: AllowanceFriend | null;
  },
  rules: RequestRules,
): AllowanceResult {
  const { person: p, date, eventOn, claims } = input;
  const no = (reason: string, tell = false): AllowanceResult => ({ ok: false, reason, tell });
  const yes = (amount: number, stage: number | null = null): AllowanceResult => ({ ok: true, amount, stage });

  if (!p.active) return no("已離職");
  if (!p.hiredOn) return no("還沒有到職日，請會計到「人員管理」補上");
  const months = serviceMonths(p.hiredOn, date);
  const years = Math.floor(months / 12);
  if (key === "school" && p.rank !== "manager") return no("只提供給主管");
  const need = {
    health: rules.health_years,
    marry: rules.marry_years,
    birth: rules.birth_years,
    trip: rules.trip_years,
    school: rules.school_years,
    sport: 0,
    refer: 0,
  }[key];
  if (years < need) return no(`年資要滿 ${need} 年`);

  const dateProblem =
    eventOn && eventOn > date
      ? no("日期還沒到，要發生之後才能申請", true)
      : eventOn && eventOn < p.hiredOn
        ? no("日期在到職之前", true)
        : null;
  const mine = claims.filter((c) => c.applicantId === p.id && c.key === key);

  if (key === "sport") {
    if (!p.office) return no("只提供給辦公室人員");
    if (dateProblem) return dateProblem;
    if (eventOn && mine.some((c) => c.eventOn.slice(0, 7) === eventOn.slice(0, 7))) {
      return no(`${Number(eventOn.slice(5, 7))} 月的已經申請過，一個月一次`, true);
    }
    return yes(rules.sport_aid);
  }

  // 現場人員要看出勤
  if (!p.office) {
    const span = Math.min(12, Math.max(1, months));
    if (p.yearDays < rules.attend_year_days && p.yearDays / span < rules.attend_month_days) {
      return no(`近一年出勤 ${p.yearDays} 天，要滿 ${rules.attend_year_days} 天，或平均每月 ${rules.attend_month_days} 天`);
    }
  }
  if (dateProblem) return dateProblem;

  const year = (eventOn ?? date).slice(0, 4);
  if ((key === "health" || key === "trip" || key === "school") && mine.some((c) => c.eventOn.slice(0, 4) === year)) {
    return no(`${year} 年已經申請過，一年一次`, true);
  }
  if ((key === "marry" || key === "birth") && eventOn && mine.some((c) => c.eventOn === eventOn)) {
    return no("同一件事已經申請過", true);
  }

  switch (key) {
    case "health":
      return yes(rules.health_aid);
    case "marry":
      return yes(rules.marry_aid);
    case "birth":
      return yes(rules.birth_aid);
    case "trip": {
      if (rules.trip_held_years.includes(Number(year))) return no(`${year} 年公司有辦員工旅遊，不另外發津貼`);
      const lead = p.rank !== "staff" && years >= rules.trip_lead_years;
      return yes(lead ? rules.trip_lead_aid : rules.trip_aid);
    }
    case "school":
      if (Number(date.slice(5, 7)) !== rules.school_month) return no(`每年 ${rules.school_month} 月才能申請`);
      return yes(years >= rules.school_top_years ? rules.school_top_aid : rules.school_aid);
    case "refer":
      return checkRefer(p, input.friend ?? null, date, claims, rules, no, yes);
  }
}

/** 滿 3、6、12 個月各領一次;同一個人只能由一位介紹人領 */
function checkRefer(
  p: AllowancePerson,
  friend: AllowanceFriend | null,
  date: string,
  claims: readonly Claim[],
  rules: RequestRules,
  no: (reason: string, tell?: boolean) => AllowanceResult,
  yes: (amount: number, stage?: number | null) => AllowanceResult,
): AllowanceResult {
  if (!friend) return yes(0);
  if (friend.id === p.id) return no("不能介紹自己", true);
  if (!friend.active) return no("被介紹人已離職");
  if (!friend.hiredOn) return no("被介紹人還沒有到職日，請會計補上", true);
  if (p.hiredOn && friend.hiredOn < p.hiredOn) return no("被介紹人比介紹人早到職");
  const past = claims.filter((c) => c.key === "refer" && c.friendId === friend.id);
  if (past.some((c) => c.applicantId !== p.id)) return no("這個人已經有別人申請介紹獎金", true);
  const amounts = { 3: rules.refer_3, 6: rules.refer_6, 12: rules.refer_12 };
  const stage = REFER_STAGES.find((m) => !past.some((c) => c.stage === m));
  if (!stage) return no("這個人的介紹獎金已經領完", true);
  if (serviceMonths(friend.hiredOn, date) < stage) return no(`被介紹人要做滿 ${stage} 個月`);
  return yes(amounts[stage], stage);
}

/** 給員工看的那一句 */
export function reasonForEmployee(r: Extract<AllowanceResult, { ok: false }>): string {
  return r.tell ? r.reason : NOT_ELIGIBLE;
}
