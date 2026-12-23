import { USERNAME_PATTERN } from "@/lib/auth/username";
import type { JobRole } from "@/lib/staff/employees";

/**
 * 一次建多個人的帳號(/accounts/bulk)— 看懂貼上的名單、認出已經有的人、配帳號。純函式,畫面與 server action 共用。
 * 誰可以建哪種角色照 lib/staff/manage-rules.ts;這裡只收現場人員、工地主任、辦公室助理,
 * 核定人與審閱人要回帳號管理一個一個建。
 */

/** 一次送幾個人給伺服器(建一個帳號約半秒,分批才看得到進度、也不會逾時) */
export const BULK_CHUNK = 4;
export const BULK_MAX = 60;

export type PersonDraft = {
  name: string;
  role: JobRole;
  phone: string;
  /** 空的 = 讓系統配 */
  username: string;
};

/** 整個詞就是職務才算 — 「○○主任」可能是人家的稱呼,不能把整行的名字吃掉 */
const ROLE_WORDS: [RegExp, JobRole][] = [
  [/^(工地|現場)?主任$/, "site_supervisor"],
  [/^(辦公室|會計|行政|工務)?助理$|^辦公室(人員)?$|^會計(人員)?$|^行政(人員)?$|^內勤$/, "office_staff"],
  [/^現場(人員|助理|師傅)?$|^工人$|^(水電)?師傅$|^工班$|^外勤$/, "field_assistant"],
];
const roleOf = (t: string) => ROLE_WORDS.find(([re]) => re.test(t))?.[1] ?? null;

const CJK = /[㐀-鿿豈-﫿]/;
const digitsOf = (s: string) => s.replace(/\D/g, "");
const isPhone = (s: string) => /^[+\d()-]+$/.test(s) && digitsOf(s).length >= 8;

/**
 * 貼上的文字 → 一行一個人。Excel 複製過來(Tab)、逗號、頓號、空白隔開都可以,順序不拘;
 * 沒寫職務的當現場人員。前面的編號、表頭會略過。
 */
export function parsePeople(text: string): PersonDraft[] {
  const out: PersonDraft[] = [];
  for (const raw of text.normalize("NFKC").split(/\r?\n/)) {
    const tokens = raw
      .replace(/^\s*\d{1,3}\s*[.、)]\s*/, "")
      .split(/[\s,、;|/]+/)
      .filter((t) => t && !/^\d{1,3}$/.test(t));
    if (tokens.length === 0 || tokens.some((t) => t === "姓名")) continue;
    let role: JobRole | null = null;
    let phone = "";
    let username = "";
    const rest: string[] = [];
    const chinese = tokens.some((t) => CJK.test(t) && !roleOf(t));
    for (const t of tokens) {
      const word = roleOf(t);
      if (isPhone(t)) phone ||= t;
      else if (word && !role) role = word;
      else if (chinese && USERNAME_PATTERN.test(t.toLowerCase())) username ||= t.toLowerCase();
      else rest.push(t);
    }
    if (rest.length === 0) continue;
    // 「王 小明」中間有空白;英文名字整串都是
    const name = !chinese ? rest.join(" ") : rest[0].length === 1 && rest[1] ? rest[0] + rest[1] : rest[0];
    out.push({ name, role: role ?? "field_assistant", phone, username });
  }
  return out;
}

/** 比對同一個人用:全形半形、空白、大小寫不算差別 */
export function nameKey(name: string): string {
  return name.normalize("NFKC").replace(/\s/g, "").toLowerCase();
}

export type KnownAccount = { name: string; phone: string | null; username: string | null; active: boolean };
/** 名冊上還沒有帳號的員工 */
export type KnownEmployee = { id: string; name: string; phone: string | null; active: boolean };

export type Match =
  /** 沒看過的人:建帳號、加進員工名冊 */
  | { kind: "new" }
  /** 員工名冊裡有、還沒有帳號:帳號直接連到這位員工 */
  | { kind: "employee"; id: string }
  /** 以下都不建,除非使用者說不是同一個人 */
  | { kind: "account"; username: string | null; active: boolean }
  | { kind: "left" }
  | { kind: "many" }
  | { kind: "repeat" };

const samePerson = (a: { name: string; phone?: string | null }, b: { name: string; phone: string | null }) => {
  const pa = digitsOf(a.phone ?? "");
  return nameKey(a.name) === nameKey(b.name) || (pa.length >= 8 && pa === digitsOf(b.phone ?? ""));
};

/** 這個人是不是已經在系統裡了。earlier = 名單上排在他前面的人 */
export function matchPerson(
  person: { name: string; phone?: string | null },
  accounts: readonly KnownAccount[],
  employees: readonly KnownEmployee[],
  earlier: readonly { name: string; phone: string | null }[] = [],
): Match {
  // 有好幾個同名帳號時先看還在用的那個
  const hits = accounts.filter((a) => samePerson(person, a));
  const account = hits.find((a) => a.active) ?? hits[0];
  if (account) return { kind: "account", username: account.username, active: account.active };
  if (earlier.some((e) => samePerson(person, e))) return { kind: "repeat" };
  const staff = employees.filter((e) => samePerson(person, e));
  const working = staff.filter((e) => e.active);
  if (working.length > 1) return { kind: "many" };
  if (working.length === 1) return { kind: "employee", id: working[0].id };
  return staff.length > 0 ? { kind: "left" } : { kind: "new" };
}

/**
 * 沒填帳號的人配一個:有電話用電話號碼(自己記得住),沒有就 ym01、ym02…往下找沒人用的。
 * 自己填的照他填的。
 */
export function assignUsernames(
  people: readonly { username: string; phone: string }[],
  taken: readonly string[],
): string[] {
  const used = new Set([...taken, ...people.map((p) => p.username.trim().toLowerCase()).filter(Boolean)]);
  let n = 1;
  return people.map((p) => {
    const own = p.username.trim().toLowerCase();
    if (own) return own;
    const phone = digitsOf(p.phone);
    if (phone.length >= 8 && phone.length <= 30 && !used.has(phone)) {
      used.add(phone);
      return phone;
    }
    let next: string;
    do next = `ym${String(n++).padStart(2, "0")}`;
    while (used.has(next));
    used.add(next);
    return next;
  });
}

/** 初始密碼:每個人不同的 8 位數字(手機好輸入;登入頁有錯誤次數限制) */
export function newPassword(): string {
  const n = new Uint32Array(8);
  crypto.getRandomValues(n);
  return Array.from(n, (v) => String(v % 10)).join("");
}
