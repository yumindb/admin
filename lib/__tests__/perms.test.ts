import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rolePermPairs } from "../modules";
import { checkOverrideChange } from "../perms/rules";

/* ------------------------------------------------------------------ */
/* 假的 Supabase client:記下查了哪些表,回傳事先設定好的結果              */
/* ------------------------------------------------------------------ */
type Result = { data: unknown; error: { code?: string; message?: string } | null };
const db = {
  overrides: { data: [], error: null } as Result,
  profile: { data: null, error: null } as Result,
  calls: [] as string[],
};

function fakeClient() {
  return {
    from(table: string) {
      db.calls.push(table);
      const result = table === "user_perm_overrides" ? db.overrides : db.profile;
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => result,
        then: (resolve: (r: Result) => unknown) => Promise.resolve(result).then(resolve),
      };
      return chain;
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => fakeClient(),
  createServiceClient: () => fakeClient(),
}));
vi.mock("@/lib/auth/require-role", () => ({
  authError: (digest: string, message: string) => Object.assign(new Error(message), { digest }),
  getActor: async () => {
    throw new Error("not used");
  },
}));
vi.mock("@/lib/monitor/access", () => ({
  isSystemAdmin: (a: { email?: string | null }) => a?.email === "admin@yumin.local",
}));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  // 測試裡每次呼叫都要真的重算(正式環境的 cache() 只在同一個 request 內有效)
  cache: <T>(fn: T) => fn,
}));

const { getPerms, hasPerm, __resetPermsCacheForTest } = await import("../perms/server");
const { hasPayrollAccess } = await import("../payroll/access");

const MISSING = { data: null, error: { code: "PGRST205", message: "Could not find the table" } };

beforeEach(() => {
  db.overrides = { data: [], error: null };
  db.profile = { data: null, error: null };
  db.calls = [];
  __resetPermsCacheForTest();
});

describe("讀有效權限(migration-2.48 已套)", () => {
  it("沒有個人設定:辦公室助理沒有薪資金額,核定人有", async () => {
    expect(await hasPayrollAccess({ id: "u1", role: "office_staff" })).toBe(false);
    expect(await hasPayrollAccess({ id: "u2", role: "owner" })).toBe(true);
    expect(db.calls).toEqual(["user_perm_overrides", "user_perm_overrides"]);
  });

  it("助理有一筆 payroll.money 的開通 → 有薪資金額;不必再讀舊欄位", async () => {
    db.overrides = { data: [{ perm_key: "payroll.money", effect: "grant" }], error: null };
    expect(await hasPayrollAccess({ id: "u1", role: "office_staff" })).toBe(true);
    expect(db.calls).toEqual(["user_perm_overrides"]);
  });

  it("核定人被關閉薪資金額 → 沒有(關閉優先)", async () => {
    db.overrides = { data: [{ perm_key: "payroll.money", effect: "deny" }], error: null };
    expect(await hasPayrollAccess({ id: "u2", role: "owner" })).toBe(false);
  });

  it("查詢失敗(不是表不存在):個人設定當沒有,角色預設照舊", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    db.overrides = { data: null, error: { code: "08006", message: "connection failure" } };
    db.profile = { data: { can_manage_payroll: true }, error: null };
    const perms = await getPerms({ id: "u1", role: "office_staff" });
    expect(perms.has("payroll.money")).toBe(false);
    expect(perms.has("mod.payroll")).toBe(true);
    expect(db.calls).toEqual(["user_perm_overrides"]);
    spy.mockRestore();
  });

  it("系統管理者名單帶來系統監控,不帶薪資金額", async () => {
    const perms = await getPerms({ id: "u9", role: "office_staff", email: "admin@yumin.local" });
    expect(perms.has("mod.system")).toBe(true);
    expect(perms.has("payroll.money")).toBe(false);
    expect(await hasPerm({ id: "u1", role: "office_staff", email: "x@yumin.local" }, "mod.system")).toBe(false);
  });
});

