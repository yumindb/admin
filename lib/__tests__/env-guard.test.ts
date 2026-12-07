import { describe, expect, it } from "vitest";
import {
  PROD_SUPABASE_REF,
  TEST_SUPABASE_REF,
  assertDeployEnv,
  checkDeployEnv,
  supabaseRefFromKey,
  supabaseRefFromUrl,
  supabaseTargetOf,
} from "../env-guard";
import { prodFallbackConfig } from "../auth/prod-password-fallback";

/** 假的 JWT(只有 payload 有意義;不是真的金鑰) */
function fakeKey(ref: string, role = "service_role"): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ iss: "supabase", ref, role })}.sig`;
}

const url = (ref: string) => `https://${ref}.supabase.co`;

const PROD = {
  VERCEL_ENV: "production",
  NEXT_PUBLIC_SUPABASE_URL: url(PROD_SUPABASE_REF),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: fakeKey(PROD_SUPABASE_REF, "anon"),
  SUPABASE_SERVICE_ROLE_KEY: fakeKey(PROD_SUPABASE_REF),
  LINE_CHANNEL_ACCESS_TOKEN: "x",
  LINE_CHANNEL_SECRET: "x",
  CRON_SECRET: "x",
};

const PREVIEW = {
  VERCEL_ENV: "preview",
  NEXT_PUBLIC_SUPABASE_URL: url(TEST_SUPABASE_REF),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: fakeKey(TEST_SUPABASE_REF, "anon"),
  SUPABASE_SERVICE_ROLE_KEY: fakeKey(TEST_SUPABASE_REF),
  NEXT_PUBLIC_ENV_LABEL: "測試站",
};

describe("解析 project ref", () => {
  it("從網址與金鑰讀出 ref", () => {
    expect(supabaseRefFromUrl(url(PROD_SUPABASE_REF))).toBe(PROD_SUPABASE_REF);
    expect(supabaseRefFromUrl("https://example.com")).toBeNull();
    expect(supabaseRefFromUrl(undefined)).toBeNull();
    expect(supabaseRefFromKey(fakeKey(TEST_SUPABASE_REF))).toBe(TEST_SUPABASE_REF);
  });
  it("新式金鑰、亂碼都回 null,不丟錯", () => {
    expect(supabaseRefFromKey("sb_secret_abc123")).toBeNull();
    expect(supabaseRefFromKey("a.b.c")).toBeNull();
    expect(supabaseRefFromKey("")).toBeNull();
  });
  it("supabaseTargetOf", () => {
    expect(supabaseTargetOf(url(PROD_SUPABASE_REF))).toBe("production");
    expect(supabaseTargetOf(url(TEST_SUPABASE_REF))).toBe("test");
    expect(supabaseTargetOf("https://abcdefghijklmnopqrst.supabase.co")).toBe("unknown");
  });
});

