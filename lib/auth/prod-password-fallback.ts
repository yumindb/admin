import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/server";
import { PROD_SUPABASE_REF, supabaseRefFromUrl, supabaseTargetOf } from "@/lib/env-guard";

/**
 * 測試站專用:讓員工用**正式站的帳號密碼**登入測試站(2026-12-07,Evelyn:
 * 「真實員工都用他們的原密碼」— 不想讓現場的人多記一組密碼)。
 *
 * 密碼雜湊搬不過來(也不該搬),所以改成「登入當下向正式站確認」:
 *   1. 測試站自己的登入失敗
 *   2. 帳號在測試站存在、而且是啟用中 → 拿同一組帳密去正式站的登入服務驗證
 *   3. 正式站說對 → 把測試站這個帳號的密碼設成同一組,之後就直接在測試站登入,不再問正式站
 *
 * 只在「連著測試站資料庫」而且有設 LOGIN_FALLBACK_SUPABASE_URL / _ANON_KEY 時才動作;
 * 正式站上這個函式永遠回 false(lib/env-guard.ts 的建置檢查也不准 Production 帶這兩個變數)。
 *
 * 對正式站的影響:等同那個人在正式站登入一次(更新最後登入時間;驗證完立刻登出那個 session)。
 * 不讀、不寫正式站的任何資料表。猜密碼的次數限制由測試站自己的登入鎖定擋(呼叫端先查過鎖定)。
 *
 * 代價(寫在 docs/TEST-ENV.md):測試站的資料庫因此存有員工正式站密碼的雜湊 — 測試站的金鑰外流
 * 等於正式站的密碼有被離線破解的風險,所以測試站的金鑰要跟正式站一樣小心。
 */

export function prodFallbackConfig(env: Record<string, string | undefined> = process.env): {
  url: string;
  anonKey: string;
} | null {
  if (supabaseTargetOf(env.NEXT_PUBLIC_SUPABASE_URL) !== "test") return null;
  const url = (env.LOGIN_FALLBACK_SUPABASE_URL ?? "").trim();
  const anonKey = (env.LOGIN_FALLBACK_SUPABASE_ANON_KEY ?? "").trim();
  if (!url || !anonKey) return null;
  // 只認正式站;設成別的專案一律當沒設
  if (supabaseRefFromUrl(url) !== PROD_SUPABASE_REF) return null;
  return { url, anonKey };
}

/**
 * 回 true = 已經把測試站這個帳號的密碼同步成正式站那一組,呼叫端再登入一次就會成功。
 * 任何一步不成立(沒啟用、帳號不在測試站、已停用、正式站說密碼錯、同步失敗)都回 false,不丟錯。
 */
export async function syncPasswordFromProduction(email: string, password: string): Promise<boolean> {
  const config = prodFallbackConfig();
  if (!config) return false;

  try {
    const service = createServiceClient();

    // 測試站上要有這個帳號,而且是啟用中(早期的測試帳號在測試站已停用,不給進)
    let userId: string | null = null;
    for (let page = 1; page <= 10 && !userId; page++) {
      const { data, error } = await service.auth.admin.listUsers({ page, perPage: 200 });
      if (error) return false;
      userId = data.users.find((u) => (u.email ?? "").toLowerCase() === email.toLowerCase())?.id ?? null;
      if (data.users.length < 200) break;
    }
    if (!userId) return false;

    const { data: profile } = await service.from("profiles").select("is_active").eq("id", userId).maybeSingle();
    if (!profile?.is_active) return false;

    // 向正式站確認帳密(不存 session;驗證完就登出)
    const prod = createSupabaseClient(config.url, config.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data: signedIn, error: prodError } = await prod.auth.signInWithPassword({ email, password });
    if (prodError || !signedIn.session) return false;
    await prod.auth.signOut().catch(() => undefined);

    const { error: updateError } = await service.auth.admin.updateUserById(userId, { password });
    return !updateError;
  } catch {
    return false;
  }
}
