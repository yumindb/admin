#!/usr/bin/env node
/**
 * 把正式站的施工日誌相關資料複製一份到測試站(docs/TEST-ENV.md)。
 *
 *   node scripts/copy-prod-to-test.mjs                 只複製資料表(帳號、案件、工項、日誌、簽核、現場回報…)
 *   node scripts/copy-prod-to-test.mjs --storage       另外複製最近 45 天的照片 / 簽名 / PDF,加上 PDF 字型
 *   node scripts/copy-prod-to-test.mjs --storage=2026-10-01   從指定日期起
 *   node scripts/copy-prod-to-test.mjs --storage=all   全部(約 3 GB,要一段時間)
 *   加 --dry 只看會複製多少,不寫入
 *
 * 安全:
 *   - 來源一定是正式站、目的地一定是測試站 — 兩邊的 project ref 寫死在下面,對不上就不跑。
 *   - **對正式站只讀**:來源的連線用 readOnlyFetch 包住,任何不是「讀」的請求直接丟錯,送不出去。
 *   - 可以重複跑:已經有的列 / 檔案會跳過,不會覆蓋測試站上改過的東西(app_settings、holidays 除外,會跟正式站對齊)。
 *   - 正式站的帳號複製過去後,每個帳號是一組**沒有人知道的隨機密碼**(不會、也沒辦法帶走正式站的密碼):
 *     資料與姓名照樣在,但沒人能用他們的身分登入。要用某個真實帳號測試時,用測試帳號 boss 到「人員管理」重設密碼。
 *     (2026-12-06 以前是共用測試密碼;測試網址對外開放後改掉。既有的帳號用 scripts/lock-test-accounts.mjs 上鎖。)
 *
 * 讀 .env.local(正式站)與 .env.development.local(測試站)。金鑰不會印出來。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const PROD_REF = "sgeuznnfasrgxlsqzxpc";
const TEST_REF = "kpvszdxejuhtvmuifhdd";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const DRY = args.includes("--dry");
const storageArg = args.find((a) => a === "--storage" || a.startsWith("--storage="));

function readEnv(file) {
  const p = path.join(root, file);
  if (!fs.existsSync(p)) throw new Error(`找不到 ${file}`);
  const out = {};
  for (const line of fs.readFileSync(p, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

/** JWT 金鑰裡寫的 project ref(舊式 eyJ… 金鑰才有;讀不到回 null) */
function refOfKey(key) {
  try {
    return JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8")).ref ?? null;
  } catch {
    return null;
  }
}

function fail(msg) {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

const prodEnv = readEnv(".env.local");
const testEnv = readEnv(".env.development.local");

const prodUrl = prodEnv.NEXT_PUBLIC_SUPABASE_URL ?? "";
const testUrl = testEnv.NEXT_PUBLIC_SUPABASE_URL ?? "";
const prodKey = prodEnv.SUPABASE_SERVICE_ROLE_KEY ?? "";
const testKey = testEnv.SUPABASE_SERVICE_ROLE_KEY ?? "";

if (!prodUrl.includes(`${PROD_REF}.supabase.co`)) fail(".env.local 的網址不是正式站 — 不跑");
if (!testUrl.includes(`${TEST_REF}.supabase.co`)) fail(".env.development.local 的網址不是測試站 — 不跑");
if (!prodKey) fail(".env.local 沒有 SUPABASE_SERVICE_ROLE_KEY");
if (!testKey) fail(".env.development.local 還沒填測試站的 SUPABASE_SERVICE_ROLE_KEY(到 Supabase 後台 yumin-admin-test → Settings → API Keys 複製)");
if (refOfKey(prodKey) && refOfKey(prodKey) !== PROD_REF) fail(".env.local 的金鑰不是正式站的");
if (refOfKey(testKey) && refOfKey(testKey) !== TEST_REF) fail(".env.development.local 的金鑰不是測試站的(是不是貼成正式站的了?)");
if (testKey === prodKey) fail("兩邊的金鑰一樣 — 測試站的金鑰貼錯了");

/** 來源(正式站)只准讀:GET / HEAD,加上 storage 的「列出檔案」(它是 POST 但不改資料) */
const readOnlyFetch = (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  const method = (init.method ?? (typeof input === "string" ? "GET" : input.method) ?? "GET").toUpperCase();
  const isList = method === "POST" && /\/storage\/v1\/object\/list\//.test(url);
  if (method !== "GET" && method !== "HEAD" && !isList) {
    throw new Error(`已擋下對正式站的寫入請求:${method} ${new URL(url).pathname}`);
  }
  return fetch(input, init);
};

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const src = createClient(prodUrl, prodKey, { ...opts, global: { fetch: readOnlyFetch } });
const dst = createClient(testUrl, testKey, opts);

const log = (...a) => console.log(...a);

async function fetchAll(client, table, orderCol) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client.from(table).select("*").order(orderCol).range(from, from + 999);
    if (error) throw new Error(`讀 ${table} 失敗:${error.message}`);
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}

async function writeRows(table, rows, key, { overwrite = false } = {}) {
  let written = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500);
    const { error, count } = await dst
      .from(table)
      .upsert(batch, { onConflict: key, ignoreDuplicates: !overwrite, count: "exact" });
    if (error) throw new Error(`寫 ${table} 失敗:${error.message}`);
    written += count ?? 0;
  }
  return written;
}

async function listAllUsers(client) {
  const users = [];
  for (let page = 1; ; page += 1) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`讀帳號清單失敗:${error.message}`);
    users.push(...data.users);
    if (data.users.length < 1000) break;
  }
  return users;
}

