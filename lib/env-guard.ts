/**
 * 環境防呆:正式站與測試站共用同一個 Vercel 專案,靠「環境變數勾 Production 還是 Preview」分開。
 * 2026-12-02 發現那個勾選曾經全部勾錯(所有預覽網址都連著正式站資料庫)— 所以不能只靠勾選。
 *
 * 這裡把「哪個 Vercel 環境該連哪個資料庫」寫死,`next.config.ts` 在建置時呼叫 `checkDeployEnv`,
 * 對不上就讓建置失敗:設定勾錯的版本根本上不了線,而不是悄悄連錯資料庫。
 *
 * 兩個 project ref 不是機密(網址裡就有),見 docs/TEST-ENV.md。
 * ⚠ 這個檔被 next.config.ts 載入,不能 import 任何 `@/` 路徑或 server-only 的東西。
 */

export const PROD_SUPABASE_REF = "sgeuznnfasrgxlsqzxpc";
export const TEST_SUPABASE_REF = "kpvszdxejuhtvmuifhdd";

export type SupabaseTarget = "production" | "test" | "unknown";

/** https://<ref>.supabase.co → ref;看不懂回 null */
export function supabaseRefFromUrl(url: string | undefined | null): string | null {
  if (!url) return null;
  const m = /^https:\/\/([a-z0-9]{15,30})\.supabase\.co\/?$/i.exec(url.trim());
  return m ? m[1].toLowerCase() : null;
}

/**
 * Supabase 舊式金鑰是 JWT,payload 裡有 `ref`(屬於哪個專案)。
 * 新式金鑰(sb_secret_… / sb_publishable_…)沒有,回 null = 無法判斷。只解碼、不驗章、不輸出內容。
 */
export function supabaseRefFromKey(key: string | undefined | null): string | null {
  if (!key) return null;
  const parts = key.trim().split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { ref?: unknown };
    return typeof payload.ref === "string" ? payload.ref.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function supabaseTargetOf(url: string | undefined | null): SupabaseTarget {
  const ref = supabaseRefFromUrl(url);
  if (ref === PROD_SUPABASE_REF) return "production";
  if (ref === TEST_SUPABASE_REF) return "test";
  return "unknown";
}

type Env = Record<string, string | undefined>;

const has = (env: Env, key: string) => (env[key] ?? "").trim() !== "";

/**
 * 回傳所有不對的地方(中文,可直接印在建置紀錄裡);空陣列 = 沒問題。
 * 只在 Vercel 上建置時檢查(VERCEL_ENV = production / preview);本機與 CI 不管 — 本機另有色條提醒。
 */
export function checkDeployEnv(env: Env): string[] {
  const vercelEnv = env.VERCEL_ENV;
  if (vercelEnv !== "production" && vercelEnv !== "preview") return [];

  const isProd = vercelEnv === "production";
  const want = isProd ? PROD_SUPABASE_REF : TEST_SUPABASE_REF;
  const wantName = isProd ? "正式站" : "測試站";
  const where = isProd ? "Production" : "Preview";
  const problems: string[] = [];

  const urlRef = supabaseRefFromUrl(env.NEXT_PUBLIC_SUPABASE_URL);
  if (urlRef !== want) {
    problems.push(
      `${where} 的 NEXT_PUBLIC_SUPABASE_URL 應該指向${wantName}資料庫(${want}),現在是 ${urlRef ?? "空的或看不懂"}`,
    );
  }

  for (const key of ["NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"] as const) {
    const ref = supabaseRefFromKey(env[key]);
    // 新式金鑰看不出屬於哪個專案 → 不擋(ref = null)
    if (ref && ref !== want) {
      problems.push(`${where} 的 ${key} 是另一個資料庫(${ref})的金鑰,應該用${wantName}(${want})的`);
    }
  }

  if (isProd) {
    if (!has(env, "SUPABASE_SERVICE_ROLE_KEY")) {
      problems.push("Production 沒有 SUPABASE_SERVICE_ROLE_KEY(登入、簽核、PDF 都會壞)");
    }
    if (has(env, "NEXT_PUBLIC_ENV_LABEL")) {
      problems.push("Production 不該有 NEXT_PUBLIC_ENV_LABEL(那是測試站的標示,只勾 Preview)");
    }
    // 「用正式站密碼登入測試站」只給測試站用(lib/auth/prod-password-fallback.ts)
    for (const key of ["LOGIN_FALLBACK_SUPABASE_URL", "LOGIN_FALLBACK_SUPABASE_ANON_KEY"]) {
      if (has(env, key)) problems.push(`Production 不該有 ${key}(只勾 Preview)`);
    }
  } else {
    // 測試站向正式站確認密碼:有設的話一定要指向正式站,而且兩個變數要成對
    const fbUrl = has(env, "LOGIN_FALLBACK_SUPABASE_URL");
    const fbKey = has(env, "LOGIN_FALLBACK_SUPABASE_ANON_KEY");
    if (fbUrl !== fbKey) {
      problems.push("Preview 的 LOGIN_FALLBACK_SUPABASE_URL 與 LOGIN_FALLBACK_SUPABASE_ANON_KEY 要一起設或都不設");
    }
    if (fbUrl && supabaseRefFromUrl(env.LOGIN_FALLBACK_SUPABASE_URL) !== PROD_SUPABASE_REF) {
      problems.push(`Preview 的 LOGIN_FALLBACK_SUPABASE_URL 應該指向正式站(${PROD_SUPABASE_REF})`);
    }
    const fbKeyRef = supabaseRefFromKey(env.LOGIN_FALLBACK_SUPABASE_ANON_KEY);
    if (fbKeyRef && fbKeyRef !== PROD_SUPABASE_REF) {
      problems.push("Preview 的 LOGIN_FALLBACK_SUPABASE_ANON_KEY 不是正式站的金鑰");
    }
    // 測試站不能發 LINE 給真人、也不跑排程
    for (const key of ["LINE_CHANNEL_ACCESS_TOKEN", "LINE_CHANNEL_SECRET", "CRON_SECRET"]) {
      if (has(env, key)) problems.push(`Preview 不該有 ${key}(只勾 Production)`);
    }
  }

  return problems;
}

/** next.config.ts 用:有問題就丟錯,建置失敗 */
export function assertDeployEnv(env: Env): void {
  const problems = checkDeployEnv(env);
  if (problems.length === 0) return;
  throw new Error(
    [
      "",
      "環境變數設定不對,停止建置(到 Vercel → Settings → Environment Variables 修正勾選範圍):",
      ...problems.map((p) => `  - ${p}`),
      "說明見 docs/TEST-ENV.md。",
      "",
    ].join("\n"),
  );
}
