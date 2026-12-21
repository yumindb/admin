/**
 * 財務系統的外觀:裕民配色,以及「分頁搬到網站上面那一排」要配合的版面。純函式、沒有 I/O。
 *
 * Phil 的檔案一個字都不改(放在 bucket 裡的還是他給的原檔)。這裡做的是:
 * 伺服器送出他的 index.html 的那一刻,在 <head> 最後面多放一段樣式。
 *
 * 做得到是因為他的 style.css 全部用變數上色(--bg、--panel、--ink、--accent…),
 * 我們只要把變數換成裕民的顏色;他的程式裡沒有寫死的畫面顏色(只有匯出 PDF 時的白底)。
 * 顏色來自 lib/brand-colors.ts 與 app/globals.css 的同一組值 — iframe 是另一份文件,
 * 吃不到網站的 CSS 變數,所以要在這裡寫成實際的色碼。
 *
 * 換版時要看的只有兩件事:他的 style.css 有沒有多出新的變數、index.html 的 <nav id="nav"> 還在不在
 * (scripts/finance-upload-app.mjs 上傳新版時會檢查)。
 */
import { BRAND } from "@/lib/brand-colors";

/** 嵌在 /finance 頁面裡的時候,入口網址帶這個參數 */
export const FINANCE_EMBED_PARAM = "embed";

/** <html> 上的標記:有它才收掉他自己的分頁列與大標題(分頁在外面那一排) */
export const FINANCE_EMBED_CLASS = "ym-embed";

// app/globals.css 有、lib/brand-colors.ts 沒有的幾個值(淺色底與深一階的狀態色)
const SOFT = {
  card: "#FFFFFF",
  secondary: "#E9EEF3", // 淺藍灰:被選中、滑過的底
  successStrong: "#3A6347",
  successSoft: "#EDF5EF",
  warningStrong: "#7A4E0E",
  warningSoft: "#FBF5E6",
  dangerStrong: "#991B1B",
  dangerSoft: "#FDF1F1",
} as const;

const FONT = '"Noto Sans TC","Microsoft JhengHei",system-ui,sans-serif';

/** 區塊之間的留白(px):跟他 .wrap 自己的 gap 同一個數字,整頁上下一致 */
const BLOCK_GAP = 16;

/** 加在他的 style.css 後面的樣式 */
export function financeThemeCss(): string {
  const E = `.${FINANCE_EMBED_CLASS}`;
  return [
    // 1. 配色:三層 :root 蓋得過他的深色模式那一組(他的畫面會跟著電腦的深色模式變黑)
    `:root:root:root{`,
    `--bg:${BRAND.ivory};--panel:${SOFT.card};--ink:${BRAND.ink};--mute:${BRAND.muted};--line:${BRAND.border};`,
    `--accent:${BRAND.navy};--accent-ink:${BRAND.ivory};--soft:${SOFT.secondary};`,
    `--ok:${SOFT.successStrong};--warn:${SOFT.warningStrong};--bad:${SOFT.dangerStrong};`,
    `--okbg:${SOFT.successSoft};--warnbg:${SOFT.warningSoft};--badbg:${SOFT.dangerSoft};`,
    `--display:${FONT};--body:${FONT};color-scheme:light}`,
    // 2. 跟網站一致的細節:標題深藍、圓角小一階、連結深銅、提示框白底＋左色條
    `h1,h2{color:${BRAND.navy};letter-spacing:.04em}`,
    `.panel,.tile{border-radius:6px}`,
    `.tile b{color:${BRAND.navy}}`,
    `a{color:${BRAND.deepCopper}}`,
    `input,select,textarea{accent-color:${BRAND.navy}}`,
    `button:hover:not(:disabled){background:${SOFT.secondary}}`,
    `button.pri:hover:not(:disabled){background:${BRAND.info}}`,
    `.scroll thead th{background:${BRAND.surface}}`,
    `.note{background:${SOFT.card};color:${BRAND.ink};border:1px solid ${BRAND.border};border-left:3px solid ${BRAND.warning};border-radius:6px}`,
    `.note.err{background:${SOFT.card};color:${SOFT.dangerStrong};border-left-color:${BRAND.danger}}`,
    // 區塊之間留白:他的 <main> 沒有設間距,數字卡、面板、提示框一個貼一個。
    // 用 margin 不用 flex gap — 他有幾個提示框自己寫了 margin,用 margin 會跟它併成一個、不會疊加。
    // 面板裡面他自己有留(8～13px),不動。
    `#main>*+*{margin-top:${BLOCK_GAP}px}`,
    // 計價單是「紙本表單」的樣子,標題留著明體
    `.vch .ttl{font-family:"Noto Serif TC","PMingLiU",serif}`,
    // 3. 嵌在網站裡:分頁在外面那一排,這裡的分頁列與大標題收起來;左右留白跟網站的內容區對齊
    `${E} #nav{display:none!important}`,
    `${E} header h1{display:none}`,
    // 「案場」的字跟選單排成一行,省一點高度(筆電螢幕矮,上面已經有兩排導覽列)
    `${E} header>label{flex-direction:row;align-items:center;gap:8px}`,
    //    (實際的留白由外面的頁面量好之後用 --ym-pad-l / --ym-pad-r 給;還沒量到之前用跟網站一樣的 16 / 32 / 48)
    `${E}{scrollbar-gutter:stable}`,
    `${E} .wrap{max-width:var(--ym-max,1532px);padding:4px var(--ym-pad-r,16px) 56px var(--ym-pad-l,16px)}`,
    `@media (min-width:768px){${E} .wrap{max-width:var(--ym-max,1564px);padding-left:var(--ym-pad-l,32px);padding-right:var(--ym-pad-r,32px)}}`,
    `@media (min-width:1024px){${E} .wrap{max-width:var(--ym-max,1596px);padding-left:var(--ym-pad-l,48px);padding-right:var(--ym-pad-r,48px)}}`,
  ].join("\n");
}

