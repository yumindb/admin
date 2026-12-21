#!/usr/bin/env node
/**
 * 把投標估價系統的程式組好、上傳到測試站的 private bucket(bid-app/<版本>/)。見 docs/BID.md。
 *
 *   node scripts/bid-upload-app.mjs --from "<交接包資料夾>"                       檢查 + 組裝 + 上傳(版本 = lib/bid/config.ts 的 BID_APP_VERSION)
 *   node scripts/bid-upload-app.mjs --from "<交接包資料夾>" --tag yumin-2027-01-15  上傳另一版(傳完再改 BID_APP_VERSION 才會換過去)
 *   node scripts/bid-upload-app.mjs --from "<交接包資料夾>" --check                只檢查、組裝,不上傳(組好的檔寫到 --out 指的資料夾)
 *
 * - 他的檔案**不進 repo**(repo 是公開的;程式裡有公司全名、統編、經銷商名稱)。交接包是本機的 git 資料夾:
 *   phil-* 標籤 = Phil 給的原版,yumin-* 標籤 = 我們改過的版本(yumin 分支)。標籤名稱 = 版本 = bucket 裡的資料夾。
 *   這支只用 git 把那個標籤底下的檔案「讀」出來,不會動交接包裡的任何東西。
 * - 組裝照他的 build/build.py:把 template.html 的 /*XXX*\/ 換成各檔內容。兩個例外:
 *     /*STORE*\/ → <script src="/bid-adapter.js">(我們的轉接層,跟著網站部署,見 public/bid-adapter.js)
 *     /*XLSX*\/  → <script src="xlsx.js">(1MB 的試算表元件另外放,畫面那一份小一點、瀏覽器可以留著重用)
 *   pdf.js 那三塊維持內嵌(他的程式是用 textContent 讀出來的)。
 * - 上傳前檢查:STORE 用到的方法都有接、沒有直接碰 localStorage / indexedDB。
 * - 只對測試站動作。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { root, testSiteClient } from "./finance-env.mjs";

const SRC = "02_原始碼";
const INLINE = [
  ["PDFPACK", "lib/pdfpack.json"],
  ["PDFLIB", "lib/pdfjs_lib.js"],
  ["PDFWORKER", "lib/pdfjs_worker.js"],
  ["PDFQ", "src/pdfq.js"],
  ["CORE", "src/core.js"],
  ["HIST", "src/hist.js"],
  ["XIO", "src/xlsxio.js"],
  ["APP", "src/app.js"],
];
/** 轉接層有接的 STORE 方法 */
const STORE_METHODS = new Set(["open", "get", "put", "del", "all", "clearAll", "putBlob", "uid", "noidb"]);
/** bucket 一個檔的上限是 5MB;Vercel 單次回應上限約 4.5MB */
const MAX_FILE = 4_300_000;

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function git(repo, args) {
  return execFileSync("git", ["-c", "core.quotepath=off", "-C", repo, ...args], { maxBuffer: 64 * 1024 * 1024 });
}

function bidConfig() {
  const src = fs.readFileSync(path.join(root, "lib", "bid", "config.ts"), "utf8");
  const version = src.match(/export const BID_APP_VERSION = "([^"]+)"/)?.[1];
  const bucket = src.match(/export const BID_APP_BUCKET = "([^"]+)"/)?.[1];
  if (!version || !bucket) throw new Error("讀不到 lib/bid/config.ts 的設定(版本 / bucket)");
  return { version, bucket };
}

/** 組裝(純字串處理;用函式當替換值,內容裡的 $ 不會被當成特殊符號) */
function assemble(template, read) {
  let html = template;
  const swap = (slot, text) => {
    const marker = `<script>/*${slot}*/</script>`;
    if (html.split(marker).length !== 2) throw new Error(`template.html 裡的 ${marker} 不是剛好一個`);
    html = html.replace(marker, () => text);
  };
  swap("STORE", '<script src="/bid-adapter.js"></script>');
  swap("XLSX", '<script src="xlsx.js"></script>');
  for (const [slot, file] of INLINE) {
    const body = read(file).toString("utf8").replace(/<\/script/gi, "<\\/script");
    const marker = `/*${slot}*/`;
    if (html.split(marker).length !== 2) throw new Error(`template.html 裡的 ${marker} 不是剛好一個`);
    html = html.replace(marker, () => body);
  }
  if (/\/\*(XLSX|PDFPACK|PDFLIB|PDFWORKER|PDFQ|CORE|HIST|XIO|STORE|APP)\*\//.test(html)) {
    throw new Error("還有沒換掉的 /*…*/ 位置");
  }
  return html;
}

function inspect(appJs) {
  const methods = new Set([...appJs.matchAll(/\bSTORE\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
  return {
    methods: [...methods].sort(),
    unknown: [...methods].filter((m) => !STORE_METHODS.has(m)).sort(),
    direct: /\b(localStorage|indexedDB|sessionStorage)\b/.test(appJs),
  };
}

async function main() {
  const from = arg("--from");
  if (!from) throw new Error('要用 --from "<交接包資料夾>" 指出投標估價交接包在哪裡');
  const cfg = bidConfig();
  const tag = arg("--tag") ?? cfg.version;
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(tag)) throw new Error(`版本名稱不合格式:${tag}`);
  const checkOnly = process.argv.includes("--check");
  const out = arg("--out");

  const read = (file) => git(from, ["show", `${tag}:${SRC}/${file}`]);
  const report = inspect(read("src/app.js").toString("utf8"));
  console.log(`版本 ${tag}`);
  console.log(`  STORE 用到:${report.methods.join("、")}`);
  if (report.direct) console.log("  ✗ app.js 直接用到 localStorage / indexedDB(不會經過轉接層)");
  for (const m of report.unknown) console.log(`  ✗ STORE.${m} 轉接層沒有接`);
  if (report.unknown.length || report.direct) throw new Error("有還沒接的介面,先不上傳");
  console.log("  ✓ 用到的介面都接了");

  const files = {
    "index.html": Buffer.from(assemble(read("build/template.html").toString("utf8"), read), "utf8"),
    "xlsx.js": read("lib/xlsx.js"),
  };
  for (const [name, body] of Object.entries(files)) {
    console.log(`  ${name}:${Math.round(body.length / 1024)} KB`);
    if (body.length > MAX_FILE) throw new Error(`${name} 太大(超過 ${Math.round(MAX_FILE / 1e6)}MB)`);
  }
  if (out) {
    fs.mkdirSync(out, { recursive: true });
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(out, name), body);
    console.log(`  組好的檔寫到 ${out}`);
  }
  if (checkOnly) return;

  const db = testSiteClient();
  const types = { "index.html": "text/html; charset=utf-8", "xlsx.js": "text/javascript; charset=utf-8" };
  for (const [name, body] of Object.entries(files)) {
    const { error } = await db.storage
      .from(cfg.bucket)
      .upload(`${tag}/${name}`, body, { contentType: types[name], upsert: true, cacheControl: "3600" });
    if (error) throw new Error(`上傳 ${name} 失敗:${error.message}`);
    console.log(`  ↑ ${tag}/${name}`);
  }
  console.log(`✓ 已上傳到測試站 ${cfg.bucket}/${tag}/`);
  if (tag !== cfg.version) {
    console.log(`  現在使用的版本還是 ${cfg.version};要換過去請改 lib/bid/config.ts 的 BID_APP_VERSION。`);
  }
}

main().catch((e) => {
  console.error(`✗ ${e.message}`);
  process.exitCode = 1;
});
