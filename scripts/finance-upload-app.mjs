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