describe("建置時的環境檢查", () => {
  it("設定正確的 Production / Preview 都通過", () => {
    expect(checkDeployEnv(PROD)).toEqual([]);
    expect(checkDeployEnv(PREVIEW)).toEqual([]);
    expect(() => assertDeployEnv(PROD)).not.toThrow();
  });

  it("本機、CI(沒有 VERCEL_ENV)不檢查", () => {
    expect(checkDeployEnv({ NEXT_PUBLIC_SUPABASE_URL: url(PROD_SUPABASE_REF) })).toEqual([]);
    expect(checkDeployEnv({ VERCEL_ENV: "development" })).toEqual([]);
  });

  it("Preview 連到正式站資料庫 → 擋(2026-12-02 以前的狀態)", () => {
    const problems = checkDeployEnv({ ...PROD, VERCEL_ENV: "preview" });
    expect(problems.length).toBeGreaterThanOrEqual(3);
    expect(problems.join("\n")).toContain("NEXT_PUBLIC_SUPABASE_URL");
    expect(problems.join("\n")).toContain("LINE_CHANNEL_ACCESS_TOKEN");
    expect(() => assertDeployEnv({ ...PROD, VERCEL_ENV: "preview" })).toThrow(/停止建置/);
  });

  it("測試站金鑰被勾到 Production → 擋", () => {
    const problems = checkDeployEnv({ ...PROD, SUPABASE_SERVICE_ROLE_KEY: fakeKey(TEST_SUPABASE_REF) });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("SUPABASE_SERVICE_ROLE_KEY");
  });

  it("Production 連到測試站、或帶著測試站標示 → 擋", () => {
    expect(checkDeployEnv({ ...PROD, NEXT_PUBLIC_SUPABASE_URL: url(TEST_SUPABASE_REF) })).toHaveLength(1);
    expect(checkDeployEnv({ ...PROD, NEXT_PUBLIC_ENV_LABEL: "測試站" })).toHaveLength(1);
  });

  it("Production 少了 service role key → 擋;Preview 少了只是登不進去,不擋建置", () => {
    expect(checkDeployEnv({ ...PROD, SUPABASE_SERVICE_ROLE_KEY: undefined })).toHaveLength(1);
    expect(checkDeployEnv({ ...PREVIEW, SUPABASE_SERVICE_ROLE_KEY: undefined })).toEqual([]);
  });

  it("新式金鑰看不出專案 → 不擋", () => {
    expect(checkDeployEnv({ ...PROD, SUPABASE_SERVICE_ROLE_KEY: "sb_secret_xxx" })).toEqual([]);
  });

  it("錯誤訊息不會把金鑰內容印出來", () => {
    const secret = fakeKey(TEST_SUPABASE_REF);
    const text = checkDeployEnv({ ...PROD, SUPABASE_SERVICE_ROLE_KEY: secret }).join("\n");
    expect(text).not.toContain(secret);
    expect(text).not.toContain(secret.split(".")[1]);
  });
});

describe("用正式站密碼登入測試站(LOGIN_FALLBACK_*)", () => {
  const FB = {
    LOGIN_FALLBACK_SUPABASE_URL: url(PROD_SUPABASE_REF),
    LOGIN_FALLBACK_SUPABASE_ANON_KEY: fakeKey(PROD_SUPABASE_REF, "anon"),
  };

  it("Preview 可以帶,而且一定要指向正式站、成對出現", () => {
    expect(checkDeployEnv({ ...PREVIEW, ...FB })).toEqual([]);
    expect(checkDeployEnv({ ...PREVIEW, LOGIN_FALLBACK_SUPABASE_URL: FB.LOGIN_FALLBACK_SUPABASE_URL })).toHaveLength(1);
    expect(
      checkDeployEnv({ ...PREVIEW, ...FB, LOGIN_FALLBACK_SUPABASE_URL: url(TEST_SUPABASE_REF) }).join("\n"),
    ).toContain("應該指向正式站");
    expect(
      checkDeployEnv({ ...PREVIEW, ...FB, LOGIN_FALLBACK_SUPABASE_ANON_KEY: fakeKey(TEST_SUPABASE_REF, "anon") }),
    ).toHaveLength(1);
  });

  it("Production 不准帶", () => {
    expect(checkDeployEnv({ ...PROD, ...FB })).toHaveLength(2);
  });

  it("只有連著測試站資料庫、兩個變數都有、而且指向正式站時才啟用", () => {
    const test = { NEXT_PUBLIC_SUPABASE_URL: url(TEST_SUPABASE_REF), ...FB };
    expect(prodFallbackConfig(test)).toEqual({
      url: FB.LOGIN_FALLBACK_SUPABASE_URL,
      anonKey: FB.LOGIN_FALLBACK_SUPABASE_ANON_KEY,
    });
    // 正式站上就算有人把變數加進去也不啟用
    expect(prodFallbackConfig({ NEXT_PUBLIC_SUPABASE_URL: url(PROD_SUPABASE_REF), ...FB })).toBeNull();
    expect(prodFallbackConfig({ NEXT_PUBLIC_SUPABASE_URL: url(TEST_SUPABASE_REF) })).toBeNull();
    expect(
      prodFallbackConfig({ ...test, LOGIN_FALLBACK_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co" }),
    ).toBeNull();
  });
});
