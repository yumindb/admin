import type { EmploymentType } from "@/lib/payroll/pay-profiles";
import { addDays } from "@/lib/payroll/schedule";

/** 線上報到與員工基本資料共用的型別、欄位與檢查(client 也用,不能碰資料庫)。規則是業主定的(2026-12) */

/* ------------------------------------------------------------------ */
/* 報到的進度                                                            */
/* ------------------------------------------------------------------ */

export type OnboardingStatus = "fill" | "returned" | "review" | "approve" | "arrive" | "done" | "no_show";
export const ONBOARDING_STATUS: Record<OnboardingStatus, { label: string; tone: "wait" | "good" | "bad" | "off" }> = {
  fill: { label: "等本人填寫", tone: "wait" },
  returned: { label: "退回，等本人改", tone: "bad" },
  review: { label: "等公司審核", tone: "wait" },
  approve: { label: "等核定", tone: "wait" },
  arrive: { label: "等到職", tone: "good" },
  done: { label: "已到職", tone: "good" },
  no_show: { label: "沒來報到", tone: "off" },
};
/** 本人還在填的階段:連結有效 */
export const isFilling = (s: OnboardingStatus) => s === "fill" || s === "returned";

/** 連結至少給幾天 */
export const LINK_DAYS = 7;
export const LINK_TRIES = 5;
export function linkUntil(planOn: string, today: string): string {
  const least = addDays(today, LINK_DAYS);
  return planOn > least ? planOn : least;
}

/** 貼給新人的訊息 */
export function joinMessage(p: { name: string; company: string; until: string; url: string }): string {
  return `${p.name} 你好，歡迎加入${p.company}。
請在 ${p.until.replaceAll("-", "/")} 前，用手機打開下面的連結，填基本資料、上傳證件和簽名：
${p.url}
打開時要輸入你的手機末 4 碼。請先準備身分證、健保卡或駕照、存摺封面、大頭照，有證照、體格檢查報告也一起準備。`;
}

/** 帳號開好之後貼給新人的 */
export function accountMessage(p: { name: string; username: string; password: string; planOn: string; site: string }): string {
  return `${p.name} 你好，你的系統帳號開好了。
網址：${p.site}
帳號：${p.username}
密碼：${p.password}
${p.planOn.replaceAll("-", "/")} 到職那天，公司確認你到了就可以打卡。第一次登入後，請到「我的帳號」改密碼。`;
}

/** 到職後要辦的:labor 到職當天、health 3 天內、pension 7 天內 */
export const INSURANCE = [
  { key: "labor", label: "勞保、就保、職災保險", days: 0 },
  { key: "health", label: "健保", days: 3 },
  { key: "pension", label: "勞退", days: 7 },
] as const;
export type InsuranceKey = (typeof INSURANCE)[number]["key"];
export type InsuranceDone = Partial<Record<InsuranceKey, string>>;
export function insuranceRows(hiredOn: string, done: InsuranceDone, today: string) {
  return INSURANCE.map((x) => {
    const due = addDays(hiredOn, x.days);
    return { ...x, due, doneOn: done[x.key] ?? null, late: !done[x.key] && due < today };
  });
}

/* ------------------------------------------------------------------ */
/* 本人填的欄位                                                          */
/* ------------------------------------------------------------------ */

/** 一般欄位 */
export const PLAIN_KEYS = [
  "birth", "phone", "tel", "addr", "edu", "work", "osh", "health_ok",
  "c1_name", "c1_phone", "c1_rel", "c2_name", "c2_phone", "c2_rel",
] as const;
export type PlainKey = (typeof PLAIN_KEYS)[number];
/** 加密之後才存的:身分證、薪水帳戶、健康資料 */
export const SECRET_KEYS = ["idno", "bank", "account", "blood", "ill", "ill_note", "injury", "injury_note"] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];
export type FieldKey = PlainKey | SecretKey;

export type Plain = Partial<Record<PlainKey, string>>;
export type Secret = Partial<Record<SecretKey, string>>;
export type Fields = Partial<Record<FieldKey, string>>;
/** 報到時附的其他證照:檔案在 files 的 cert1…cert3 */
export type JoinCert = { name: string; exp: string };
export type JoinForm = Plain & { certs?: JoinCert[] };

