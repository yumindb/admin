import { addDays } from "@/lib/payroll/schedule";
import type { TrainingRules } from "@/lib/payroll/settings";
import { serviceMonths } from "@/lib/requests/allowance";

/** 證照、公司送訓、員工守則共用的型別與算法(client 也用,不能碰資料庫)。規則是業主定的(2026-12) */

export type CertKind = "cert" | "course" | "health";
export const CERT_KIND_LABEL: Record<CertKind, string> = { cert: "證照", course: "結訓證書", health: "體格檢查報告" };

/** sign 等本人簽約定書 → upload 等上傳 → review 等會計確認 → filed 已歸檔;rejected 會計退回 */
export type CertStatus = "sign" | "upload" | "review" | "filed" | "rejected";
export const CERT_STATUS_LABEL: Record<CertStatus, string> = {
  sign: "待簽約定書",
  upload: "待上傳",
  review: "等會計確認",
  filed: "已歸檔",
  rejected: "退回",
};

export const CERT_NAME_MAX = 60;
export const CERT_NO_MAX = 40;
export const CERT_FILES_MAX = 2;

/** 打名稱時跳出來的建議 */
export const CERT_NAMES = [
  "室內配線乙級技術士",
  "室內配線丙級技術士",
  "自來水管配管乙級技術士",
  "自來水管配管丙級技術士",
  "高空工作車操作人員",
  "營造業職業安全衛生教育訓練",
  "職業安全衛生業務主管",
  "急救人員",
] as const;

export type Cert = {
  id: string;
  employee_id: string;
  name: string;
  /** 誰的 */
  person: string;
  kind: CertKind;
  cert_no: string;
  got_on: string | null;
  exp_on: string | null;
  /** 附了幾個檔案(路徑不送到瀏覽器) */
  files: number;
  status: CertStatus;
  reject_reason: string | null;
  trained: boolean;
  due_on: string | null;
  cost: number;
  bound: boolean;
  years: number;
  agreed_on: string | null;
};

/** 快到期、已過期;null = 沒有期限或還早 */
export function expiryOf(c: Pick<Cert, "status" | "exp_on">, today: string, soonDays: number): "soon" | "expired" | null {
  if (c.status !== "filed" || !c.exp_on) return null;
  if (c.exp_on < today) return "expired";
  return c.exp_on <= addDays(today, soonDays) ? "soon" : null;
}

/* ------------------------------------------------------------------ */
/* 公司出錢進修                                                          */
/* ------------------------------------------------------------------ */

/**
 * pro = 專業進修、考證照,可以約定服務期間;
 * basic = 法定安衛訓練、一般在職訓練,依規定不能約定服務期間、也不能要求繳回費用。
 */
/** 快到期與過期 30 天內的,到期日早的在前。同名的已經換了新的(到期日更晚、沒有期限,或新的等會計確認)不算 */
export function expiringCerts(
  list: readonly { name: string; exp_on: string | null; status: string }[],
  today: string,
  soonDays: number,
): { name: string; exp_on: string }[] {
  return list
    .filter((c): c is { name: string; exp_on: string; status: string } => c.status === "filed" && c.exp_on !== null)
    .filter((c) => c.exp_on <= addDays(today, soonDays) && c.exp_on >= addDays(today, -30))
    .filter((c) => !list.some((x) => x.name === c.name && (x.exp_on === null ? x !== c : x.exp_on > c.exp_on)))
    .map((c) => ({ name: c.name, exp_on: c.exp_on }))
    .sort((a, b) => a.exp_on.localeCompare(b.exp_on));
}

export type TrainingType = "pro" | "basic";
export const TRAINING_TYPES: { key: TrainingType; label: string }[] = [
  { key: "pro", label: "專業進修、考證照" },
  { key: "basic", label: "法定安衛訓練、一般在職訓練" },
];

/** 門檻與年數都填了才能約定服務期間 */
export function trainingReady(r: TrainingRules): boolean {
  return r.train_mid > 0 && r.train_hi > r.train_mid && r.years_hi > 0 && r.years_mid > 0 && r.years_low > 0;
}

/** 公司付這麼多,要約定服務幾年 */
export function trainYears(cost: number, r: TrainingRules): number {
  if (cost <= 0) return 0;
  if (cost >= r.train_hi) return r.years_hi;
  return cost >= r.train_mid ? r.years_mid : r.years_low;
}

/** 離職要繳回多少:費用 × 還沒做滿的月數 ÷ 總月數,從取得證照那天算;還沒取得 = 全額 */
export function trainBack(c: { cost: number; years: number; gotOn: string | null }, leftOn: string): number {
  if (c.cost <= 0 || c.years <= 0) return 0;
  if (!c.gotOn) return c.cost;
  const total = c.years * 12;
  const done = Math.min(total, serviceMonths(c.gotOn, leftOn));
  return Math.round((c.cost * (total - done)) / total);
}

/** 約定服務到哪一天 */
export function serviceUntil(gotOn: string, years: number): string {
  const day = gotOn.slice(4);
  return `${Number(gotOn.slice(0, 4)) + years}${day === "-02-29" ? "-02-28" : day}`;
}

/** 訓練服務約定書 */
export function agreementClauses(c: { cost: number; years: number }): string[] {
  return [
    `公司全額負擔這次進修費用 ${c.cost.toLocaleString("zh-TW")} 元，上課時間給公假。`,
    "取得證照後，證照提供公司使用。",
    `從取得證照那天起，在公司服務滿 ${c.years} 年。`,
    "服務沒滿就自己離職，或因為可歸責於我的原因被終止契約，我同意按還沒做滿的比例繳回進修費用，並同意從最後的薪水扣；不夠扣的另外還給公司。",
    "沒有如期取得證照，我會自己再報名、負擔報名費；離職前還是沒有取得，進修費用全額繳回。",
    "公司資遣，或其他不可歸責於我的原因離職，不用繳回。",
  ];
}

export type TrainRow = { id: string; name: string; back: number };
/** 離職結清裡的進修費用。total 要繳回多少、cut 從薪水扣多少、repaid_on 其餘的哪天還清 */
export type SettledTrain = { total: number; rows: TrainRow[]; cut: number; repaid_on?: string | null };

/* ------------------------------------------------------------------ */
/* 員工守則                                                             */
/* ------------------------------------------------------------------ */

export const HANDBOOK_MAX = 20_000;
export const HANDBOOK_CHANGES_MAX = 300;

export type Handbook = { id: string; version: string; body: string; changes: string };
export type HandbookPart = { title: string | null; items: string[] };

/** 一行一條;# 開頭的是標題,後面重新編號 */
export function handbookParts(body: string): HandbookPart[] {
  const parts: HandbookPart[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) parts.push({ title: line.replace(/^#+\s*/, ""), items: [] });
    else {
      if (parts.length === 0) parts.push({ title: null, items: [] });
      parts[parts.length - 1].items.push(line);
    }
  }
  return parts;
}