/**
 * 他的 index.html → 加上裕民樣式的版本。
 * 找不到 </head>(不是我們認得的檔)→ 原樣送回,寧可沒上色也不要送出壞掉的頁面。
 */
export function applyFinanceTheme(html: string, opts: { embed: boolean }): string {
  const headEnd = html.search(/<\/head\s*>/i);
  if (headEnd < 0) return html;
  let out =
    html.slice(0, headEnd) +
    `<style id="ym-theme">\n${financeThemeCss()}\n</style>\n` +
    html.slice(headEnd);
  // 固定用淺色那一組(他的匯出 PDF 會暫時改這個屬性再改回來,原本有值就會照原值放回)
  out = out.replace(/<html\b([^>]*)>/i, (_all, attrs: string) => {
    const rest = attrs.replace(/\s(?:data-theme|class)\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
    return `<html${rest} data-theme="light"${opts.embed ? ` class="${FINANCE_EMBED_CLASS}"` : ""}>`;
  });
  return out;
}

export type FinanceNavItem =
  | { kind: "tab"; key: string; label: string }
  | { kind: "group"; label: string };

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

function plainText(fragment: string): string {
  return fragment
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .trim();
}

/**
 * 從他的 index.html 讀出分頁列:<nav id="nav"> 裡的 <a href="#代號">名稱</a>,
 * 中間的 <span>(「｜管理用」)是分組的小標。
 *
 * 只用來讓上面那一排「一進頁面就有分頁」;畫面載入後,瀏覽器那邊會改看他實際畫出來的分頁列
 * (哪一頁亮著以他為準)。讀不出來就回空陣列,等畫面載入再說。
 */
export function parseFinanceNav(html: string): FinanceNavItem[] {
  const nav = /<nav\b[^>]*\bid\s*=\s*["']nav["'][^>]*>([\s\S]*?)<\/nav>/i.exec(html);
  if (!nav) return [];
  const items: FinanceNavItem[] = [];
  const re = /<a\b[^>]*\bhref\s*=\s*["']#([\w-]+)["'][^>]*>([\s\S]*?)<\/a>|<span\b[^>]*>([\s\S]*?)<\/span>/gi;
  for (let m = re.exec(nav[1]); m; m = re.exec(nav[1])) {
    if (m[1]) {
      const label = plainText(m[2]);
      if (label) items.push({ kind: "tab", key: m[1], label });
    } else {
      const label = groupLabel(plainText(m[3] ?? ""));
      if (label) items.push({ kind: "group", label });
    }
  }
  return items.some((i) => i.kind === "tab") ? items : [];
}

/** 「｜管理用」→「管理用」:分隔線由外面的導覽列自己畫 */
export function groupLabel(text: string): string {
  return text.replace(/^[\s｜|]+/, "").trim();
}
