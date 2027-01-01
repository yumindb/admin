import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { todayLocalDate } from "@/lib/daily-log";
import { createServiceClient } from "@/lib/supabase/server";
import { loadByToken, type Onboarding } from "./data";
import { LINK_TRIES, isFilling } from "./rules";

/**
 * 新人用報到連結進來的那一次(不用登入)。
 *
 *   連結的代碼(48 個字的亂數)→ 輸手機末 4 碼 → 資料庫發一組通行碼,放在 httpOnly cookie(只在 /join 底下送)。
 * 每個動作都要「代碼 + cookie」對得上同一位,而且還在填寫階段、連結沒過期。
 * 送出、換連結、換手機之後通行碼就失效。
 */
const COOKIE = "ym_join";
const TOKEN = /^[0-9a-f]{48}$/;

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export type JoinGate =
  | { state: "gone" | "sent" | "locked" | "ask" }
  /** 輸過末 4 碼了 */
  | { state: "open"; row: Onboarding };

export async function joinGate(token: string): Promise<JoinGate> {
  const row = TOKEN.test(token) ? await loadByToken(token) : null;
  if (!row || row.status === "no_show") return { state: "gone" };
  if (!isFilling(row.status)) return { state: "sent" };
  if (row.link_to < todayLocalDate()) return { state: "gone" };
  const pass = (await cookies()).get(COOKIE)?.value ?? "";
  if (row.pass && same(pass, row.pass)) return { state: "open", row };
  return { state: row.tries >= LINK_TRIES ? "locked" : "ask" };
}

/** server action 開頭呼叫:不是本人、已經送出、過期都丟出寫給人看的句子 */
export async function requireGuest(token: string): Promise<Onboarding> {
  const gate = await joinGate(token);
  if (gate.state === "open") return gate.row;
  if (gate.state === "sent") throw new Error("已經送出了，要改請聯絡公司");
  if (gate.state === "ask") throw new Error("太久沒動，請重新整理再輸一次手機末 4 碼");
  throw new Error("這個連結不能用了，請聯絡公司");
}

export async function openWith(token: string, last4: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const gone = { ok: false as const, error: "這個連結不能用了，請聯絡公司" };
  if (!TOKEN.test(token)) return gone;
  const { data, error } = await createServiceClient().rpc("open_onboarding", { p_token: token, p_last4: last4 });
  if (error) return { ok: false, error: "現在連不上，請再試一次" };
  const r = data as { pass?: string; error?: string; left?: number };
  if (r.pass) {
    (await cookies()).set(COOKIE, r.pass, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/join",
      maxAge: 12 * 3600,
    });
    return { ok: true };
  }
  if (r.error === "wrong") return { ok: false, error: `末 4 碼不對，還可以試 ${r.left} 次` };
  if (r.error === "locked") return { ok: false, error: "試太多次，連結已經鎖住，請聯絡公司重新給一個" };
  return r.error === "sent" ? { ok: false, error: "已經送出了，要改請聯絡公司" } : gone;
}