describe("財務系統只在測試站:沒開的環境,mod.finance 一律當作沒有", () => {
  const TEST_URL = "https://kpvszdxejuhtvmuifhdd.supabase.co";
  const PROD_URL = "https://sgeuznnfasrgxlsqzxpc.supabase.co";
  const owner = { id: "u2", role: "owner" } as const;
  const granted = { id: "u1", role: "office_staff" } as const;

  it("連著測試站資料庫:核定人有;被開通的助理有;沒開通的助理沒有", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", TEST_URL);
    vi.stubEnv("FINANCE_ENABLED", "");
    expect(await hasPerm(owner, "mod.finance")).toBe(true);
    expect(await hasPerm(granted, "mod.finance")).toBe(false);
    db.overrides = { data: [{ perm_key: "mod.finance", effect: "grant" }], error: null };
    expect(await hasPerm(granted, "mod.finance")).toBe(true);
    vi.unstubAllEnvs();
  });

  it("連著正式站(或認不出來的)資料庫:核定人與被開通的人都沒有,其他權限不受影響", async () => {
    db.overrides = { data: [{ perm_key: "mod.finance", effect: "grant" }], error: null };
    for (const url of [PROD_URL, "https://something-else.supabase.co", ""]) {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
      vi.stubEnv("FINANCE_ENABLED", "");
      const perms = await getPerms(owner);
      expect(perms.has("mod.finance"), url).toBe(false);
      expect(perms.has("payroll.money"), url).toBe(true);
      expect(perms.has("mod.dashboard"), url).toBe(true);
      expect(await hasPerm(granted, "mod.finance"), url).toBe(false);
    }
    vi.unstubAllEnvs();
  });

  it("FINANCE_ENABLED=1 在正式站打開;=0 在測試站關掉", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", PROD_URL);
    vi.stubEnv("FINANCE_ENABLED", "1");
    expect(await hasPerm(owner, "mod.finance")).toBe(true);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", TEST_URL);
    vi.stubEnv("FINANCE_ENABLED", "0");
    expect(await hasPerm(owner, "mod.finance")).toBe(false);
    vi.unstubAllEnvs();
  });
});

describe("migration-2.48 還沒跑:退回「角色預設 + can_manage_payroll 欄位」", () => {
  beforeEach(() => {
    db.overrides = MISSING;
  });

  it("助理勾了「可處理薪資」→ 有;沒勾 → 沒有", async () => {
    db.profile = { data: { can_manage_payroll: true }, error: null };
    expect(await hasPayrollAccess({ id: "u1", role: "office_staff" })).toBe(true);
    __resetPermsCacheForTest();
    db.profile = { data: { can_manage_payroll: false }, error: null };
    expect(await hasPayrollAccess({ id: "u1", role: "office_staff" })).toBe(false);
  });

  it("欄位也不存在(連 2.40 都沒跑)→ 沒有,不丟錯", async () => {
    db.profile = { data: null, error: { code: "42703", message: "column does not exist" } };
    expect(await hasPayrollAccess({ id: "u1", role: "office_staff" })).toBe(false);
  });

  it("核定人照舊有;其他角色照舊沒有,而且不去讀 profiles(舊欄位只對助理有意義)", async () => {
    db.profile = { data: { can_manage_payroll: true }, error: null };
    expect(await hasPayrollAccess({ id: "u2", role: "owner" })).toBe(true);
    expect(await hasPayrollAccess({ id: "u3", role: "site_supervisor" })).toBe(false);
    expect(await hasPayrollAccess({ id: "u4", role: "field_assistant" })).toBe(false);
    expect(await hasPayrollAccess({ id: "u5", role: "reviewer" })).toBe(false);
    expect(db.calls.filter((c) => c === "profiles")).toEqual([]);
  });

  it("「表不存在」會記住一陣子:第二次不再去問那張表", async () => {
    db.profile = { data: { can_manage_payroll: true }, error: null };
    await hasPayrollAccess({ id: "u1", role: "office_staff" });
    await hasPayrollAccess({ id: "u1", role: "office_staff" });
    expect(db.calls).toEqual(["user_perm_overrides", "profiles", "profiles"]);
  });
});

