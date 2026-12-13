/**
 * 財務系統腳本(finance-upload-app.mjs / finance-import.mjs)共用:連線到**測試站**、讀程式裡的設定。
 *
 * 這兩支腳本目前只准對測試站動作(project ref 寫死)。財務系統上正式站是之後的事,
 * 到時候要 Evelyn 明確同意、另外開放,不是把這裡的檢查拿掉就好。
 * 金鑰從 .env.development.local 讀,不會印出來。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

export const TEST_REF = "kpvszdxejuhtvmuifhdd";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function refOfKey(key) {
  try {
    return JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8")).ref ?? null;
  } catch {
    return null;
  }
}

/** 測試站的 service role 連線;設定檔不是指到測試站就丟錯 */
export function testSiteClient() {
  const envPath = path.join(root, ".env.development.local");
  if (!fs.existsSync(envPath)) throw new Error("找不到 .env.development.local(測試站的連線設定)");
  const text = fs.readFileSync(envPath, "utf8");
  const get = (k) =>
    (text.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1] ?? "").trim().replace(/^["']|["']$/g, "");
  const url = get("NEXT_PUBLIC_SUPABASE_URL");
  const key = get("SUPABASE_SERVICE_ROLE_KEY");
  if (url !== `https://${TEST_REF}.supabase.co`) throw new Error("這個設定檔不是指到測試站,停止");
  const keyRef = refOfKey(key);
  if (!key || (keyRef && keyRef !== TEST_REF)) throw new Error("service role key 不是測試站的金鑰,停止");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** lib/finance/config.ts 裡的設定(腳本是 .mjs,不能直接 import .ts,所以用讀的;格式變了會直接丟錯) */
export function financeConfig() {
  const src = fs.readFileSync(path.join(root, "lib", "finance", "config.ts"), "utf8");
  const version = src.match(/export const FINANCE_APP_VERSION = "([^"]+)"/)?.[1];
  const block = src.match(/export const FINANCE_COLLECTIONS = \[([\s\S]*?)\] as const/)?.[1];
  const collections = block ? [...block.matchAll(/"([a-z][a-z0-9_]*)"/g)].map((m) => m[1]) : [];
  const appBucket = src.match(/export const FINANCE_APP_BUCKET = "([^"]+)"/)?.[1];
  if (!version || !appBucket || collections.length === 0) {
    throw new Error("讀不到 lib/finance/config.ts 的設定(版本 / 集合清單 / bucket)");
  }
  return { version, collections, appBucket };
}

/** 比對內容用:欄位順序不影響結果 */
export function stable(o) {
  if (o === null || typeof o !== "object") return JSON.stringify(o === undefined ? null : o);
  if (Array.isArray(o)) return "[" + o.map(stable).join(",") + "]";
  return (
    "{" +
    Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ":" + stable(o[k]))
      .join(",") +
    "}"
  );
}