export const isSecret = (k: string): k is SecretKey => (SECRET_KEYS as readonly string[]).includes(k);
export const isHealth = (k: string) => ["blood", "ill", "ill_note", "injury", "injury_note"].includes(k);

export const FIELD_LABEL: Record<FieldKey, string> = {
  idno: "身分證號碼",
  birth: "生日",
  phone: "手機",
  tel: "電話",
  addr: "地址",
  edu: "學歷",
  work: "工作經驗",
  blood: "血型",
  ill: "重大疾病",
  ill_note: "病名、固定吃的藥",
  injury: "勞工傷害",
  injury_note: "勞工傷害說明",
  health_ok: "健康資料的同意",
  c1_name: "緊急聯絡人 1",
  c1_phone: "緊急聯絡人 1 電話",
  c1_rel: "緊急聯絡人 1 關係",
  c2_name: "緊急聯絡人 2",
  c2_phone: "緊急聯絡人 2 電話",
  c2_rel: "緊急聯絡人 2 關係",
  osh: "職安卡",
  bank: "銀行和分行",
  account: "薪水帳號",
};
export const FIELD_MAX: Partial<Record<FieldKey, number>> = {
  addr: 120, edu: 60, work: 300, ill_note: 200, injury_note: 200, bank: 60, tel: 20, phone: 15, account: 20,
  c1_name: 40, c2_name: 40, c1_rel: 20, c2_rel: 20, c1_phone: 20, c2_phone: 20,
};

export const BLOODS = ["A", "B", "O", "AB", "不知道"] as const;
export const OSH_OPTIONS = ["沒有", "台灣職安卡", "台北職安卡"] as const;
/** 歸檔時的證照名稱;confirm_detail_edit() 寫的是同一種 */
export const oshCertName = (osh: string) => `${osh}（一般安全衛生訓練 6 小時）`;
export const OSH_CONVERT_URL = "https://oshcard.osha.gov.tw/OSC/front/osCard/newCardSubstitute.action#";
export const HEALTH_CONSENT = "我同意公司為了工地急救和派工安全，蒐集和使用我的血型、疾病資料";

export const FILES = {
  photo: "大頭照",
  id1: "身分證正面",
  id2: "身分證反面",
  id3: "第二證件（健保卡或駕照）",
  book: "存摺封面",
  osh: "職安卡",
  health: "體格檢查報告",
  cert1: "證照 1",
  cert2: "證照 2",
  cert3: "證照 3",
} as const;
export type FileKey = keyof typeof FILES;
export type Files = Partial<Record<FileKey, string>>;
export const isFileKey = (k: string): k is FileKey => Object.hasOwn(FILES, k);
export const REQUIRED_FILES: readonly FileKey[] = ["photo", "id1", "id2", "id3", "book"];
export const CERTS_MAX = 3;
/** 會計留著看的那幾份(證照、職安卡、體檢歸到「證照」) */
export const KEPT_FILES: readonly FileKey[] = ["photo", "id1", "id2", "id3", "book"];

/* ------------------------------------------------------------------ */
/* 檢查:回傳第一個要改的地方,沒有 = null                                    */
/* ------------------------------------------------------------------ */

const LETTERS = "ABCDEFGHJKLMNPQRSTUVXYWZIO";
/** 身分證、居留證統一證號:格式加檢查碼(舊式居留證第二碼是英文,只看格式) */
export function idnoOk(v: string): boolean {
  if (/^[A-Z][A-D]\d{8}$/.test(v)) return true;
  if (!/^[A-Z][1289]\d{8}$/.test(v)) return false;
  const n = LETTERS.indexOf(v[0]) + 10;
  const digits = [Math.floor(n / 10), n % 10, ...v.slice(1).split("").map(Number)];
  return digits.reduce((sum, d, i) => sum + d * (i === 0 || i === 10 ? 1 : 10 - i), 0) % 10 === 0;
}

