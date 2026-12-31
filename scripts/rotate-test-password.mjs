#!/usr/bin/env node
/**
 * 換掉測試站九個假帳號的共用密碼(docs/TEST-ENV.md)。只對測試站動作 — project ref 寫死。
 *
 *   node scripts/rotate-test-password.mjs              產生一組新的隨機密碼
 *   node scripts/rotate-test-password.mjs --from-file  用你自己寫在設定檔裡的密碼
 *
 * 設定檔 = 主資料夾(不是 worktree)的 .env.development.local,那一行是 TEST_ACCOUNT_PASSWORD。
 * --from-file:先在那一行寫好新密碼、存檔,再跑 — 只改檔案不跑這支,登入密碼不會變(真正的密碼在測試站資料庫)。
 * 兩種都會:設到九個假帳號上 → 寫回設定檔 → 同步到各個 worktree 裡的副本。密碼不會印出來。
 * 什麼時候跑:密碼外流(貼到對話、截圖、被印進工具輸出)、或有人不該再用測試帳號的時候。
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const TEST_REF = "kpvszdxejuhtvmuifhdd";
const TEST_USERNAMES = ["boss", "acct", "reviewer", "supa", "supb", "fieldc", "officed", "officee", "officef"];

const ENV_FILE = ".env.development.local";
const PASSWORD_LINE = /^TEST_ACCOUNT_PASSWORD=.*$/m;
const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fromFile = process.argv.includes("--from-file");

/** 所有 worktree 的根目錄,第一個是主資料夾(git 固定這樣排) */
function worktreeRoots() {
  const out = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: here, encoding: "utf8" });
  return out
    .split(/\r?\n/)
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length));
}

function readEnv(text, k) {
  return (text.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1] ?? "").trim().replace(/^["']|["']$/g, "");
}

/** 自己取的密碼:測試網址是公開的,太好猜的不收;env 檔會讀錯的字元(空白、#、$、引號)也不收 */
function problemWith(pw) {
  if (!pw) return "TEST_ACCOUNT_PASSWORD 那一行是空的";
  if (!/^[A-Za-z0-9._@!-]+$/.test(pw)) return "只能用英文、數字和 - _ . @ ! 這幾個符號,不能有空白或中文";
  if (pw.length < 8) return "至少要 8 個字";
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return "要同時有英文和數字";
  if (/password|passw0rd|qwerty|abc123|1234|0000|1111|8888/i.test(pw)) {
    return "太好猜了(password、1234、8888 這類),換一組";
  }
  if (TEST_USERNAMES.some((n) => pw.toLowerCase().startsWith(n))) return "不要用帳號名稱開頭,太好猜";
  return null;
}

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
  const [mainRoot, ...others] = worktreeRoots();
  const envPath = path.join(mainRoot, ENV_FILE);
  if (!fs.existsSync(envPath)) return stop(`找不到 ${envPath}`);
  const text = fs.readFileSync(envPath, "utf8");
  const get = (k) => readEnv(text, k);
  const url = get("NEXT_PUBLIC_SUPABASE_URL");
  const key = get("SUPABASE_SERVICE_ROLE_KEY");
  if (url !== `https://${TEST_REF}.supabase.co`) return stop("這個設定檔不是指到測試站,停止");
  const keyRef = refOfKey(key);
  if (!key || (keyRef && keyRef !== TEST_REF)) return stop("service role key 不是測試站的金鑰,停止");
  if (!PASSWORD_LINE.test(text)) return stop(`${ENV_FILE} 沒有 TEST_ACCOUNT_PASSWORD 這一行`);

  // worktree 裡的副本:只收同樣指到測試站、而且有這一行的
  const copies = others
    .map((r) => path.join(r, ENV_FILE))
    .filter((f) => fs.existsSync(f))
    .map((file) => ({ file, text: fs.readFileSync(file, "utf8") }))
    .filter((c) => readEnv(c.text, "NEXT_PUBLIC_SUPABASE_URL") === url && PASSWORD_LINE.test(c.text));

  if (fromFile) {
    const problem = problemWith(get("TEST_ACCOUNT_PASSWORD"));
    if (problem) return stop(`${problem}。改好 ${envPath} 再跑一次(還沒有改任何帳號)`);
    // 副本都還是同一組 = 檔案沒有真的改到,多半是忘了存檔
    if (copies.length > 0 && copies.every((c) => readEnv(c.text, "TEST_ACCOUNT_PASSWORD") === get("TEST_ACCOUNT_PASSWORD"))) {
      return stop(`檔案裡的密碼跟原本一樣 — 是不是還沒存檔?改的是這一個檔嗎:${envPath}(還沒有改任何帳號)`);
    }
  }

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (error) return stop("讀取帳號失敗:" + error.message);
  const targets = data.users.filter((u) => TEST_USERNAMES.includes((u.email ?? "").split("@")[0]));
  if (targets.length !== TEST_USERNAMES.length) {
    return stop(`預期 ${TEST_USERNAMES.length} 個假帳號,實際找到 ${targets.length} 個,停止(沒有改任何東西)`);
  }

  const password = fromFile ? get("TEST_ACCOUNT_PASSWORD") : newPassword();
  const failed = [];
  for (const u of targets) {
    const { error: e } = await db.auth.admin.updateUserById(u.id, { password });
    if (e) failed.push(`${(u.email ?? "").split("@")[0]}:${e.message}`);
  }
  if (failed.length > 0) {
    for (const f of failed) console.error(`  ${f}`);
    return stop("有帳號沒換成功,現在九個帳號的密碼可能不一樣 — 修好後再跑一次,會全部重新設定");
  }

  const line = `TEST_ACCOUNT_PASSWORD=${password}`;
  if (!fromFile) fs.writeFileSync(envPath, text.replace(PASSWORD_LINE, () => line));
  for (const c of copies) fs.writeFileSync(c.file, c.text.replace(PASSWORD_LINE, () => line));
  console.log(`已換掉 ${targets.length} 個假帳號的密碼,並同步 ${copies.length} 份副本。密碼在 ${envPath}(這裡不顯示)`);
}

await main();
