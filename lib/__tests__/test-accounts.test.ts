import { afterEach, describe, expect, it, vi } from "vitest";
import { usernameToEmail } from "@/lib/auth/username";
import { TEST_ACCOUNTS, currentTestAccount, findTestAccount, testSwitchEnabled } from "@/lib/test-accounts";

const TEST_URL = "https://kpvszdxejuhtvmuifhdd.supabase.co";
const PROD_URL = "https://sgeuznnfasrgxlsqzxpc.supabase.co";

afterEach(() => void vi.unstubAllEnvs());

describe("測試站切換身分", () => {
  it("連著測試站資料庫:測試帳號看得到選單,其他人看不到", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", TEST_URL);
    expect(testSwitchEnabled()).toBe(true);
    for (const a of TEST_ACCOUNTS) expect(currentTestAccount(usernameToEmail(a.username))?.username).toBe(a.username);
    for (const other of ["admin", "boss2", "xboss", ""]) expect(currentTestAccount(usernameToEmail(other))).toBeNull();
    expect(currentTestAccount(null)).toBeNull();
    expect(currentTestAccount("boss@example.com")?.username ?? null).toBeNull();
  });

  it("連著正式站或認不出來的資料庫:完全沒有", () => {
    for (const url of [PROD_URL, "https://something-else.supabase.co", ""]) {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
      expect(testSwitchEnabled(), url).toBe(false);
      expect(currentTestAccount(usernameToEmail("boss")), url).toBeNull();
    }
  });

  it("只認名單上的帳號字串", () => {
    expect(findTestAccount("boss")?.name).toBe("測試老闆");
    for (const bad of ["Boss", "admin", null, undefined, 1, {}, ["boss"]]) expect(findTestAccount(bad)).toBeNull();
  });
});
