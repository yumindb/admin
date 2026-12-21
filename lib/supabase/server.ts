import { createServerClient } from "@supabase/ssr";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { MONITOR_HEADERS } from "@/lib/monitor/shared";
import { trackRequest } from "@/lib/monitor/server";

/**
 * 寫入資料庫時附上「是哪一次操作、誰按的」(migration-2.53)。
 *
 * service role 寫的資料,資料庫的留底 trigger 看不出是誰(auth.uid() 是空的),操作紀錄就變成「(系統)」。
 * 這兩個 header 是 proxy 驗過登入後貼的,trigger 只在 service role 連線時相信它,只用來記錄、不做授權。
 * 讀取(GET)、監控自己的寫入、不在 request 裡的背景工作都不附。
 */
const fetchWithActor: typeof fetch = async (input, init) => {
  const method = (init?.method ?? "GET").toUpperCase();
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (method === "GET" || method === "HEAD" || !url.includes("/rest/v1/")) return fetch(input, init);
  if (/\/rest\/v1\/(request_logs|error_logs|blocked_messages)\b/.test(url)) return fetch(input, init);
  try {
    const h = await headers();
    const rid = h.get(MONITOR_HEADERS.requestId);
    const uid = h.get(MONITOR_HEADERS.userId);
    if (rid || uid) {
      const merged = new Headers(init?.headers);
      if (rid) merged.set(MONITOR_HEADERS.requestId, rid);
      if (uid) merged.set(MONITOR_HEADERS.userId, uid);
      return fetch(input, { ...init, headers: merged });
    }
  } catch {
    // 不在 request 裡(排程、測試)— 照舊
  }
  return fetch(input, init);
};

/**
 * Service-role client — 繞過 RLS,只在 server actions / route handlers 用。
 * 用途：產 PDF 時要讀別人的日誌、寫 storage、發 signed URL。
 *
 * ⚠️ 鐵則：service-role key 只能在這個檔案匯出,不要傳到前端、不要在 client component import。
 */
export function createServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "createServiceClient: missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY env var"
    );
  }
  return createSupabaseClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: fetchWithActor },
  });
}

export async function createClient() {
  const cookieStore = await cookies();
  // 系統監控:幾乎每個頁面 / server action 都會建 user client,在這裡登記
  // 「這個 request 要記一筆 request_logs」(同一 request 只記一次、回應送完才寫,不影響速度)
  void trackRequest();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      // 寫入時附上這次操作的 id,留底的內容才對得回是哪一次操作
      global: { fetch: fetchWithActor },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // setAll called from a Server Component — middleware refreshes the session.
          }
        },
      },
    }
  );
}
