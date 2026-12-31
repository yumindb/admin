"use server";

import { usernameToEmail } from "@/lib/auth/username";
import { tryGetActor } from "@/lib/auth/require-role";
import { noteActivity } from "@/lib/monitor/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { currentTestAccount, findTestAccount, testSwitchEnabled } from "@/lib/test-accounts";

export type SwitchResult = { ok: true } | { ok: false; error: string };

/**
 * 測試站:從一個測試帳號換成另一個測試帳號(lib/test-accounts.ts)。
 * 起點與終點都要在測試帳號名單上;一次性登入憑證由 service role 產生、當場用掉,不寄信也不經過前端。
 */
export async function switchTestAccountAction(username: unknown): Promise<SwitchResult> {
  if (!testSwitchEnabled()) return { ok: false, error: "這裡沒有切換身分的功能" };
  const actor = await tryGetActor();
  if (!actor) return { ok: false, error: "登入已過期，請重新登入" };
  const from = currentTestAccount(actor.email);
  const to = findTestAccount(username);
  if (!from || !to) return { ok: false, error: "只能在測試帳號之間切換" };
  if (from.username === to.username) return { ok: true };

  const admin = createServiceClient();
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email: usernameToEmail(to.username) });
  if (link.error) {
    console.error(`[test-account] ${link.error.message}`);
    return { ok: false, error: "現在切換不了，請登出後用那個帳號登入" };
  }
  const target = await admin.from("profiles").select("is_active").eq("id", link.data.user.id).maybeSingle();
  if (!target.data?.is_active) return { ok: false, error: `「${to.name}」的帳號被停用了，請先到帳號管理啟用` };

  // 換人之前先記:換完之後這個 request 的身分就不是原本的人了
  await noteActivity({ detail: `${from.name} → ${to.name}` });
  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: link.data.properties.hashed_token });
  if (error) {
    console.error(`[test-account] ${error.message}`);
    return { ok: false, error: "現在切換不了，請登出後用那個帳號登入" };
  }
  return { ok: true };
}
