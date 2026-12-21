/**
 * 財務系統接上站內資料(2026-12-21):員工名單、出勤登記、案件。純函式,沒有資料庫。
 *
 * Phil 的程式從幾份「文件」讀這些東西(原本靠人手動維護或匯入 Excel):
 *
 *   settings/accounts   帳戶清單。類型「代墊」的就是員工(誰先墊錢、撥款給誰的選單)
 *   settings/staff      辦公室員工的姓名(月薪制,不算案場工數);沒列的算現場員工
 *   work/<民國年>-<月>   一個月的出勤:哪一天、誰、去哪些案場、幾天、加班幾小時
 *   app.js 開頭的 SITES  案場清單(寫死在他的程式裡)
 *
 * 做法是**讀的時候併進去、寫的時候拿掉**:資料庫裡存的還是只有財務這邊自己加的東西,
 * 站內的名單不會被抄一份進去 — 人員管理改了名字、有人離職、補了點名,下次開財務系統就是新的。
 *
 *   員工     在職的員工都出現在「代墊」名單;財務這邊自己加的帳戶(銀行、信用卡、不在名冊上的人)照舊
 *   員工類型 照人員管理的職務:工地主任、現場人員 = 現場,其餘 = 辦公室(跟出勤登記的分組同一條規則)。
 *            名冊上的人在財務這邊改不了(改了下次還是照名冊);不在名冊上的名字(舊 Excel 裡的)照他存的
 *   出勤     出勤登記點過名的日子用出勤登記的;沒點過名的日子留著他匯入的月工作表。以「天」為單位,不會重複算
 *   案場     案件總覽的案件,送出 app.js 的時候換掉那兩行;他的檔案本身沒有改
 *
 * 沒接的:廠商(站內沒有廠商主檔)、公司抬頭與統編(寫死在他的程式裡)、每工單價與薪資(金額,要薪資權限)。
 */

export type SiteEmployee = {
  name: string;
  /** 在職 */
  active: boolean;
  /** 辦公室人員(rosterGroupOf(role) === "office") */
  office: boolean;
};

export type SiteAttendance = {
  /** YYYY-MM-DD */
  date: string;
  name: string;
  /** 1 / 0.5 / 0(0 = 點了名、記沒來) */
  days: number;
  otHours: number;
  /** 去了哪些地方:對得到案件的是案件名稱,其餘是會計打的字 */
  sites: string[];
};

export type SiteData = { employees: SiteEmployee[]; attendance: SiteAttendance[] };

type Doc = Record<string, unknown>;

export const ACCOUNTS_PATH = "settings/accounts";
export const STAFF_PATH = "settings/staff";
const WORK_PREFIX = "work/";
/** 他的帳戶類型裡代表「員工」的那一種 */
export const ADVANCE_TYPE = "代墊";
/** 個案成本頁「出勤資料來源：…」會顯示這個 */
export const WORK_SOURCE = "出勤登記（裕民系統）";
const WORK_SOURCE_FALLBACK = "月工作表";

export type LinkedKind = "accounts" | "staff" | "work";

export function linkedKindOf(path: string): LinkedKind | null {
  if (path === ACCOUNTS_PATH) return "accounts";
  if (path === STAFF_PATH) return "staff";
  if (path.startsWith(WORK_PREFIX) && /^\d{2,3}-\d{2}$/.test(path.slice(WORK_PREFIX.length))) return "work";
  return null;
}

const byName = (a: string, b: string) => a.localeCompare(b, "zh-Hant");

/** "2026-10-03" → "115-10"(他的月工作表文件 id) */
export function workDocId(date: string): string {
  return `${Number(date.slice(0, 4)) - 1911}-${date.slice(5, 7)}`;
}

