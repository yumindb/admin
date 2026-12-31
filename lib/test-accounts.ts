import { emailToUsername } from "@/lib/auth/username";
import { supabaseTargetOf } from "@/lib/env-guard";

/**
 * 測試站的「切換身分」(2026-12-31)— 試用的人不用一直登出登入,就能看每個角色的畫面。
 *
 * 只在這九個測試帳號之間切換,而且要連著測試站資料庫才有:
 *   - 用自己的帳號登入的同事看不到這個選單,也沒有人能從這裡切進同事的帳號
 *   - 正式站沒有這個功能(testSwitchEnabled 看的是實際連到哪個資料庫)
 * 切換 = 真的登入成那個帳號,看到、能做的事跟那個人一模一樣。
 * 畫面 components/test-account-bar.tsx,動作 app/(app)/test-account-actions.ts,兩邊都問這裡。
 */
export const TEST_ACCOUNTS = [
  { username: "boss", name: "測試老闆", role: "核定人" },
  { username: "acct", name: "測試會計", role: "辦公室助理" },
  { username: "officed", name: "測試助理D", role: "辦公室助理" },
  { username: "officee", name: "測試助理E", role: "辦公室助理" },
  { username: "officef", name: "測試助理F", role: "辦公室助理" },
  { username: "supa", name: "測試主任A", role: "工地主任" },
  { username: "supb", name: "測試主任B", role: "工地主任" },
  { username: "fieldc", name: "測試現場C", role: "現場人員" },
  { username: "reviewer", name: "測試審閱", role: "審閱人" },
] as const;

export type TestAccount = (typeof TEST_ACCOUNTS)[number];

export function testSwitchEnabled(): boolean {
  return supabaseTargetOf(process.env.NEXT_PUBLIC_SUPABASE_URL) === "test";
}

export function findTestAccount(username: unknown): TestAccount | null {
  return TEST_ACCOUNTS.find((a) => a.username === username) ?? null;
}

/** 現在登入的是哪一個測試帳號;不是測試帳號、或不在測試站 → null(不出現切換選單) */
export function currentTestAccount(email: string | null | undefined): TestAccount | null {
  return testSwitchEnabled() ? findTestAccount(emailToUsername(email ?? undefined)) : null;
}
