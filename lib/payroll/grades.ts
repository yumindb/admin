import type { EmploymentType } from "./pay-profiles";
import type { GradeRules } from "./settings";

/**
 * 日薪人員的職等與級距(migration-2.67,業主定的規則)— 純函式。
 *
 *   八個職等各 3 級,從第一級起薪往上,每級差一樣多 → 24 級。
 *   職等由協理提出、核定人核定,**跟薪水不綁死**:薪水對應的職等只是參考。
 *   起薪、級差、幾個月提醒一次存在 `payroll.grades`(程式公開,預設 0 = 還沒設定)。
 */
export const GRADES = [
  { no: 1, title: "見習技術員", alias: "學徒" },
  { no: 2, title: "助理技術員", alias: "小工" },
  { no: 3, title: "初級技術員", alias: "半技工" },
  { no: 4, title: "技術員", alias: "師傅" },
  { no: 5, title: "高級技術員", alias: "熟手師傅" },
  { no: 6, title: "資深技術員", alias: "老師傅" },
  { no: 7, title: "主任技術員", alias: "大師傅" },
  { no: 8, title: "首席技術員", alias: "總師傅" },
] as const;
export const LEVELS = 3;
export const GRADE_REASON_MAX = 100;

export function gradeName(no: number | null): string {
  const g = GRADES.find((x) => x.no === no);
  return g ? `T${g.no} ${g.title}` : "還沒核定";
}

export type Rung = { grade: number; level: number; amount: number };

/** 24 級;起薪或級差還沒設定 = 空的 */
export function payLadder(rules: GradeRules): Rung[] {
  if (!(rules.base > 0) || !(rules.step > 0)) return [];
  return GRADES.flatMap((g, i) =>
    Array.from({ length: LEVELS }, (_, k) => ({
      grade: g.no,
      level: k + 1,
      amount: rules.base + (i * LEVELS + k) * rules.step,
    })),
  );
}

export type PayGrade = {
  /** 低於第一級 = null */
  grade: number | null;
  level: number;
  /** 剛好在某一級上 */
  on: boolean;
  text: string;
  /** 往上一級;已經最高 = null */
  next: Rung | null;
};

/** 日薪落在哪一級;級距還沒設定 = null */
export function payGrade(amount: number, rules: GradeRules): PayGrade | null {
  const ladder = payLadder(rules);
  if (ladder.length === 0) return null;
  const i = ladder.findLastIndex((r) => r.amount <= amount);
  if (i < 0) return { grade: null, level: 0, on: false, text: "低於第一級", next: ladder[0] };
  const r = ladder[i];
  const on = r.amount === amount;
  const next = ladder[i + 1] ?? null;
  return {
    grade: r.grade,
    level: r.level,
    on,
    text: `${gradeName(r.grade)} ${r.level} 級${on ? "" : next ? "（不在級距上）" : "（超過最高級）"}`,
    next,
  };
}

/** 從這一天起滿 n 個月是哪一天(月底對月底) */
export function monthsAfter(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

export type GradeChange = {
  id: string;
  employee_id: string;
  from: number | null;
  to: number;
  reason: string;
  status: "pending" | "approved" | "rejected";
  proposedBy: string | null;
  proposedOn: string;
  decidedBy: string | null;
  decidedOn: string | null;
};

/** 一個人的紀錄(由新到舊)→ 現在的職等、正在等核定的那一案 */
export function gradeState(list: readonly GradeChange[]): { grade: number | null; since: string | null; pending: GradeChange | null } {
  const now = list.find((g) => g.status === "approved");
  return { grade: now?.to ?? null, since: now?.decidedOn ?? null, pending: list.find((g) => g.status === "pending") ?? null };
}

const slash = (d: string) => d.replaceAll("-", "/");

/** 給本人的通知。announce = 升等,公司群組可以貼同一段;調降、第一次核定只跟本人講 */
export function gradeNotice(name: string, from: number | null, to: number, on: string): { text: string; announce: boolean } {
  if (from !== null && to > from) {
    return {
      text: `【人事公告】恭喜 ${name} 因表現優異，自 ${slash(on)} 起升任 ${gradeName(to)}，感謝這段時間的努力，請大家給予鼓勵。`,
      announce: true,
    };
  }
  return {
    text: `${name}，你的職等自 ${slash(on)} 起${from === null ? "核定為" : `由 ${gradeName(from)} 調整為`} ${gradeName(to)}。有問題請找主管。`,
    announce: false,
  };
}

type Pay = { employment_type: EmploymentType; amount: number };
const TYPE: Record<EmploymentType, string> = { daily: "日薪", monthly: "月薪" };

/** 調薪給本人的通知(不公告) */
export function payNotice(name: string, from: Pay, to: Pay, on: string): string {
  const same = from.employment_type === to.employment_type;
  const raised = same && to.amount > from.amount;
  const money = `${to.amount.toLocaleString("zh-TW")} 元`;
  return `${raised ? "恭喜 " : ""}${name}，你的${same ? `${TYPE[to.employment_type]}自 ${slash(on)} 起調整為 ${money}` : `薪水自 ${slash(on)} 起改為${TYPE[to.employment_type]} ${money}`}。薪資是個人資料，請不要跟別人討論。有問題請找主管。`;
}