describe("誰可以改誰的權限(lib/perms/rules.ts)", () => {
  const owner = { id: "boss", role: "owner" };
  const owner2 = { id: "boss2", role: "owner" };
  const office = { id: "o1", role: "office_staff" };
  const office2 = { id: "o2", role: "office_staff" };
  const supervisor = { id: "s1", role: "site_supervisor" };

  const change = (
    actor: { id: string; role: string },
    target: { id: string; role: string },
    permKey: string,
    effect: "grant" | "deny" | null,
  ) => checkOverrideChange({ actor, target, permKey, effect });

  it("核定人可以把薪資金額開給辦公室助理、也可以取消", () => {
    expect(change(owner, office, "payroll.money", "grant")).toEqual({ ok: true });
    expect(change(owner, office, "payroll.money", null)).toEqual({ ok: true });
  });

  it("沒有人能改自己的 — 核定人也不行", () => {
    expect(change(owner, owner, "payroll.money", "deny").ok).toBe(false);
    expect(change(owner, owner, "payroll.money", null).ok).toBe(false);
    expect(change(office, office, "payroll.money", "grant").ok).toBe(false);
  });

  it("辦公室助理不能開薪資金額給任何人(包括別的助理)", () => {
    expect(change(office, office2, "payroll.money", "grant").ok).toBe(false);
    expect(change(office, supervisor, "payroll.money", "grant").ok).toBe(false);
    expect(change(office, office2, "payroll.money", null).ok).toBe(false);
    expect(change(office, owner, "payroll.money", "deny").ok).toBe(false);
  });

  it("薪資金額只能開給辦公室助理", () => {
    expect(change(owner, supervisor, "payroll.money", "grant").ok).toBe(false);
    expect(change(owner, { id: "f1", role: "field_assistant" }, "payroll.money", "grant").ok).toBe(false);
    expect(change(owner, { id: "r1", role: "reviewer" }, "payroll.money", "grant").ok).toBe(false);
  });

  it("本來就有的不用開通;本來就沒有的不能「關閉」", () => {
    expect(change(owner, owner2, "payroll.money", "grant").ok).toBe(false);
    expect(change(owner, office, "payroll.money", "deny").ok).toBe(false);
    expect(change(owner, owner2, "payroll.money", "deny")).toEqual({ ok: true });
  });

  it("系統監控誰都不能在這裡開(只看環境變數名單)", () => {
    for (const actor of [owner, office]) {
      expect(change(actor, office2, "mod.system", "grant").ok).toBe(false);
      expect(change(actor, supervisor, "mod.system", "grant").ok).toBe(false);
    }
  });

  it("還沒接好的權限(其他功能)一律不能個人設定 — 核定人也不行", () => {
    expect(change(owner, supervisor, "mod.dashboard", "grant").ok).toBe(false);
    expect(change(owner, office, "mod.reports", "deny").ok).toBe(false);
    expect(change(owner, supervisor, "cases.manage", "grant").ok).toBe(false);
    expect(change(owner, office, "nope.nope", "grant").ok).toBe(false);
  });
});

describe("資料庫的角色預設種子 = 程式的功能清單", () => {
  const DOCS = join(__dirname, "..", "..", "docs");

  /** 最新一支帶種子的 migration(之後改功能清單就補一支新的,把整份種子放進去) */
  function latestSeed(): { file: string; pairs: string[] } {
    const files = readdirSync(DOCS)
      .filter((f) => /^migration-\d+\.\d+\.sql$/.test(f))
      .map((f) => ({ f, v: f.match(/(\d+)\.(\d+)/)!.slice(1).map(Number) }))
      .sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1]);
    for (const { f } of files) {
      const sql = readFileSync(join(DOCS, f), "utf8");
      const m = sql.match(/-- >>> role_perm_defaults:begin([\s\S]*?)-- <<< role_perm_defaults:end/);
      if (!m) continue;
      const pairs = [...m[1].matchAll(/\('([a-z_]+)',\s*'([a-z0-9._-]+)'\)/g)].map(
        (x) => `${x[1]} ${x[2]}`,
      );
      return { file: f, pairs };
    }
    throw new Error("找不到帶 role_perm_defaults 種子的 migration");
  }

  it("一列不多、一列不少", () => {
    const seed = latestSeed();
    const want = rolePermPairs().map((r) => `${r.role} ${r.perm_key}`);
    expect(
      seed.pairs.slice().sort(),
      `docs/${seed.file} 的種子跟 lib/modules.ts 不一致 — 改了角色預設要補一支 migration`,
    ).toEqual(want.slice().sort());
    expect(new Set(seed.pairs).size).toBe(seed.pairs.length);
  });
});
