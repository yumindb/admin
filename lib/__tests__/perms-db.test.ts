import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { rolePermPairs } from "../modules";

/**
 * 對**真的測試站資料庫**檢查 migration-2.48(平常跳過,要跑才跑):
 *
 *   PERMS_DB_CHECK=1 npx vitest run lib/__tests__/perms-db.test.ts
 *
 * 讀 .env.development.local(測試站的網址與金鑰、九個假帳號的共用密碼);網址不是測試站就整個不跑。
 * 只有唯讀查詢與「應該被擋下來」的寫入嘗試,不會留下任何資料。
 */
const TEST_REF = "kpvszdxejuhtvmuifhdd";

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

const env = process.env.PERMS_DB_CHECK === "1" ? loadEnv() : {};
const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const enabled = url.includes(TEST_REF) && !!env.SUPABASE_SERVICE_ROLE_KEY && !!env.TEST_ACCOUNT_PASSWORD;

describe.skipIf(!enabled)("migration-2.48 在測試站資料庫上", () => {
  const admin = () =>
    createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

  async function signIn(username: string) {
    const client = createClient(url, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await client.auth.signInWithPassword({
      email: `${username}@yumin.local`,
      password: env.TEST_ACCOUNT_PASSWORD,
    });
    if (error || !data.user) throw new Error(`${username} 登入失敗:${error?.message}`);
    return { client, id: data.user.id };
  }

  it("role_perm_defaults 跟程式的功能清單一列不差", async () => {
    const { data, error } = await admin().from("role_perm_defaults").select("role, perm_key");
    expect(error).toBeNull();
    const got = (data ?? []).map((r) => `${r.role} ${r.perm_key}`).sort();
    expect(got).toEqual(rolePermPairs().map((r) => `${r.role} ${r.perm_key}`).sort());
  });

  it("每一個帳號:has_perm('payroll.money') = 原本的條件(啟用中 且 核定人或被勾選的助理)", async () => {
    const db = admin();
    const { data: profiles, error } = await db
      .from("profiles")
      .select("id, role, is_active, can_manage_payroll");
    expect(error).toBeNull();
    expect((profiles ?? []).length).toBeGreaterThan(9);
    const mismatches: string[] = [];
    for (const p of profiles ?? []) {
      const want = p.is_active && (p.role === "owner" || (p.role === "office_staff" && p.can_manage_payroll));
      const { data: got, error: e } = await db.rpc("has_perm", { p_uid: p.id, p_perm: "payroll.money" });
      if (e) throw new Error(e.message);
      if (got !== want) mismatches.push(`${p.id} ${p.role} want=${want} got=${got}`);
    }
    expect(mismatches).toEqual([]);
  }, 60_000);

  const expectPayroll: Record<string, boolean> = {
    boss: true,
    acct: true,
    officed: false,
    officee: false,
    officef: false,
    reviewer: false,
    supa: false,
    supb: false,
    fieldc: false,
  };

  for (const [username, want] of Object.entries(expectPayroll)) {
    it(`${username}:薪資金額 ${want ? "看得到" : "看不到"};改不了自己的權限`, async () => {
      const { client, id } = await signIn(username);
      const boss = await admin().from("profiles").select("id").eq("role", "owner").eq("is_active", true).limit(1);
      const otherId = (boss.data ?? []).map((r) => r.id).find((x) => x !== id);

      // 資料庫的判斷
      const access = await client.rpc("has_payroll_access");
      expect(access.error).toBeNull();
      expect(access.data).toBe(want);
      const own = await client.rpc("has_perm", { p_uid: id, p_perm: "payroll.money" });
      expect(own.data).toBe(want);

      // 帶金額的表與薪資類的操作紀錄:沒權限的人一列都讀不到
      const items = await client.from("pay_month_items").select("id", { count: "exact", head: true });
      const audit = await client
        .from("audit_logs")
        .select("id", { count: "exact", head: true })
        .in("table_name", [
          "employee_pay_profiles",
          "employee_pay_items",
          "pay_month_items",
          "employee_insurance",
          "pay_slips",
        ]);
      if (want) {
        expect(items.count ?? 0).toBeGreaterThan(0);
      } else {
        expect(items.count ?? 0).toBe(0);
        expect(audit.count ?? 0).toBe(0);
      }

      // 問別人的權限:一律 false(核定人本來就有薪資金額,這裡問的就是一位核定人)
      if (otherId && username !== "boss") {
        const peek = await client.rpc("has_perm", { p_uid: otherId, p_perm: "payroll.money" });
        expect(peek.data).toBe(false);
      }

      // 直接寫權限表 / 改自己的旗標 / 讀角色預設表:全部要被擋
      const ins = await client
        .from("user_perm_overrides")
        .insert({ user_id: id, perm_key: "payroll.money", effect: "grant" });
      expect(ins.error).not.toBeNull();
      const upd = await client.from("profiles").update({ can_manage_payroll: true }).eq("id", id);
      expect(upd.error).not.toBeNull();
      const defaults = await client.from("role_perm_defaults").select("perm_key");
      expect(defaults.error ?? (defaults.data ?? []).length === 0).toBeTruthy();

      // 只看得到自己的個人權限(核定人看得到全部)
      const rows = await client.from("user_perm_overrides").select("user_id, perm_key, effect");
      expect(rows.error).toBeNull();
      if (username !== "boss") {
        expect((rows.data ?? []).every((r) => r.user_id === id)).toBe(true);
      }
      if (username === "acct") {
        expect(rows.data).toEqual([{ user_id: id, perm_key: "payroll.money", effect: "grant" }]);
      }
      await client.auth.signOut();
    }, 30_000);
  }
});
