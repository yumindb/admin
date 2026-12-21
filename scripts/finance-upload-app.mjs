#!/usr/bin/env node
/**
 * 把 Phil 的財務系統程式檔上傳到測試站的 private bucket(finance-app/<版本>/)。見 docs/FINANCE.md。
 *
 *   node scripts/finance-upload-app.mjs --from "<交接包資料夾>"                    檢查 + 上傳(版本 = lib/finance/config.ts 的 FINANCE_APP_VERSION)
 *   node scripts/finance-upload-app.mjs --from "<交接包資料夾>" --tag phil-2027-01-15   上傳另一版(傳完再改 FINANCE_APP_VERSION 才會換過去)
 *   node scripts/finance-upload-app.mjs --from "<交接包資料夾>" --check             只檢查介面,不上傳
 *
 * - 他的檔案**不進 repo**(repo 是公開的)。交接包是一個本機的 git 資料夾,一版一個標籤;
 *   這支只用 git 把那個標籤底下的檔案「讀」出來,不會動交接包裡的任何東西。標籤名稱 = 版本 = bucket 裡的資料夾。
 * - 上傳的是 2_原始碼/ 底下的 index.html、style.css、app.js、lib/*,內容一個位元組都不改。
 *   storage.js 不傳:那一層由我們的轉接層(public/finance-adapter.js)頂替。
 * - 上傳前先檢查他的程式用到的介面是不是都接了(claude.use 的名稱、資料集合)。
 *   出現清單以外的 → 列出來並停下(要先補轉接層 / lib/finance/config.ts),除非加 --force。
 * - 也檢查外觀接不接得上(2026-12-21 起顏色換成裕民的、分頁搬到網站的導覽列,見 lib/finance/theme.ts):
 *   他的 style.css 有沒有多出我們還沒換掉的顏色變數、index.html 的分頁列還在不在。這一項只提醒,不擋上傳。
 * - 只對測試站動作。
 */
import { execFileSync } from "node:child_process";
import { financeConfig, testSiteClient } from "./finance-env.mjs";

const SRC_DIR = "2_原始碼";
const SKIP = new Set(["storage.js", "線上雛形版_index.html"]);
const TYPES = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
};
/** 轉接層有接的 claude.use 名稱("sample" 有接但回 null:拍照辨識這一版不提供) */
const USE_NAMES = new Set(["db", "assets", "downloads", "user", "sample"]);
/**
 * lib/finance/theme.ts 已經換成裕民配色的變數(他的 style.css 用這些上色)。
 * 兩邊要一樣:lib/__tests__/finance-theme.test.ts 會比對這一行與實際送出的樣式。
 */