const phoneOk = (v: string) => /^[0-9+()#\- ]{7,20}$/.test(v);

/** 去掉空白、統一大小寫;伺服器存之前、client 比對之前都先過這裡 */
export function cleanField(k: FieldKey, raw: string): string {
  // 號碼類:全形換半形;寫字的欄位照本人打的(標點不動)
  const half = raw.normalize("NFKC").trim();
  if (k === "idno") return half.replace(/\s/g, "").toUpperCase();
  if (k === "phone" || k === "account") return half.replace(/[\s-]/g, "");
  if (k === "tel" || k === "c1_phone" || k === "c2_phone") return half.slice(0, FIELD_MAX[k] ?? 60);
  return raw.trim().slice(0, FIELD_MAX[k] ?? 60);
}

/** 沒有「有」的時候,說明就不留 */
export function tidy<T extends Fields>(v: T): T {
  const out = { ...v };
  if (out.ill !== undefined && out.ill !== "有") out.ill_note = "";
  if (out.injury !== undefined && out.injury !== "有") out.injury_note = "";
  return out;
}

export function checkBasic(v: Fields, today: string): string | null {
  if (!idnoOk(v.idno ?? "")) return "身分證號碼不對，請再看一次";
  const birth = v.birth ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birth) || Number.isNaN(Date.parse(birth))) return "要填生日";
  if (birth < "1930-01-01" || birth > addDays(today, -15 * 365)) return "生日不對，請再看一次";
  if (!/^09\d{8}$/.test(v.phone ?? "")) return "手機要填 09 開頭的 10 個數字";
  if (v.tel && !phoneOk(v.tel)) return "電話不對，請再看一次";
  if (!v.addr) return "要填地址";
  return v.edu ? null : "要填學歷";
}

export function checkContacts(v: Fields): string | null {
  if (!v.c1_name || !v.c1_phone || !v.c1_rel) return "緊急聯絡人 1 的姓名、電話、關係都要填";
  if (!phoneOk(v.c1_phone)) return "緊急聯絡人 1 的電話不對，請再看一次";
  const two = [v.c2_name, v.c2_phone, v.c2_rel].filter(Boolean).length;
  if (two > 0 && two < 3) return "緊急聯絡人 2 的姓名、電話、關係要填完整，或全部空白";
  return v.c2_phone && !phoneOk(v.c2_phone) ? "緊急聯絡人 2 的電話不對，請再看一次" : null;
}

export function checkHealth(v: Fields): string | null {
  if (!(BLOODS as readonly string[]).includes(v.blood ?? "")) return "要選血型，不知道就選「不知道」";
  if (v.ill !== "無" && v.ill !== "有") return "要選有沒有重大疾病";
  if (v.ill === "有" && !v.ill_note) return "要寫病名和固定吃的藥，急救時才知道";
  if (v.injury === "有" && !v.injury_note) return "勞工傷害選了「有」，要簡單說明";
  return v.health_ok ? null : "要勾同意，才能留血型和疾病資料";
}

export function checkBank(v: Fields): string | null {
  if (!v.bank) return "要填銀行和分行";
  return /^\d{6,16}$/.test(v.account ?? "") ? null : "帳號要是 6 到 16 個數字";
}

export function checkOsh(v: Fields, files: Partial<Record<string, unknown>>): string | null {
  if (!(OSH_OPTIONS as readonly string[]).includes(v.osh ?? "")) return "要選有沒有職安卡";
  return v.osh !== "沒有" && !files.osh ? `要附${v.osh}的照片` : null;
}

export function checkCerts(certs: readonly JoinCert[], files: Partial<Record<string, unknown>>): string | null {
  for (let i = 0; i < CERTS_MAX; i++) {
    const c = certs[i] ?? { name: "", exp: "" };
    const file = Boolean(files[`cert${i + 1}`]);
    if (file && !c.name) return `證照 ${i + 1} 要寫名稱`;
    if (!file && c.name) return `證照 ${i + 1} 還沒附照片`;
  }
  return null;
}

/** 報到分四步。回傳那一步還差什麼 */
export const JOIN_STEPS = ["基本資料", "健康與聯絡人", "證件與帳戶", "看文件、簽名"] as const;
export function checkStep(step: number, v: Fields, certs: readonly JoinCert[], files: Partial<Record<string, unknown>>, today: string): string | null {
  if (step === 0) return checkBasic(v, today);
  if (step === 1) return checkHealth(v) ?? checkContacts(v);
  if (step === 2) {
    const miss = REQUIRED_FILES.find((k) => !files[k]);
    return checkBank(v) ?? (miss ? `還沒附${FILES[miss]}` : null) ?? checkOsh(v, files) ?? checkCerts(certs, files);
  }
  return null;
}
/** 每一步要存哪幾欄 */
export const STEP_KEYS: readonly (readonly FieldKey[])[] = [
  ["idno", "birth", "phone", "tel", "addr", "edu", "work"],
  ["blood", "ill", "ill_note", "injury", "injury_note", "health_ok", "c1_name", "c1_phone", "c1_rel", "c2_name", "c2_phone", "c2_rel"],
  ["bank", "account", "osh"],
];

