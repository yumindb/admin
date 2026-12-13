#!/usr/bin/env node
/**
 * 把財務系統的資料匯進測試站的 finance_docs。見 docs/FINANCE.md。
 *
 *   node scripts/finance-import.mjs --mock                        匯入假資料(scripts/finance-mock-data.mjs 產生的)
 *   node scripts/finance-import.mjs --mock --site-from "<app.js>"  假資料另外加 3 張掛在他的畫面預設案場底下(一打開就有東西)
 *   node scripts/finance-import.mjs "<匯出檔.json>"                 匯入一份匯出檔
 *   … --prune      輸入裡沒有的文件標成已刪除(讓資料庫跟輸入完全一樣)
 *   … --dry-run    只列出會做什麼,不寫入
 *
 * 輸入的格式:一個扁平的 JSON 物件 { "<集合>/<文件 id>": 資料 },就是他的單機版「匯出測試資料」存出來的檔。
 * 之後真實資料也走這一支(到時候另外開放正式站;現在只准對測試站動作)。
 *
 * 可以重複跑:內容沒變的文件不會動(版本號不會白白往上加),有變的才寫。
 * 寫入走資料庫函式 finance_write()(p_force:不做版本檢查,以輸入為準),更新者留空。
 * --site-from:他的 app.js 把第一個案場的名稱寫死在程式裡,那是真的案場名稱,所以不寫進 repo,匯入時才從他的檔案讀。
 */
import fs from "node:fs";
import { buildMockData } from "./finance-mock-data.mjs";
import { financeConfig, stable, testSiteClient } from "./finance-env.mjs";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const DOC_ID_RE = /^[^/\s\u0000-\u001f\u007f]{1,200}$/;

async function main() {
  const cfg = financeConfig();
  const dryRun = process.argv.includes("--dry-run");
  const prune = process.argv.includes("--prune");
  const flagsWithValue = new Set(["--site-from"]);
  const file = process.argv.slice(2).find((a, i, all) => !a.startsWith("--") && !flagsWithValue.has(all[i - 1]));

  let input;
  if (process.argv.includes("--mock")) {
    let defaultSite;
    const siteFrom = arg("--site-from");
    if (siteFrom) {
      defaultSite = fs.readFileSync(siteFrom, "utf8").match(/const SITE0\s*=\s*"([^"]+)"/)?.[1];
      if (!defaultSite) throw new Error("在 --site-from 指的檔案裡找不到 SITE0(預設案場名稱)");
    }
    input = buildMockData({ defaultSite });
  } else if (file) {
    input = JSON.parse(fs.readFileSync(file, "utf8"));
  } else {
    throw new Error("要給一個匯出檔,或用 --mock 匯入假資料");
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error('輸入的格式不對:要是 { "<集合>/<文件 id>": 資料 }');
  }

  const known = new Set(cfg.collections);
  const docs = [];
  for (const [p, data] of Object.entries(input)) {
    const cut = p.indexOf("/");
    const collection = p.slice(0, cut);
    const docId = p.slice(cut + 1);
    if (cut <= 0 || !known.has(collection) || !DOC_ID_RE.test(docId)) {
      throw new Error(`不認得的文件路徑:${p}(集合不在 lib/finance/config.ts 的清單上,或 id 格式不對)`);
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error(`文件 ${p} 的內容不是一個物件`);
    }
    docs.push({ p, collection, docId, data });
  }

  const db = testSiteClient();
  const { data: snap, error: snapError } = await db.rpc("finance_snapshot", { p_since: 0 });
  if (snapError) throw new Error(`讀不到現有的資料(migration-2.49 套了嗎?):${snapError.message}`);
  const current = new Map((snap.docs ?? []).map((d) => [d.p, d.d]));

  const changed = docs.filter((d) => !current.has(d.p) || stable(current.get(d.p)) !== stable(d.data));
  const wanted = new Set(docs.map((d) => d.p));
  const extra = [...current.keys()].filter((p) => !wanted.has(p));
  const count = (list) => {
    const by = {};
    for (const d of list) by[d.collection] = (by[d.collection] ?? 0) + 1;
    return Object.entries(by).map(([k, n]) => `${k} ${n}`).join("、") || "無";
  };
  console.log(`輸入 ${docs.length} 份文件:${count(docs)}`);
  console.log(`要寫入(新的或內容有變)${changed.length} 份:${count(changed)}`);
  console.log(
    `資料庫裡有、輸入裡沒有的 ${extra.length} 份` +
      (extra.length ? (prune ? ":會標成已刪除" : ":保留不動(要清掉加 --prune)") : ""),
  );
  if (dryRun) {
    console.log("(--dry-run:沒有寫入)");
    return;
  }

  for (const d of changed) {
    const { data: r, error } = await db.rpc("finance_write", {
      p_collection: d.collection,
      p_doc_id: d.docId,
      p_data: d.data,
      p_base: 0,
      p_delete: false,
      p_actor: null,
      p_force: true,
    });
    if (error || !r?.ok) throw new Error(`寫入 ${d.p} 失敗:${error?.message ?? "版本檢查沒過"}`);
  }
  if (prune) {
    for (const p of extra) {
      const cut = p.indexOf("/");
      const { data: r, error } = await db.rpc("finance_write", {
        p_collection: p.slice(0, cut),
        p_doc_id: p.slice(cut + 1),
        p_data: null,
        p_base: 0,
        p_delete: true,
        p_actor: null,
        p_force: true,
      });
      if (error || !r?.ok) throw new Error(`刪除 ${p} 失敗:${error?.message ?? "版本檢查沒過"}`);
    }
  }
  console.log(`✓ 測試站已更新:寫入 ${changed.length} 份` + (prune ? `、標成已刪除 ${extra.length} 份` : ""));
}

main().catch((e) => {
  console.error(`✗ ${e.message}`);
  process.exitCode = 1;
});
