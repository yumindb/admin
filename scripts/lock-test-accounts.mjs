#!/usr/bin/env node
/**
 * 測試站帳號上鎖(docs/TEST-ENV.md)。只對測試站動作 — project ref 寫死,對不上就不跑。
 *
 *   node scripts/lock-test-accounts.mjs --dry   只列出會動哪些帳號
 *   node scripts/lock-test-accounts.mjs         執行
 *
 * 為什麼:測試站有從正式站複製來的真實帳號(真實姓名、手寫簽名都看得到)。
 * 測試網址對外開放之後,只剩系統自己的帳號密碼在擋,所以:
 *   - 九個假帳號(boss / acct / …)維持測試站共用密碼(.env.development.local 的 TEST_ACCOUNT_PASSWORD),
 *     給 Evelyn 與 Phil 測試用。
 *   - 其餘帳號(從正式站複製來的)各換成一組**沒有人知道**的隨機密碼:資料照樣在、畫面照樣顯示,
 *     但沒人能用他們的身分登入。要用某個真實帳號的身分測試時,用 boss 到「人員管理」重設那個帳號的密碼。
 *
 * 可以重複跑(每跑一次,真實帳號就再換一組新的隨機密碼)。密碼不會印出來、不會存檔。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const TEST_REF = "kpvszdxejuhtvmuifhdd";
const PROD_REF = "sgeuznnfasrgxlsqzxpc";
/** 測試用的假帳號(登入帳號 = @ 前面那段);清單以外的一律上鎖 */
const TEST_USERNAMES = new Set([
  "boss",
  "acct",
  "reviewer",
  "supa",
  "supb",
  "fieldc",
  "officed",
  "officee",
  "officef",
]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DRY = process.argv.includes("--dry");

function fail(msg) {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

function readEnv(file) {
  const p = path.join(root, file);
  if (!fs.existsSync(p)) fail(`找不到 ${file}`);
  const out = {};
  for (const line of fs.readFileSync(p, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

function refOfKey(key) {
  try {
    return JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8")).ref ?? null;
  } catch {
    return null;
  }
}

const env = readEnv(".env.development.local");
const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
if (url.includes(PROD_REF)) fail(".env.development.local 指到正式站,停止。這支只能對測試站跑");
if (url !== `https://${TEST_REF}.supabase.co`) fail(`.env.development.local 的網址不是測試站(${TEST_REF})`);
if (!key) fail(".env.development.local 沒有 SUPABASE_SERVICE_ROLE_KEY");
const keyRef = refOfKey(key);
if (keyRef && keyRef !== TEST_REF) fail("service role key 不是測試站的金鑰");

const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const users = [];
for (let page = 1; page <= 20; page++) {
  const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
  if (error) fail("讀取帳號失敗:" + error.message);
  users.push(...data.users);
  if (data.users.length < 200) break;
}

const keep = [];
const lock = [];
for (const u of users) {
  const username = (u.email ?? "").split("@")[0].toLowerCase();
  (TEST_USERNAMES.has(username) ? keep : lock).push({ id: u.id, username });
}

console.log(`測試站共 ${users.length} 個帳號`);
console.log(`  維持測試密碼(${keep.length}):${keep.map((u) => u.username).sort().join("、")}`);
console.log(`  換成隨機密碼(${lock.length}):${lock.map((u) => u.username).sort().join("、")}`);

if (keep.length !== TEST_USERNAMES.size) {
  console.log(`  ⚠ 預期 ${TEST_USERNAMES.size} 個假帳號,實際找到 ${keep.length} 個`);
}
if (DRY) {
  console.log("(--dry:沒有寫入)");
} else {
  let done = 0;
  const failed = [];
  for (const u of lock) {
    // 32 bytes 隨機;加上固定的四類字元前綴,免得哪天密碼規則要求大小寫數字符號
    const password = "Aa1!" + crypto.randomBytes(32).toString("base64url");
    const { error } = await db.auth.admin.updateUserById(u.id, { password });
    if (error) failed.push(`${u.username}:${error.message}`);
    else done += 1;
  }
  console.log(`已上鎖 ${done} 個帳號`);
  if (failed.length > 0) {
    console.error(`✗ 有 ${failed.length} 個失敗:`);
    for (const f of failed) console.error(`  ${f}`);
    process.exitCode = 1;
  } else {
    console.log("✓ 完成");
  }
}
