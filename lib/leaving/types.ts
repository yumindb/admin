import { addDays } from "@/lib/payroll/schedule";
import { serviceMonths } from "@/lib/requests/allowance";
import type { RequestStep } from "@/lib/requests/types";
import type { SettledTrain } from "@/lib/certs/rules";

/** 離職共用的型別、選項與算法(client 也用,不能碰資料庫)。規則是業主定的(2026-12) */

export type LeavingKind = "apply" | "fire";
export type LeavingStatus = "open" | "left" | "withdrawn";

export const LEAVING_STATUS_LABEL: Record<LeavingStatus, string> = {
  open: "交接中",
  left: "已離職",
  withdrawn: "已撤回",
};

/** 員工看到的說明,就這一句 */
export const LEAVING_RULE = "離職要依預告期提前提出，並在最後上班日前完成移交。";

/** 交接中不能再送預支、津貼 */
export const LEAVING_NO_REQUEST = "離職交接中，不能再申請";

export const LEAVING_REASONS = ["環境（氣氛）不佳", "志趣不合", "健康原因", "結婚、生育", "出國、服役", "其他"] as const;
export const LEAVING_NOTE_MAX = 300;
export const LEAVING_JOB_MAX = 60;

/** 各單位移交,跟紙本一樣四格 */
export const LEAVING_UNITS = ["機電工程處", "營建及裝修工程處", "營業處", "管理處"] as const;
export type LeavingUnit = (typeof LEAVING_UNITS)[number];

export type Handover = {
  /** 這個單位不用移交 */
  skip?: boolean;
  items?: string;
  note?: string;
  /** 未清物折合多少錢 */
  debt?: number;
  /** 接收人、主管(姓名) */
  receiver?: string;
  boss?: string;
};
export type Handovers = Partial<Record<LeavingUnit, Handover>>;

/** 要人去辦、辦完打勾的事。薪水、特休、補休、預支由系統結清,不在這裡 */
export const LEAVING_TASKS = [
  { key: "ins", label: "離職當天退保" },
  { key: "slip", label: "最後一張薪資單給本人" },
  { key: "cert", label: "服務證明書" },
] as const;
export type LeavingTask = (typeof LEAVING_TASKS)[number]["key"];
/** 辦好的日期 */
export type LeavingTasks = Partial<Record<LeavingTask, string>>;

export function handoverDone(h: Handover | undefined): boolean {
  return Boolean(h && (h.skip || (h.receiver && h.boss)));
}

export function totalDebt(hand: Handovers): number {
  return LEAVING_UNITS.reduce((t, u) => t + (hand[u]?.debt ?? 0), 0);
}

/** 移交 4 格 + 要辦的 3 件,做完幾件 */
export function leavingProgress(hand: Handovers, tasks: LeavingTasks): { done: number; all: number } {
  return {
    done: LEAVING_UNITS.filter((u) => handoverDone(hand[u])).length + LEAVING_TASKS.filter((t) => tasks[t.key]).length,
    all: LEAVING_UNITS.length + LEAVING_TASKS.length,
  };
}

/** 照年資要幾天前提出(勞基法 15、16 條);沒有到職日 → null */
export function noticeDays(hiredOn: string | null, appliedOn: string): number | null {
  if (!hiredOn) return null;
  const months = serviceMonths(hiredOn, appliedOn);
  if (months < 3) return 0;
  if (months < 12) return 10;
  return months < 36 ? 20 : 30;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/** 員工填的有沒有問題;null = 可以送 */
export function leavingProblem(input: {
  appliedOn: string;
  planOn: string;
  reason: string;
  note: string;
}): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.planOn)) return "要選最後上班日";
  if (input.planOn < input.appliedOn) return "最後上班日不能早於今天";
  if (input.planOn > addDays(input.appliedOn, 365)) return "最後上班日離現在超過一年，請再確認";
  if (!(LEAVING_REASONS as readonly string[]).includes(input.reason)) return "要選離職原因";
  if (input.reason === "其他" && !input.note.trim()) return "選「其他」要寫說明";
  if (input.note.trim().length > LEAVING_NOTE_MAX) return `說明最多 ${LEAVING_NOTE_MAX} 個字`;
  return null;
}