const THEMED_VARS = ["--bg", "--panel", "--ink", "--mute", "--line", "--accent", "--accent-ink", "--soft", "--ok", "--warn", "--bad", "--okbg", "--warnbg", "--badbg", "--display", "--body"];

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function git(repo, args, encoding) {
  return execFileSync("git", ["-c", "core.quotepath=off", "-C", repo, ...args], {
    encoding,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** 他的程式用到哪些介面 */
function inspect(appJs, collections) {
  const uses = new Set([...appJs.matchAll(/claude\.use\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]));
  const cols = new Set([...appJs.matchAll(/\.collection\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]));
  const docs = new Set([...appJs.matchAll(/\.doc\(\s*["']([^"'/]+)\/([^"']*)["']/g)].map((m) => m[1]));
  // xUpd("pays", …) 這類把集合名稱當參數傳的寫法抓不到名稱,所以另外數「動態的 collection(…)」提醒人看
  const dynamic = [...appJs.matchAll(/\.collection\(\s*([A-Za-z_$][\w$]*)\s*\)/g)].length;
  const known = new Set(collections);
  return {
    uses: [...uses].sort(),
    unknownUses: [...uses].filter((u) => !USE_NAMES.has(u)).sort(),
    collections: [...new Set([...cols, ...docs])].sort(),
    unknownCollections: [...new Set([...cols, ...docs])].filter((c) => !known.has(c)).sort(),
    dynamic,
    usesFetch: /\bfetch\(/.test(appJs),
    usesLocalStorage: /\b(localStorage|indexedDB|XMLHttpRequest)\b/.test(appJs),
  };
}

/** 外觀接不接得上:回一串要人看的提醒(空的 = 沒問題) */
function inspectLook(indexHtml, styleCss, appJs) {
  const notes = [];
  if (!/<\/head\s*>/i.test(indexHtml)) notes.push("index.html 找不到 </head>:裕民的樣式加不進去,畫面會是他原本的顏色");
  const nav = /<nav\b[^>]*\bid\s*=\s*["']nav["'][^>]*>([\s\S]*?)<\/nav>/i.exec(indexHtml);
  const tabs = nav ? [...nav[1].matchAll(/<a\b[^>]*\bhref\s*=\s*["']#([\w-]+)["']/gi)].map((m) => m[1]) : [];
  if (tabs.length === 0) notes.push('index.html 找不到 <nav id="nav"> 裡的分頁連結:網站上面那一排會沒有分頁(要改 lib/finance/theme.ts 與 finance-frame.tsx)');
  if (!/classList\.toggle\(\s*["']on["']/.test(appJs)) notes.push("app.js 找不到用 on 這個 class 標示目前分頁的寫法:上面那一排不會知道哪一個亮著");
  const known = new Set(THEMED_VARS);
  const defined = new Set([...styleCss.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  const extra = [...defined].filter((v) => !known.has(v)).sort();
  if (extra.length) notes.push(`style.css 多了還沒換成裕民配色的變數:${extra.join("、")}(加到 lib/finance/theme.ts 與這支的 THEMED_VARS)`);
  const hard = new Set([...(indexHtml + styleCss.replace(/:root[^{]*\{[^}]*\}/g, "")).matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![\w-])/g)].map((m) => m[0].toLowerCase()));
  // 匯出 PDF 的白底與備用色不算
  for (const ok of ["#fff", "#ffffff"]) hard.delete(ok);
  // 案場清單:送出 app.js 時會把開頭那兩行換成案件總覽的案件(lib/finance/site-link.ts 的 applySiteCases)
  if (!/^const SITE0="[^"\r\n]*";/m.test(appJs) || !/^const SITES=\[SITE0[,\]]/m.test(appJs)) {
    notes.push("app.js 開頭找不到 const SITE0=… / const SITES=[SITE0,…] 那兩行:案場清單換不成案件總覽的案件,會是他寫死的那一份(要改 lib/finance/site-link.ts)");
  }
  if (hard.size) notes.push(`index.html / style.css 有寫死的顏色(不經過變數,不會跟著換):${[...hard].join("、")}`);
  return { tabs, notes };
}

async function main() {
  const from = arg("--from");
  if (!from) throw new Error('要用 --from "<交接包資料夾>" 指出 Phil 的交接包在哪裡');
  const cfg = financeConfig();
  const tag = arg("--tag") ?? cfg.version;
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(tag)) throw new Error(`版本名稱不合格式:${tag}`);
  const checkOnly = process.argv.includes("--check");
  const force = process.argv.includes("--force");

  const files = git(from, ["ls-tree", "-r", "--name-only", tag, "--", SRC_DIR], "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((p) => p.slice(SRC_DIR.length + 1))
    .filter((p) => !SKIP.has(p));
  if (!files.includes("index.html") || !files.includes("app.js")) {
    throw new Error(`標籤 ${tag} 底下找不到 ${SRC_DIR}/index.html 或 app.js`);
  }
  const read = (file) => git(from, ["show", `${tag}:${SRC_DIR}/${file}`]);

  const report = inspect(read("app.js").toString("utf8"), cfg.collections);
  console.log(`版本 ${tag}:${files.length} 個檔`);
  console.log(`  claude.use:${report.uses.join("、")}`);
  console.log(`  資料集合:${report.collections.join("、")}`);
  if (report.dynamic) console.log(`  另有 ${report.dynamic} 處集合名稱是變數(xUpd 這類共用函式),名稱要看呼叫的地方`);
  if (report.usesFetch) console.log("  有用到 fetch(…)(2026-12-07 版只有一處讀 data/ar.json,沒有按鈕會走到)");
  if (report.usesLocalStorage) console.log("  ⚠ 有用到 localStorage / indexedDB / XMLHttpRequest:這些不會經過轉接層,要看一下");
  const problems = [
    ...report.unknownUses.map((u) => `claude.use("${u}") 轉接層沒有接`),
    ...report.unknownCollections.map((c) => `集合 ${c} 不在 lib/finance/config.ts 的清單上`),
  ];
  for (const p of problems) console.log(`  ✗ ${p}`);
  if (problems.length === 0) console.log("  ✓ 用到的介面都接了");
  const look = inspectLook(
    read("index.html").toString("utf8"),
    files.includes("style.css") ? read("style.css").toString("utf8") : "",
    read("app.js").toString("utf8"),
  );
  console.log(`  分頁(${look.tabs.length} 個):${look.tabs.join("、")}`);
  for (const n of look.notes) console.log(`  ⚠ 外觀:${n}`);
  if (look.notes.length === 0) console.log("  ✓ 外觀接得上(顏色變數都換了、分頁列讀得到、案場清單換得掉)");
  if (checkOnly) return;
  if (problems.length && !force) {
    throw new Error("有還沒接的介面,先不上傳(確定要傳就加 --force)");
  }

  const db = testSiteClient();
  let bytes = 0;
  for (const file of files) {
    const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
    const contentType = TYPES[ext];
    if (!contentType) {
      console.log(`  略過 ${file}(不認得的副檔名)`);
      continue;
    }
    const body = read(file);
    const { error } = await db.storage
      .from(cfg.appBucket)
      .upload(`${tag}/${file}`, body, { contentType, upsert: true, cacheControl: "3600" });
    if (error) throw new Error(`上傳 ${file} 失敗:${error.message}`);
    bytes += body.length;
    console.log(`  ↑ ${tag}/${file}(${Math.round(body.length / 1024)} KB)`);
  }
  console.log(`✓ 已上傳到測試站 ${cfg.appBucket}/${tag}/(共 ${Math.round(bytes / 1024)} KB)`);
  if (tag !== cfg.version) {
    console.log(`  現在使用的版本還是 ${cfg.version};要換過去請改 lib/finance/config.ts 的 FINANCE_APP_VERSION。`);
  }
}

main().catch((e) => {
  console.error(`✗ ${e.message}`);
  process.exitCode = 1;
});