async function copyAccounts() {
  const [srcUsers, dstUsers, profiles] = await Promise.all([
    listAllUsers(src),
    listAllUsers(dst),
    fetchAll(src, "profiles", "id"),
  ]);
  const have = new Set(dstUsers.map((u) => u.id));
  const haveEmail = new Set(dstUsers.map((u) => u.email));
  const profileIds = new Set(profiles.map((p) => p.id));
  const todo = srcUsers.filter((u) => profileIds.has(u.id) && !have.has(u.id));
  log(`帳號:正式站 ${srcUsers.length} 個,測試站已有 ${have.size} 個,要新建 ${todo.length} 個`);
  if (DRY) return;

  for (const u of todo) {
    if (haveEmail.has(u.email)) {
      log(`  跳過 ${u.email}(測試站已有同名帳號)`);
      continue;
    }
    const { error } = await dst.auth.admin.createUser({
      id: u.id,
      email: u.email,
      password: "Aa1!" + crypto.randomBytes(32).toString("base64url"),
      email_confirm: true,
      user_metadata: { full_name: u.user_metadata?.full_name ?? null },
    });
    if (error) throw new Error(`建帳號 ${u.email} 失敗:${error.message}`);
  }
  // trigger 建出來的 profiles 是「停用的現場人員」,用正式站的內容蓋過去
  const existing = new Set((await listAllUsers(dst)).map((u) => u.id));
  const n = await writeRows("profiles", profiles.filter((p) => existing.has(p.id)), "id", { overwrite: true });
  log(`  profiles 對齊 ${n} 列`);
}

/** [資料表, 衝突鍵, 排序欄, 選項] — 順序照外鍵相依 */
const TABLES = [
  ["cases", "id", "id"],
  ["tender_imports", "id", "id"],
  ["extra_contracts", "id", "id"],
  ["case_work_items", "id", "id", { sort: (a, b) => (a.depth ?? 0) - (b.depth ?? 0) }],
  ["daily_logs", "id", "id"],
  ["log_approvals", "id", "id"],
  ["daily_log_revisions", "id", "id"],
  ["field_reports", "id", "id"],
  ["attendance_events", "id", "id"],
  ["holidays", "holiday_date", "holiday_date", { overwrite: true }],
  ["app_settings", "key", "key", { overwrite: true }],
];

async function copyTables() {
  for (const [table, key, orderCol, o = {}] of TABLES) {
    const rows = await fetchAll(src, table, orderCol);
    if (o.sort) rows.sort(o.sort);
    if (DRY) {
      log(`${table}:${rows.length} 列`);
      continue;
    }
    const n = await writeRows(table, rows, key, { overwrite: o.overwrite });
    log(`${table}:正式站 ${rows.length} 列,寫入 ${n} 列${o.overwrite ? "(對齊)" : "(已有的跳過)"}`);
  }
}

async function listBucket(client, bucket) {
  const files = [];
  async function walk(prefix) {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await client.storage.from(bucket).list(prefix, { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
      if (error) throw new Error(`列出 ${bucket}/${prefix} 失敗:${error.message}`);
      for (const item of data) {
        const full = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.id === null) await walk(full);
        else files.push({ path: full, created_at: item.created_at, size: item.metadata?.size ?? 0, type: item.metadata?.mimetype });
      }
      if (data.length < 1000) break;
    }
  }
  await walk("");
  return files;
}

async function copyStorage(since) {
  const buckets = [
    ["fonts", null], // PDF 字型:沒有它測試站產不出 PDF,一律全搬
    ["signatures", since],
    ["daily-photos", since],
    ["daily-log-pdfs", since],
  ];
  for (const [bucket, from] of buckets) {
    const [srcFiles, dstFiles] = await Promise.all([listBucket(src, bucket), listBucket(dst, bucket)]);
    const have = new Set(dstFiles.map((f) => f.path));
    const todo = srcFiles.filter((f) => !have.has(f.path) && (!from || (f.created_at ?? "") >= from));
    const mb = (todo.reduce((s, f) => s + f.size, 0) / 1048576).toFixed(0);
    log(`${bucket}:正式站 ${srcFiles.length} 個檔,要複製 ${todo.length} 個(${mb} MB)${from ? `,${from} 之後的` : ""}`);
    if (DRY) continue;

    let done = 0;
    let failed = 0;
    const queue = [...todo];
    async function worker() {
      for (let f = queue.shift(); f; f = queue.shift()) {
        try {
          const dl = await src.storage.from(bucket).download(f.path);
          if (dl.error) throw dl.error;
          const up = await dst.storage.from(bucket).upload(f.path, dl.data, { contentType: f.type ?? dl.data.type, upsert: false });
          if (up.error && !/exists/i.test(up.error.message)) throw up.error;
          done += 1;
        } catch (e) {
          failed += 1;
          console.error(`  ✗ ${bucket}/${f.path}:${e.message ?? e}`);
        }
        if ((done + failed) % 100 === 0) log(`  … ${done + failed}／${todo.length}`);
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker));
    log(`  完成 ${done} 個${failed ? `,失敗 ${failed} 個(再跑一次會補)` : ""}`);
  }
}

log(`來源:正式站 ${PROD_REF}(只讀)  →  目的地:測試站 ${TEST_REF}${DRY ? "  [試跑,不寫入]" : ""}\n`);
try {
  await copyAccounts();
  await copyTables();
  if (storageArg) {
    const v = storageArg.includes("=") ? storageArg.split("=")[1] : "";
    const since =
      v === "all" ? null : /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : new Date(Date.now() - 45 * 86400_000).toISOString().slice(0, 10);
    log("");
    await copyStorage(since);
  } else {
    log("\n(沒有複製照片 / 簽名 / PDF — 要的話加 --storage)");
  }
  log("\n✓ 完成");
} catch (e) {
  fail(e.message ?? String(e));
}