/* ------------------------------------------------------------------ */
/* 曠職列為離職(勞基法 12 條 1 項 6 款)                                      */
/* ------------------------------------------------------------------ */

export const FIRE_REASONS = [
  "連續曠職滿 3 個工作日",
  "一個月內曠職滿 6 日",
  "本人表示不做了，沒有填離職單",
  "其他",
] as const;
export const FIRE_HOW = ["LINE", "簡訊", "電話", "存證信函", "當面"] as const;
/** 知道之後幾天內要處理,超過就不能用曠職當理由 */
export const FIRE_WITHIN_DAYS = 30;

export type FireInfo = { days: string[]; how: string };

/** 一個人的曠職:登記過的(近 30 天)、到了可以列為離職的那幾天、之後還沒登記的上班日 */
export type AwolDays = { dates: string[]; hit: { dates: string[] } | null; blank: string[] };

/** 列為離職時算曠職的日子:登記過的,加上之後到通知那天還沒登記的上班日 */
export function fireDays(p: AwolDays, on: string): string[] {
  return [...new Set([...(p.hit?.dates ?? []), ...p.dates, ...p.blank])].filter((d) => d <= on).sort();
}

const md = (d: string) => `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;

/** 通知本人的訊息(可以改了再複製) */
export function fireMessage(p: {
  name: string;
  company: string | null;
  days: readonly string[];
  reason: string;
  on: string;
  today: string;
}): string {
  const from = p.on === p.today ? "今天" : ` ${md(p.on)}`;
  const why = p.reason.includes("曠職")
    ? `你從 ${md(p.days[0])}起沒有請假、也沒有通知就沒來上班，已經曠職 ${p.days.length} 天。公司依勞動基準法第 12 條第 1 項第 6 款，自${from}起終止勞動契約。`
    : `公司把你的離職日記為${from}。`;
  return `${p.name} 你好，${why}薪水會照規定結清，匯到你的薪水帳戶。公司的工具、證件請交還管理處。${p.company ?? ""}`;
}

/* ------------------------------------------------------------------ */

export type SettledLeaving = {
  /** 結清的錢算進哪個月的薪水 */
  month: string;
  on: string;
  /** 沒有到職日 → null(算不出來) */
  annual_days: number | null;
  annual: number;
  comp_hours: number;
  comp: number;
  cuts?: { month: string; amount: number; days: number }[];
  advances: { id: string; amount: number }[];
  /** 公司出錢進修要繳回的;沒有就沒有這一格 */
  train?: SettledTrain | null;
};

export type Leaving = {
  id: string;
  form_no: string;
  kind: LeavingKind;
  employee_id: string;
  name: string;
  status: LeavingStatus;
  step: RequestStep | null;
  applied_on: string;
  plan_on: string;
  last_on: string;
  job: string;
  reason: string;
  note: string | null;
  signature_path: string | null;
  need_days: number | null;
  entered_by: string | null;
  hand: Handovers;
  tasks: LeavingTasks;
  debt_ok_on: string | null;
  debt_item_id: string | null;
  fire: FireInfo | null;
  settled: SettledLeaving | null;
  /** 公司的原因離職,進修費用不用繳回 */
  train_waived: boolean;
  created_at: string;
};

/** 預告期夠不夠。算不出來 → null */
export function noticeCheck(l: Pick<Leaving, "need_days" | "applied_on" | "plan_on">): { need: number; given: number; short: number } | null {
  if (l.need_days === null) return null;
  const given = daysBetween(l.applied_on, l.plan_on);
  return { need: l.need_days, given, short: Math.max(0, l.need_days - given) };
}
