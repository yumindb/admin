import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BRAND } from "@/lib/brand-colors";
import {
  applyFinanceTheme,
  FINANCE_EMBED_CLASS,
  financeThemeCss,
  groupLabel,
  parseFinanceNav,
} from "@/lib/finance/theme";

/** 長得像他的 index.html 的假檔(分頁名稱是編的;他的檔案不進 repo) */
const SAMPLE = `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<title>財務系統</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
<div class="wrap">
<header><div><h1>大標題</h1><div class="sub">說明</div></div><label>案場<select id="site"></select></label></header>
<nav id="nav">
  <a href="#alpha">第一頁</a><a href="#beta">第二頁 &amp; 其他</a><span style="align-self:center;color:var(--mute);padding:0 6px">｜管理用</span><a href="#gamma-1">第三頁</a>
</nav>
<main id="main"></main>
</div>
<script src="storage.js"></script>
</body>
</html>`;

describe("財務系統的樣式(送出 index.html 時加上去)", () => {
  it("樣式放在 </head> 前面,也就是他的 style.css 後面", () => {
    const out = applyFinanceTheme(SAMPLE, { embed: false });
    const style = out.indexOf('<style id="ym-theme">');
    expect(style).toBeGreaterThan(out.indexOf('href="style.css"'));
    expect(style).toBeLessThan(out.indexOf("</head>"));
    // 他的內容原封不動:拿掉我們加的那一段與 <html> 上的屬性,就是原檔
    const stripped = out
      .replace(/<style id="ym-theme">[\s\S]*?<\/style>\n/, "")
      .replace(' data-theme="light"', "");
    expect(stripped).toBe(SAMPLE);
  });

  it("固定用淺色;嵌在頁面裡才加收掉分頁列的標記", () => {
    const plain = applyFinanceTheme(SAMPLE, { embed: false });
    expect(plain).toContain('<html lang="zh-Hant" data-theme="light">');
    const embedded = applyFinanceTheme(SAMPLE, { embed: true });
    expect(embedded).toContain(
      `<html lang="zh-Hant" data-theme="light" class="${FINANCE_EMBED_CLASS}">`,
    );
  });

  it("<html> 上原本就有 data-theme 或 class → 換成我們的,不會出現兩個", () => {
    const html = SAMPLE.replace('<html lang="zh-Hant">', '<html lang="zh-Hant" data-theme="dark" class="x">');
    const out = applyFinanceTheme(html, { embed: true });
    expect(out.match(/data-theme=/g)).toHaveLength(1);
    expect(out).toContain(`<html lang="zh-Hant" data-theme="light" class="${FINANCE_EMBED_CLASS}">`);
  });

  it("不是我們認得的檔(沒有 </head>)→ 原樣送回", () => {
    expect(applyFinanceTheme("<p>hello</p>", { embed: true })).toBe("<p>hello</p>");
  });

  it("他的每一個顏色變數都換掉了(少一個就會露出原本的青綠色或深色模式)", () => {
    const css = financeThemeCss();
    for (const v of [
      "--bg", "--panel", "--ink", "--mute", "--line", "--accent", "--accent-ink", "--soft",
      "--ok", "--warn", "--bad", "--okbg", "--warnbg", "--badbg", "--display", "--body",
    ]) {
      expect(css, v).toMatch(new RegExp(`${v}:[^;]+[;}]`));
    }
    expect(css).toContain(`--accent:${BRAND.navy}`);
    expect(css).toContain(`--bg:${BRAND.ivory}`);
    expect(css).toContain("color-scheme:light");
    // 收掉分頁列只在嵌入時;單獨打開那個網址還是他原本的分頁列
    expect(css).toContain(`.${FINANCE_EMBED_CLASS} #nav{display:none!important}`);
    expect(css).not.toMatch(/(^|\n)#nav\{display:none/);
  });

  it("上傳新版時檢查的變數清單(scripts/finance-upload-app.mjs)跟實際換掉的一樣", () => {
    const script = readFileSync(join(process.cwd(), "scripts/finance-upload-app.mjs"), "utf8");
    const list = /const THEMED_VARS = \[([^\]]+)\]/.exec(script);
    expect(list).not.toBeNull();
    const vars = [...list![1].matchAll(/"(--[\w-]+)"/g)].map((m) => m[1]);
    expect(vars.length).toBeGreaterThan(10);
    const root = /:root:root:root\{([\s\S]*?)\}/.exec(financeThemeCss())![1];
    const themed = [...root.matchAll(/(--[\w-]+):/g)].map((m) => m[1]);
    expect([...vars].sort()).toEqual([...themed].sort());
  });

  it("主要內容區的區塊之間有留白(他的 <main> 沒設,數字卡跟面板會貼在一起)", () => {
    expect(financeThemeCss()).toMatch(/#main>\*\+\*\{margin-top:16px\}/);
  });

  it("樣式裡的色碼都是裕民的(brand-colors.ts 或 globals.css 有的)", () => {
    const globals = readFileSync(join(process.cwd(), "app/globals.css"), "utf8").toLowerCase();
    const known = new Set(Object.values(BRAND).map((c) => c.toLowerCase()));
    for (const hex of financeThemeCss().match(/#[0-9a-fA-F]{6}\b/g) ?? []) {
      const c = hex.toLowerCase();
      expect(known.has(c) || globals.includes(c), `${hex} 不在裕民的色票裡`).toBe(true);
    }
  });
});

describe("從他的 index.html 讀出分頁", () => {
  it("連結是分頁、中間的 span 是分組小標", () => {
    expect(parseFinanceNav(SAMPLE)).toEqual([
      { kind: "tab", key: "alpha", label: "第一頁" },
      { kind: "tab", key: "beta", label: "第二頁 & 其他" },
      { kind: "group", label: "管理用" },
      { kind: "tab", key: "gamma-1", label: "第三頁" },
    ]);
  });

  it("加了樣式之後讀出來的一樣", () => {
    expect(parseFinanceNav(applyFinanceTheme(SAMPLE, { embed: true }))).toEqual(parseFinanceNav(SAMPLE));
  });

  it("沒有分頁列、或裡面沒有連結 → 空的(等畫面載入再看他實際畫的)", () => {
    expect(parseFinanceNav("<html><head></head><body></body></html>")).toEqual([]);
    expect(parseFinanceNav('<nav id="nav"><span>｜只有小標</span></nav>')).toEqual([]);
    expect(parseFinanceNav('<nav id="other"><a href="#a">A</a></nav>')).toEqual([]);
  });

  it("不是 # 開頭的連結不算分頁", () => {
    expect(parseFinanceNav('<nav id="nav"><a href="/x">外部</a><a href="#ok">可以</a></nav>')).toEqual([
      { kind: "tab", key: "ok", label: "可以" },
    ]);
  });

  it("小標前面的直線拿掉", () => {
    expect(groupLabel("｜管理用")).toBe("管理用");
    expect(groupLabel(" | 管理用 ")).toBe("管理用");
    expect(groupLabel("管理用")).toBe("管理用");
  });
});