/** "2026-10-03" → "115/10/3"(跟他匯入 Excel 時寫的日期同一個樣子) */
export function rocDate(date: string): string {
  return `${Number(date.slice(0, 4)) - 1911}/${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

/** 他的資料裡的日期可能有補零、後面帶時間:整理成跟 rocDate 一樣再比 */
function normalizeRocDate(raw: unknown): string {
  const m = /^(\d{2,3})\/(\d{1,2})\/(\d{1,2})$/.exec(String(raw ?? "").trim().split(" ")[0]);
  return m ? `${Number(m[1])}/${Number(m[2])}/${Number(m[3])}` : "";
}

/**
 * 他把一天去的多個案場寫成「大園.北投」,用 . ． 、 , ， / 切開。
 * 案場名稱自己帶這些符號的話會被切成兩個,所以換成空白(人數才不會算錯;名稱對不上可以在他的「案場名稱對照」補)。
 */
function siteToken(name: string): string {
  return name.replace(/[.．、,，/]/g, " ").replace(/\s+/g, " ").trim();
}

function listOf(doc: Doc | null, key: string): unknown[] {
  const v = doc?.[key];
  return Array.isArray(v) ? v : [];
}

/* ---------- 員工 → 代墊名單 ---------- */

export function linkAccounts(stored: Doc | null, site: SiteData): Doc | null {
  const list = listOf(stored, "list");
  const have = new Set(list.map((a) => String((a as { n?: unknown } | null)?.n ?? "")));
  const extra = [...new Set(site.employees.filter((e) => e.active && e.name && !have.has(e.name)).map((e) => e.name))]
    .sort(byName)
    .map((n) => ({ n, t: ADVANCE_TYPE, co: "" }));
  if (extra.length === 0) return stored;
  return { ...(stored ?? {}), list: [...list, ...extra] };
}

/** 存檔前把名冊帶進來的那些拿掉(他的程式是整份清單寫回來的) */
export function unlinkAccounts(data: Doc, site: SiteData): Doc {
  if (!Array.isArray(data.list)) return data;
  const names = new Set(site.employees.filter((e) => e.active).map((e) => e.name));
  return {
    ...data,
    list: data.list.filter((a) => {
      const row = (a ?? {}) as { n?: unknown; t?: unknown; co?: unknown };
      return !(row.t === ADVANCE_TYPE && names.has(String(row.n ?? "")) && !row.co);
    }),
  };
}

/* ---------- 職務 → 辦公室員工 ---------- */

export function linkStaff(stored: Doc | null, site: SiteData): Doc | null {
  const known = new Set(site.employees.map((e) => e.name));
  const office = new Set(site.employees.filter((e) => e.office && e.name).map((e) => e.name));
  if (known.size === 0) return stored;
  // 名冊上的人照名冊;他存的名單只留名冊上沒有的名字
  const kept = listOf(stored, "office").map(String).filter((n) => !known.has(n));
  if (!stored && office.size === 0) return null;
  return { ...(stored ?? {}), office: [...kept, ...[...office].sort(byName)] };
}

export function unlinkStaff(data: Doc, site: SiteData): Doc {
  if (!Array.isArray(data.office)) return data;
  const known = new Set(site.employees.map((e) => e.name));
  return { ...data, office: data.office.map(String).filter((n) => !known.has(n)) };
}

/* ---------- 出勤登記 → 月工作表 ---------- */

export function linkWork(docId: string, stored: Doc | null, site: SiteData): Doc | null {
  const mine = site.attendance.filter((a) => workDocId(a.date) === docId);
  if (mine.length === 0) return stored;
  // 點過名的日子(記「沒來」也算點過)
  const covered = new Set(mine.map((a) => rocDate(a.date)));
  const kept = listOf(stored, "rows").filter(
    (r) => !covered.has(normalizeRocDate((r as { d?: unknown } | null)?.d)),
  );
  const rows = mine
    .map((a) => ({ a, s: a.sites.map(siteToken).filter(Boolean).join(".") }))
    // 跟他匯入時同一條規則:有案場、而且有出工或加班才算一筆
    .filter(({ a, s }) => s && (a.days > 0 || a.otHours > 0))
    .sort((x, y) => (x.a.date < y.a.date ? -1 : x.a.date > y.a.date ? 1 : byName(x.a.name, y.a.name)))
    .map(({ a, s }) => ({ d: rocDate(a.date), w: a.name, s, g: a.days, o: a.otHours }));
  const [y, m] = docId.split("-").map(Number);
  const oldSrc = typeof stored?.src === "string" && stored.src ? stored.src : WORK_SOURCE_FALLBACK;
  return {
    ...(stored ?? {}),
    y,
    m,
    src: kept.length ? `${WORK_SOURCE}＋${oldSrc}` : WORK_SOURCE,
    rate: stored?.rate && typeof stored.rate === "object" ? stored.rate : {},
    rows: [...kept, ...rows],
  };
}

/* ---------- 共用入口 ---------- */

/** 資料庫裡存的那一份(沒有 = null)→ 他的程式該看到的樣子 */
export function linkedDoc(path: string, stored: Doc | null, site: SiteData): Doc | null {
  const kind = linkedKindOf(path);
  if (kind === "accounts") return linkAccounts(stored, site);
  if (kind === "staff") return linkStaff(stored, site);
  if (kind === "work") return linkWork(path.slice(WORK_PREFIX.length), stored, site);
  return stored;
}

/** 他的程式要存的那一份 → 真正寫進資料庫的(拿掉站內帶進來的)。月工作表是整份匯入的,原樣存 */
export function unlinkedDoc(path: string, data: Doc, site: SiteData): Doc {
  const kind = linkedKindOf(path);
  if (kind === "accounts") return unlinkAccounts(data, site);
  if (kind === "staff") return unlinkStaff(data, site);
  return data;
}

export type LinkRow = { p: string; v: number; d: Doc } | { p: string; v: number; x: true };

/**
 * 把站內資料併進一批讀出來的文件。
 *   full = true   全部重讀:該有的文件就算資料庫裡沒有也要生出來(版本號 0 = 還沒存過)
 *   full = false  只讀有變動的:只重算這一批裡面本來就有的那幾份
 */
export function applySiteData(rows: readonly LinkRow[], site: SiteData, full: boolean): LinkRow[] {
  const out = new Map<string, LinkRow>(rows.map((r) => [r.p, r]));
  const targets = new Set<string>();
  for (const r of rows) if (linkedKindOf(r.p)) targets.add(r.p);
  if (full) {
    targets.add(ACCOUNTS_PATH);
    targets.add(STAFF_PATH);
    for (const a of site.attendance) targets.add(WORK_PREFIX + workDocId(a.date));
  }
  for (const p of targets) {
    const row = out.get(p);
    const stored = row && !("x" in row) ? row.d : null;
    const d = linkedDoc(p, stored, site);
    if (!d || d === stored) continue;
    out.set(p, { p, v: row ? row.v : 0, d });
  }
  return [...out.values()];
}

/* ---------- 案件 → 案場清單(app.js 開頭那兩行) ---------- */

// 行尾可能是 CRLF(他的檔案在 Windows 存的),所以 $ 前面容許一個 \r
const SITE0_LINE = /^const SITE0="(?:[^"\\\r\n]|\\.)*";[ \t]*(?=\r?$)/m;
const SITES_LINE = /^const SITES=\[SITE0(?:,"(?:[^"\\\r\n]|\\.)*")*\];[ \t]*(?=\r?$)/m;

/** 他的 app.js 開頭那兩行還在不在(換版時檢查用) */
export function hasSiteListLines(js: string): boolean {
  return SITE0_LINE.test(js) && SITES_LINE.test(js);
}

/**
 * 送出 app.js 的時候,把寫死的案場清單換成站內的案件。第一個是他畫面一打開預設選的案場。
 * 兩行有一行找不到(他改了寫法)或沒有案件 → 原樣送出,畫面照他原本的清單。
 * 財務資料裡用過的舊案場名稱不會不見:他的選單本來就是「這份清單 ＋ 資料裡出現過的」。
 */
export function applySiteCases(js: string, names: readonly string[]): string {
  const list = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (list.length === 0 || !hasSiteListLines(js)) return js;
  // 用函式回傳:名稱裡有 $ 不會被當成取代樣式
  return js
    .replace(SITE0_LINE, () => `const SITE0=${JSON.stringify(list[0])};`)
    .replace(SITES_LINE, () => `const SITES=${JSON.stringify(list)};`);
}
