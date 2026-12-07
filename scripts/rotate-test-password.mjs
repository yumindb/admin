#!/usr/bin/env node
/**
 * 換掉測試站九個假帳號的共用密碼(docs/TEST-ENV.md)。只對測試站動作 — project ref 寫死。
 *
 *   node scripts/rotate-test-password.mjs
 *
 * 產生一組新的隨機密碼 → 設到九個假帳號上 → 寫回 .env.development.local 的 TEST_ACCOUNT_PASSWORD。
 * 密碼不會印出來;要用的時候打開 .env.development.local 看。
 * 什麼時候跑:密碼外流(貼到對話、截圖、被印進工具輸出)、或有人不該再用測試帳號的時候。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const TEST_REF = "kpvszdxejuhtvmuifhdd";
const TEST_USERNAMES = ["boss", "acct", "reviewer", "supa", "supb", "fieldc", "officed", "officee", "officef"];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = path.join(root, ".env.development.local");

function stop(msg) {
  console.error(`✗ ${msg}`);
  process.exitCode = 1;
}

function refOfKey(key) {
  try {
    return JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8")).ref ?? null;
  } catch {
    return null;
  }
}

/** 20 個字:大小寫英數,保證四類都有(結尾固定帶一個符號),不含 env 檔會出問題的字元 */
function newPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  for (;;) {
    let out = "";
    for (const b of crypto.randomBytes(19)) out += alphabet[b % alphabet.length];
    if (/[A-Z]/.test(out) && /[a-z]/.test(out) && /[0-9]/.test(out)) return out + "-";
  }
}

async function main() {
  if (!fs.existsSync(envPath)) return stop("找不到 .env.development.local");
  const text = fs.readFileSync(envPath, "utf8");
  const get = (k) => (text.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1] ?? "").trim().replace(/^["']|["']$/g, "");
  const url = get("NEXT_PUBLIC_SUPABASE_URL");
  const key = get("SUPABASE_SERVICE_ROLE_KEY");
  if (url !== `https://${TEST_REF}.supabase.co`) return stop("這個設定檔不是指到測試站,停止");
  const keyRef = refOfKey(key);
  if (!key || (keyRef && keyRef !== TEST_REF)) return stop("service role key 不是測試站的金鑰,停止");
  if (!/^TEST_ACCOUNT_PASSWORD=/m.test(text)) return stop(".env.development.local 沒有 TEST_ACCOUNT_PASSWORD 這一行");

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (error) return stop("讀取帳號失敗:" + error.message);
  const targets = data.users.filter((u) => TEST_USERNAMES.includes((u.email ?? "").split("@")[0]));
  if (targets.length !== TEST_USERNAMES.length) {
    return stop(`預期 ${TEST_USERNAMES.length} 個假帳號,實際找到 ${targets.length} 個,停止(沒有改任何東西)`);
  }

  const password = newPassword();
  const failed = [];
  for (const u of targets) {
    const { error: e } = await db.auth.admin.updateUserById(u.id, { password });
    if (e) failed.push(`${(u.email ?? "").split("@")[0]}:${e.message}`);
  }
  if (failed.length > 0) {
    for (const f of failed) console.error(`  ${f}`);
    return stop("有帳號沒換成功,設定檔沒有更新 — 修好後再跑一次(會全部換成另一組新的)");
  }

  fs.writeFileSync(envPath, text.replace(/^TEST_ACCOUNT_PASSWORD=.*$/m, `TEST_ACCOUNT_PASSWORD=${password}`));
  console.log(`已換掉 ${targets.length} 個假帳號的密碼,新密碼寫在 .env.development.local 的 TEST_ACCOUNT_PASSWORD(這裡不顯示)`);
}

await main();