/** 本人之後可以自己改的;身分證、生日、學歷只有第一次能填,姓名要拿證件找會計 */
export const EDIT_KEYS: readonly FieldKey[] = [
  "phone", "tel", "addr", "c1_name", "c1_phone", "c1_rel", "c2_name", "c2_phone", "c2_rel",
  "blood", "ill", "ill_note", "osh", "bank", "account",
];
export const FIRST_KEYS: readonly FieldKey[] = ["idno", "birth", "edu"];

/** 只留有改的 */
export function changedFields(now: Fields, next: Fields, keys: readonly FieldKey[]): Fields {
  return Object.fromEntries(keys.filter((k) => (next[k] ?? "") !== (now[k] ?? "")).map((k) => [k, next[k] ?? ""])) as Fields;
}

/** 本人送的更新可不可以收。now = 現在的資料,files = 這次新附的 */
export function checkEdit(now: Fields, next: Fields, diff: Fields, files: { book?: unknown; osh?: unknown }, first: boolean, today: string, anyFile = Boolean(files.book || files.osh)): string | null {
  if (Object.keys(diff).filter((k) => k !== "health_ok").length === 0 && !anyFile) return "沒有改到東西";
  const problem = first
    ? checkBasic(next, today)
    : /^09\d{8}$/.test(next.phone ?? "")
      ? next.tel && !phoneOk(next.tel) ? "電話不對，請再看一次" : null
      : "手機要填 09 開頭的 10 個數字";
  if (problem) return problem;
  const healthChanged = Object.keys(diff).some((k) => isHealth(k));
  const bad = checkContacts(next) ?? checkHealth({ ...next, health_ok: healthChanged ? next.health_ok : "1" }) ?? checkBank(next);
  if (bad) return bad;
  if ((diff.bank !== undefined || diff.account !== undefined) && !files.book) return "改薪水帳戶，要附新的存摺封面";
  if (!(OSH_OPTIONS as readonly string[]).includes(next.osh ?? "")) return "要選有沒有職安卡";
  return diff.osh !== undefined && next.osh !== "沒有" && !files.osh ? `要附${next.osh}的照片` : null;
}

/** 只露最後幾碼 */
export function maskTail(v: string | undefined, keep = 4): string {
  if (!v) return "";
  return v.length <= keep ? v : `••••${v.slice(-keep)}`;
}

/* ------------------------------------------------------------------ */
/* 報到要看完、簽名的文件                                                  */
/* ------------------------------------------------------------------ */

export type HrDocKind = "contract_daily" | "contract_monthly" | "job" | "privacy";
export type DocKind = HrDocKind | "handbook";
export const DOC_LABEL: Record<DocKind, string> = {
  contract_daily: "日薪人員勞動契約",
  contract_monthly: "勞動契約",
  handbook: "員工守則",
  job: "職務說明書",
  privacy: "個人資料同意書",
};
export const HR_DOC_KINDS: readonly HrDocKind[] = ["contract_daily", "contract_monthly", "job", "privacy"];
export const isDocKind = (k: string): k is DocKind => Object.hasOwn(DOC_LABEL, k);
export const isHrDocKind = (k: string): k is HrDocKind => k !== "handbook" && isDocKind(k);

export function docsFor(type: EmploymentType): DocKind[] {
  return [type === "daily" ? "contract_daily" : "contract_monthly", "handbook", "job", "privacy"];
}

/** 簽過的那一份:哪一版、什麼時候看完、什麼時候打勾同意 */
export type SignedDoc = { kind: DocKind; id: string; version: string; read_at: string; checked_at?: string };

export const DOC_MAX = 20_000;
export const DOC_BLANKS = ["{公司}", "{姓名}", "{單位}", "{職稱}"] as const;
export function fillDoc(body: string, p: { company: string; name: string; unit: string; title: string }): string {
  return body.replaceAll("{公司}", p.company).replaceAll("{姓名}", p.name).replaceAll("{單位}", p.unit).replaceAll("{職稱}", p.title);
}
