import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { ALL_PAGES, PERMS, pageOpens } from "../modules";
import { effectivePerms, type PermOverride } from "../perms/effective";
import { planAccessChange } from "../perms/plan";
import type { UserRole } from "../types";

/**
 * 對**正在跑的本機站**(連測試站資料庫)檢查「每項功能的開關」真的有用(平常跳過,要跑才跑):
 *
 *   LIVE_SWITCH_URL=http://127.0.0.1:3017 npx vitest run lib/__tests__/live-switch.test.ts
 *
 * 對四個假帳號,每一項可以切的權限:切到相反的那一邊 → 用那個帳號實際開受影響的頁 →
 * 進得去 / 進不去要跟 pageOpens 算的一樣 → 切回來。
 * 會寫測試站的 user_perm_overrides,跑完清掉;開始前那個帳號已經有個人設定就不跑,免得洗掉別人在試的東西。
 */
const TEST_REF = "kpvszdxejuhtvmuifhdd";
const base = (process.env.LIVE_SWITCH_URL ?? "").replace(/\/$/, "");

function loadEnv(): Record<string, string> {
  const file = join(__dirname, "..", "..", ".env.development.local");
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

const env = base ? loadEnv() : {};
const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const enabled = !!base && url.includes(TEST_REF) && !!env.TEST_ACCOUNT_PASSWORD && !!env.SUPABASE_SERVICE_ROLE_KEY;

const ACCOUNTS: { username: string; role: UserRole }[] = [
  { username: "officef", role: "office_staff" },
  { username: "supb", role: "site_supervisor" },
  { username: "fieldc", role: "field_assistant" },
  { username: "reviewer", role: "reviewer" },
];

async function signIn(username: string): Promise<{ id: string; cookie: string }> {
  const jar = new Map<string, string>();
  const client = createServerClient(url, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
    },
  });
  const { data, error } = await client.auth.signInWithPassword({
    email: `${username}@yumin.local`,
    password: env.TEST_ACCOUNT_PASSWORD,
  });
  if (error) throw new Error(`${username} 登入失敗:${error.message}`);
  return { id: data.user.id, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") };
}

/** 進得去 = 這一頁(或它底下的頁)畫出來了 */
async function opens(cookie: string, path: string): Promise<{ open: boolean; at: string }> {
  const res = await fetch(base + path, { headers: { cookie }, redirect: "manual" });
  const html = await res.text();
  const to =
    res.status >= 300 && res.status < 400
      ? (res.headers.get("location") ?? "?")
      : (html.match(/NEXT_REDIRECT;[a-z]+;([^;"\\]+)/)?.[1] ?? null);
  if (to) return { open: to.startsWith(`${path}/`), at: to };
  if (res.status !== 200) return { open: false, at: String(res.status) };
  return html.includes('data-dgst="NEXT_HTTP_ERROR_FALLBACK;404"') ? { open: false, at: "404" } : { open: true, at: path };
}

describe.skipIf(!enabled)("每項功能的開關:四個假帳號實際切換", () => {
  const admin = enabled ? createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }) : null!;

  it.concurrent.each(ACCOUNTS)("$username($role)", async ({ username, role }) => {
    const { id, cookie } = await signIn(username);
    const boss = await admin.from("profiles").select("id").eq("role", "owner").eq("full_name", "測試老闆").single();
    const before = await admin.from("user_perm_overrides").select("perm_key").eq("user_id", id);
    expect(before.data, `${username} 已經有個人設定,先清掉再跑`).toEqual([]);

    const problems: string[] = [];
    let checked = 0;
    try {
      for (const def of PERMS) {
        if (!def.wired || !def.grant) continue;
        const byRole = effectivePerms({ role, overrides: [] });
        const plan = planAccessChange({
          actor: { id: boss.data!.id as string, role: "owner" },
          target: { id, role },
          overrides: [],
          permKey: def.key,
          open: !byRole.has(def.key),
        });
        if (!plan.ok) continue; // 跟著角色走、不能開給他的
        const overrides: PermOverride[] = plan.writes.flatMap((w) =>
          w.effect ? [{ perm_key: w.permKey, effect: w.effect }] : [],
        );
        const perms = effectivePerms({ role, overrides });
        const affected = ALL_PAGES.filter(
          (p) =>
            !p.dynamic &&
            pageOpens(p, { role, perms, systemAdmin: false }) !== pageOpens(p, { role, perms: byRole, systemAdmin: false }),
        );
        if (affected.length === 0) continue;
        const ins = await admin
          .from("user_perm_overrides")
          .insert(overrides.map((o) => ({ user_id: id, ...o, granted_by: boss.data!.id })));
        if (ins.error) throw new Error(ins.error.message);
        for (const page of affected) {
          const want = pageOpens(page, { role, perms, systemAdmin: false });
          const got = await opens(cookie, page.path);
          checked++;
          if (got.open !== want) problems.push(`${def.key} 切換後 ${page.path} 應該${want ? "進得去" : "進不去"},實際 ${got.at}`);
          // 擋下來要說明是哪個功能;或是帶到他本來就能用的另一頁(案件 ↔ 我的案場)
          const elsewhere = ALL_PAGES.find((p) => p.path === got.at);
          const explained =
            got.at.startsWith("/home?no=") ||
            (elsewhere !== undefined && pageOpens(elsewhere, { role, perms, systemAdmin: false }));
          if (!want && !got.open && !explained) problems.push(`${page.path} 擋下來了,但沒有說明:${got.at}`);
        }
        await admin.from("user_perm_overrides").delete().eq("user_id", id);
      }
    } finally {
      await admin.from("user_perm_overrides").delete().eq("user_id", id);
    }
    console.log(`${username}: 看了 ${checked} 頁`);
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(5);
  }, 600_000);
});
