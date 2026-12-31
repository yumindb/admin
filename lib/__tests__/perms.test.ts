import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_ROLES, PERMS, roleDefaultPerms, rolePermPairs } from "../modules";
import { checkOverrideChange } from "../perms/rules";

/* ------------------------------------------------------------------ */
/* 假的 Supabase client:記下查了哪些表,回傳事先設定好的結果              */
/* ------------------------------------------------------------------ */
type Result = { data: unknown; error: { code?: string; message?: string } | null };
const db = {
  overrides: { data: [], error: null } as Result,
  calls: [] as string[],
};

function fakeClient() {
  return {
    from(table: string) {
      db.calls.push(table);
      const result = db.overrides;
      const chain = {
        select: () => chain,
        eq: () => chain,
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
  db.calls = [];
  __resetPermsCacheForTest();
});

describe("讀有效權限", () => {
  it("沒有個人設定:辦公室助理沒有薪資金額,核定人有", async () => {
    expect(await hasPayrollAccess({ id: "u1", role: "office_staff" })).toBe(false);
    expect(await hasPayrollAccess({ id: "u2", role: "owner" })).toBe(true);
    expect(db.calls).toEqual(["user_perm_overrides", "user_perm_overrides"]);
  });

  it("助理有一筆 payroll.money 的開通 → 有薪資金額", async () => {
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

describe("個人權限的表還沒建立的環境:照角色預設", () => {
  beforeEach(() => {
    db.overrides = MISSING;
  });

  it("助理沒有薪資金額、核定人有,不丟錯", async () => {
    expect(await hasPayrollAccess({ id: "u1", role: "office_staff" })).toBe(false);
    expect(await hasPayrollAccess({ id: "u2", role: "owner" })).toBe(true);
  });

  it("「表不存在」會記住一陣子:第二次不再去問那張表", async () => {
    await hasPayrollAccess({ id: "u1", role: "office_staff" });
    await hasPayrollAccess({ id: "u1", role: "office_staff" });
    expect(db.calls).toEqual(["user_perm_overrides"]);
  });
});

describe("誰可以改誰的權限(lib/perms/rules.ts)", () => {
  const owner = { id: "boss", role: "owner" };
  const owner2 = { id: "boss2", role: "owner" };
  const office = { id: "o1", role: "office_staff" };
  const office2 = { id: "o2", role: "office_staff" };
  const supervisor = { id: "s1", role: "site_supervisor" };
  const field = { id: "f1", role: "field_assistant" };

  const change = (
    actor: { id: string; role: string },
    target: { id: string; role: string },
    permKey: string,
    effect: "grant" | "deny" | null,
  ) => checkOverrideChange({ actor, target, permKey, effect });

  it("核定人可以把功能單獨開給角色本來沒有的人,也可以取消", () => {
    for (const [who, key] of [
      [office, "payroll.money"],
      [supervisor, "mod.dashboard"],
      [supervisor, "cases.manage"],
      [field, "mod.logs"],
      [office, "mod.ask"],
    ] as const) {
      expect(change(owner, who, key, "grant"), key).toEqual({ ok: true });
      expect(change(owner, who, key, null), key).toEqual({ ok: true });
    }
  });

  it("沒有人能改自己的 — 核定人也不行", () => {
    expect(change(owner, owner, "payroll.money", "deny").ok).toBe(false);
    expect(change(owner, owner, "payroll.money", null).ok).toBe(false);
    expect(change(office, office, "payroll.money", "grant").ok).toBe(false);
  });

  it("核定人以外的人不能開或關任何人的任何功能", () => {
    for (const actor of [office, supervisor, field]) {
      for (const p of PERMS) {
        for (const effect of ["grant", "deny", null] as const) {
          expect(change(actor, office2, p.key, effect).ok, `${actor.role} ${p.key}`).toBe(false);
        }
      }
    }
  });

  it("寫日誌、簽核、帳號管理跟著角色走:可以關掉,不能開給別的角色", () => {
    for (const key of ["logs.write", "mod.approvals", "approvals.history", "mod.accounts", "mod.my-cases"]) {
      for (const role of ALL_ROLES) {
        const byRole = roleDefaultPerms(role).includes(key);
        const target = { id: "t", role };
        expect(change(owner, target, key, "grant").ok, `${role} ${key}`).toBe(false);
        expect(change(owner, target, key, "deny").ok, `${role} ${key}`).toBe(byRole);
      }
    }
  });

  it("本來就有的不用開通;本來就沒有的不能「關閉」", () => {
    expect(change(owner, owner2, "payroll.money", "grant").ok).toBe(false);
    expect(change(owner, office, "payroll.money", "deny").ok).toBe(false);
    expect(change(owner, owner2, "payroll.money", "deny")).toEqual({ ok: true });
  });

  it("管理員後台、預計時程、系統監控、請假這些不能個人設定", () => {
    for (const key of ["mod.admin", "mod.roadmap", "mod.system", "mod.leaves", "mod.account", "mod.messages", "nope.nope"]) {
      for (const effect of ["grant", "deny"] as const) {
        expect(change(owner, office, key, effect).ok, key).toBe(false);
      }
    }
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
