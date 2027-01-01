import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createServiceClient } from "@/lib/supabase/server";
import type { Secret } from "./rules";

/**
 * 身分證號碼、薪水帳戶、健康資料的加密(AES-256-GCM)。只有伺服器用。
 *
 * 金鑰在資料庫的 Vault(hr_data_key),只有 service role 拿得到;每日備份只備份 public schema,
 * 所以備份檔裡只有加密過的內容。金鑰不見就解不開 — 正式站要另外存一份(docs/BACKUP.md)。
 */
const VERSION = "v1";
let cached: Promise<Buffer> | null = null;

async function readKey(): Promise<Buffer> {
  const { data, error } = await createServiceClient().rpc("hr_data_key");
  if (error || typeof data !== "string") throw new Error("讀不到個資的加密金鑰，請先跟系統管理員說");
  const key = Buffer.from(data, "base64");
  if (key.length !== 32) throw new Error("個資的加密金鑰不對，請先跟系統管理員說");
  return key;
}

function dataKey(): Promise<Buffer> {
  cached ??= readKey().catch((e) => {
    cached = null; // 一時讀不到,下次再試
    throw e;
  });
  return cached;
}

export function sealWith(key: Buffer, secret: Secret): string | null {
  const kept = Object.fromEntries(Object.entries(secret).filter(([, v]) => v));
  if (Object.keys(kept).length === 0) return null;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(JSON.stringify(kept), "utf8"), c.final()]);
  return `${VERSION}.${Buffer.concat([iv, c.getAuthTag(), body]).toString("base64")}`;
}

export function unsealWith(key: Buffer, sealed: string): Secret {
  const [version, text] = sealed.split(".");
  if (version !== VERSION || !text) throw new Error("個資的格式看不懂");
  const raw = Buffer.from(text, "base64");
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8")) as Secret;
}

export async function seal(secret: Secret): Promise<string | null> {
  return sealWith(await dataKey(), secret);
}
/** 沒填過 = 空的 */
export async function unseal(sealed: string | null | undefined): Promise<Secret> {
  return sealed ? unsealWith(await dataKey(), sealed) : {};
}
