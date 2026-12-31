import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { BID_FORCE_KV, BID_PERM, isBidBlobId, isBidKey, isBidVersion, resolveBidAppFile } from "../bid/config";
import { MODULES, permDef } from "../modules";
import { checkOverrideChange } from "../perms/rules";

/**
 * 投標估價第 1 步:我們的轉接層(public/bid-adapter.js)要對得上 Phil 原本的 store.js。
 *
 * 做法同財務:把轉接層丟進假的瀏覽器(node:vm),後面接一個假伺服器 —
 * 假伺服器的版本檢查跟資料庫函式 bid_write() 一樣(migration-2.52)。
 * 釘的是「他的程式看到的行為」:put 存進去才完成、連續改只送最後一份、沒變不送、
 * 兩個人同時改同一個投標案後存的被擋、共用設定自動合併、資料夾連結不上伺服器。
 */

const ADAPTER = readFileSync(join(__dirname, "..", "..", "public", "bid-adapter.js"), "utf8");

type Row = { d: unknown; v: number; x: boolean; by?: string };
type Call = { method: string; url: string; body?: Record<string, unknown> };

class FakeServer {
  rows = new Map<string, Row>();
  blobs = new Map<string, { committed: boolean; body: unknown }>();
  seq = 0;
  /** 登入過期:proxy 把請求轉去登入頁,fetch 跟過去 → 200 的網頁 */
  signedOut = false;
  calls: Call[] = [];

  put(store: string, key: string, d: unknown, by = "") {
    this.rows.set(`${store}/${key}`, { d: structuredClone(d), v: ++this.seq, x: false, by });
  }

  private json(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => body };
  }

  fetch = async (url: string, init: { method?: string; body?: unknown } = {}) => {
    const method = init.method ?? "GET";
    let body: Record<string, unknown> | undefined;
    if (typeof init.body === "string") body = JSON.parse(init.body);
    this.calls.push({ method, url, body });
    if (this.signedOut && url.startsWith("/api/")) {
      return {
        ok: true,
        status: 200,
        redirected: true,
        url: "http://x.test/login?next=%2Fbid",
        json: async () => {
          throw new SyntaxError("Unexpected token '<'");
        },
        blob: async () => "<html>",
      };
    }

    if (url === "/api/bid/store" && method === "GET") {
      const items = [...this.rows.entries()]
        .filter(([, r]) => !r.x)
        .map(([id, r]) => ({ s: id.split("/")[0], k: id.slice(id.indexOf("/") + 1), v: r.v }));
      return this.json(200, { items, me: { id: "u1", name: "測試" } });
    }
    if (url.startsWith("/api/bid/store?") && method === "GET") {
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const r = this.rows.get(`${q.get("s")}/${q.get("k")}`);
      if (!r || r.x) return this.json(200, { missing: true });
      return this.json(200, { v: r.v, d: structuredClone(r.d) });
    }
    if (url === "/api/bid/store" && method === "POST" && body) {
      const id = `${body.s}/${body.k}`;
      const cur = this.rows.get(id);
      const base = Number(body.base);
      // 跟 bid_write() 同一套規則
      if (!body.force) {
        const curV = !cur || cur.x ? 0 : cur.v;
        if ((cur?.x && base !== 0) || (!cur && base !== 0) || (cur && !cur.x && base !== curV)) {
          return this.json(409, { code: "conflict", v: cur?.v ?? 0, ...(cur?.x || !cur ? { x: true } : {}), ...(cur?.by ? { by: cur.by } : {}) });
        }
      }
      const v = ++this.seq;
      if (body.op === "delete") this.rows.set(id, { d: cur?.d, v, x: true });
      else this.rows.set(id, { d: structuredClone(body.d), v, x: false });
      return this.json(200, { ok: true, v });
    }
    if (url === "/api/bid/blob" && method === "POST" && body) {
      if (body.op === "sign") {
        const id = (body.id as string) || `bnew${this.blobs.size + 1}abc`;
        this.blobs.set(id, { committed: false, body: null });
        return this.json(200, { id, uploadUrl: `https://storage.test/upload/${id}` });
      }
      if (body.op === "commit") {
        const b = this.blobs.get(body.id as string);
        if (!b?.body) return this.json(404, { code: "not_found" });
        b.committed = true;
        return this.json(200, { ok: true });
      }
      if (body.op === "delete") {
        this.blobs.delete(body.id as string);
        return this.json(200, { ok: true });
      }
    }
    if (url === "/api/bid/blob" && method === "GET") {
      return this.json(200, { ids: [...this.blobs.entries()].filter(([, b]) => b.committed).map(([id]) => id) });
    }
    if (url.startsWith("https://storage.test/upload/") && method === "PUT") {
      const id = url.slice("https://storage.test/upload/".length);
      const b = this.blobs.get(id);
      if (b) b.body = init.body;
      return this.json(200, {});
    }
    if (url.startsWith("/api/bid/blob/") && method === "GET") {
      const b = this.blobs.get(decodeURIComponent(url.slice("/api/bid/blob/".length)));
      if (!b?.committed) return this.json(404, null);
      return this.json(200, b.body);
    }
    return this.json(404, { code: "not_found" });
  };

  posts() {
    return this.calls.filter((c) => c.url === "/api/bid/store" && c.method === "POST").map((c) => c.body!);
  }
}

type Store = {
  open: () => Promise<void>;
  get: (st: string, k: string) => Promise<unknown>;
  put: (st: string, k: string, v: unknown) => Promise<void>;
  del: (st: string, k: string) => Promise<void>;
  all: (st: string) => Promise<[string, unknown][]>;
  clearAll: () => Promise<void>;
  putBlob: (b: unknown) => Promise<string>;
  uid: (p?: string) => string;
  noidb: boolean;
  _mergeSettings: (a: unknown, b: unknown) => Record<string, unknown>;
};

/** 開一個「瀏覽器分頁」。等待時間在測試裡縮成 0(排隊的順序照舊) */
async function openTab(server: FakeServer): Promise<Store> {
  class FakeBlob {
    size: number;
    type: string;
    name?: string;
    constructor(parts: unknown[] = [], opts: { type?: string } = {}) {
      this.size = parts.map(String).join("").length;
      this.type = opts.type ?? "";
    }
  }
  const context = vm.createContext({
    window: { addEventListener: () => {} },
    document: { visibilityState: "visible", addEventListener: () => {} },
    fetch: server.fetch,
    setTimeout: (fn: () => void) => setTimeout(fn, 0),
    clearTimeout,
    console,
    Blob: FakeBlob,
    Map,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Promise,
    Number,
    encodeURIComponent,
  });
  vm.runInContext(ADAPTER, context);
  const store = vm.runInContext("STORE", context) as Store;
  await store.open();
  return store;
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe("投標估價轉接層:讀", () => {
  it("開頁只拿清單;投標案、設定要用到才拿;資料夾連結不問伺服器", async () => {
    const server = new FakeServer();
    server.put("cases", "BID-11512-001", { id: "BID-11512-001", name: "甲案" });
    server.put("cases", "BID-11512-002", { id: "BID-11512-002", name: "乙案" });
    server.put("kv", "settings", { mk: 10, seq: { "11512": 2 } });
    const store = await openTab(server);
    expect(server.calls.map((c) => c.url)).toEqual(["/api/bid/store"]);

    const all = await store.all("cases");
    expect(all.map(([k, v]) => [k, (v as { name: string }).name])).toEqual([
      ["BID-11512-001", "甲案"],
      ["BID-11512-002", "乙案"],
    ]);
    expect(await store.get("kv", "settings")).toEqual({ mk: 10, seq: { "11512": 2 } });
    expect(await store.get("kv", "price")).toBeUndefined();
    expect(await store.get("cases", "BID-沒有這個")).toBeUndefined();

    const before = server.calls.length;
    expect(await store.get("kv", "cdir:BID-11512-001")).toBeUndefined();
    await store.put("kv", "dir", { fake: "handle" });
    expect(server.calls.length).toBe(before);
    expect(store.noidb).toBe(false);
  });
});

describe("投標估價轉接層:寫", () => {
  it("連續改只送最後一份;每一次 put 都在存進去之後才完成;沒變不送", async () => {
    const server = new FakeServer();
    const store = await openTab(server);
    const c = { id: "BID-11512-001", name: "甲案", lines: [] as number[] };
    const p1 = store.put("cases", c.id, { ...c, lines: [1] });
    const p2 = store.put("cases", c.id, { ...c, lines: [1, 2] });
    const p3 = store.put("cases", c.id, { ...c, lines: [1, 2, 3] });
    await Promise.all([p1, p2, p3]);
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]).toMatchObject({ op: "set", s: "cases", k: c.id, base: 0, d: { lines: [1, 2, 3] } });

    await store.put("cases", c.id, { ...c, lines: [1, 2, 3] });
    expect(server.posts()).toHaveLength(1);

    await store.put("cases", c.id, { ...c, lines: [9] });
    expect(server.posts()).toHaveLength(2);
    expect(server.posts()[1].base).toBe(1);
  });

  it("別人剛改過同一個投標案:不寫,put 丟出看得懂的錯誤(他的畫面顯示「存檔失敗」)", async () => {
    const server = new FakeServer();
    server.put("cases", "BID-11512-001", { id: "BID-11512-001", name: "甲案" });
    const me = await openTab(server);
    const other = await openTab(server);
    await me.get("cases", "BID-11512-001");
    await other.get("cases", "BID-11512-001");

    await other.put("cases", "BID-11512-001", { id: "BID-11512-001", name: "甲案(別人改的)" });
    server.rows.get("cases/BID-11512-001")!.by = "王小明";
    await expect(me.put("cases", "BID-11512-001", { id: "BID-11512-001", name: "甲案(我改的)" })).rejects.toThrow(
      /別人（王小明）剛改過這個投標案，請重新整理頁面/,
    );
    expect((server.rows.get("cases/BID-11512-001")!.d as { name: string }).name).toBe("甲案(別人改的)");
  });

  it("登入過期:存檔、上傳、讀檔都說清楚,不會當成成功;登入回來之後再存就好", async () => {
    const server = new FakeServer();
    server.put("cases", "BID-11512-001", { id: "BID-11512-001", name: "a" });
    const store = await openTab(server);
    await store.all("cases");
    server.signedOut = true;
    await expect(store.put("cases", "BID-11512-001", { id: "BID-11512-001", name: "b" })).rejects.toThrow(/登入已經過期/);
    await expect(store.putBlob({ name: "a.xlsx", type: "", size: 3 })).rejects.toThrow(/登入已經過期/);
    await expect(store.put("kv", "price", { items: [1] })).rejects.toThrow(/登入已經過期/);
    await expect(store.get("blobs", "b1")).rejects.toThrow(/登入已經過期/);
    expect(server.rows.get("cases/BID-11512-001")!.d).toMatchObject({ name: "a" });
    server.signedOut = false;
    await store.put("cases", "BID-11512-001", { id: "BID-11512-001", name: "c" });
    expect(server.rows.get("cases/BID-11512-001")!.d).toMatchObject({ name: "c" });
  });

  it("共用設定撞到別人:自動合併(兩邊的設定都留著,流水號取大的)再存", async () => {
    const server = new FakeServer();
    server.put("kv", "settings", { mk: 10, seq: { "11512": 1 }, maps: { a: 1 } });
    const me = await openTab(server);
    const other = await openTab(server);
    const mine = (await me.get("kv", "settings")) as Record<string, unknown>;
    const theirs = (await other.get("kv", "settings")) as Record<string, unknown>;

    await other.put("kv", "settings", { ...theirs, seq: { "11512": 3 }, maps: { a: 1, b: 2 } });
    await me.put("kv", "settings", { ...mine, mk: 12, seq: { "11512": 2 } });
    expect(server.rows.get("kv/settings")!.d).toEqual({ mk: 12, seq: { "11512": 3 }, maps: { a: 1, b: 2 } });
  });

  it("價格表、以前的報價:整份換掉,後存的贏,不擋", async () => {
    const server = new FakeServer();
    server.put("kv", "price", { items: [1] });
    const me = await openTab(server);
    await me.put("kv", "price", { items: [2] });
    expect(server.posts()[0]).toMatchObject({ s: "kv", k: "price", force: true });
    expect(server.rows.get("kv/price")!.d).toEqual({ items: [2] });
    expect([...BID_FORCE_KV].sort()).toEqual(["hist", "price"]);
  });

  it("刪除投標案", async () => {
    const server = new FakeServer();
    server.put("cases", "BID-11512-001", { id: "BID-11512-001" });
    const me = await openTab(server);
    await me.del("cases", "BID-11512-001");
    expect(server.rows.get("cases/BID-11512-001")!.x).toBe(true);
    expect(await me.all("cases")).toEqual([]);
  });

  it("「清除這台電腦的資料夾連結」不動系統裡的資料", async () => {
    const server = new FakeServer();
    server.put("cases", "BID-11512-001", { id: "BID-11512-001" });
    const me = await openTab(server);
    await me.clearAll().catch(() => {});
    expect(server.posts()).toEqual([]);
    expect(server.rows.get("cases/BID-11512-001")!.x).toBe(false);
  });
});

describe("投標估價轉接層:檔案", () => {
  it("putBlob:登記 → 直接傳給 Storage → 確認;讀回來是同一個;匯入時沿用原本的 id", async () => {
    const server = new FakeServer();
    const me = await openTab(server);
    const blob = { size: 3, type: "application/vnd.ms-excel", name: "標單.xlsx" };
    const id = await me.putBlob(blob);
    expect(isBidBlobId(id)).toBe(true);
    expect(server.calls.map((c) => `${c.method} ${c.url.replace(/upload\/.*/, "upload/…")}`).slice(1)).toEqual([
      "POST /api/bid/blob",
      "PUT https://storage.test/upload/…",
      "POST /api/bid/blob",
    ]);
    expect(await me.get("blobs", id)).toBe(blob);

    const other = await openTab(server);
    expect(await other.get("blobs", id)).toBe(blob);
    expect(await other.get("blobs", "bnothere1")).toBeUndefined();

    await other.put("blobs", "bimported01", { size: 1, type: "application/pdf" });
    expect(server.blobs.get("bimported01")?.committed).toBe(true);
    expect((await other.all("blobs")).map(([k]) => k)).toEqual([id, "bimported01"]);
  });
});

describe("投標估價:設定與權限", () => {
  it("伺服器只收清單上的 store / key;資料夾連結不收", () => {
    expect(isBidKey("cases", "BID-11512-001")).toBe(true);
    expect(isBidKey("kv", "settings")).toBe(true);
    expect(isBidKey("kv", "price")).toBe(true);
    for (const [s, k] of [
      ["kv", "dir"],
      ["kv", "cdir:BID-1"],
      ["blobs", "b123456"],
      ["cases", "a/b"],
      ["cases", ""],
      ["cases", "有 空白"],
    ]) {
      expect(isBidKey(s, k), `${s}/${k}`).toBe(false);
    }
  });

  it("程式檔:只送清單上的副檔名,入口沒有副檔名", () => {
    expect(resolveBidAppFile(["index"])).toEqual({ file: "index.html", contentType: "text/html; charset=utf-8" });
    expect(resolveBidAppFile(["xlsx.js"])?.file).toBe("xlsx.js");
    for (const bad of [["index.html"], [".env"], ["..", "x.js"], ["a.exe"], []]) {
      expect(resolveBidAppFile(bad), bad.join("/")).toBeNull();
    }
    expect(isBidVersion("yumin-2026-12-20")).toBe(true);
    expect(isBidVersion("../x")).toBe(false);
  });

  it("mod.bid:核定人預設有、在工務那一區、只有核定人能開給辦公室助理", () => {
    const m = MODULES.find((x) => x.key === "bid")!;
    expect(m.path).toBe("/bid");
    expect(m.zone).toBe("office");
    expect(m.roles).toEqual(["owner"]);
    const def = permDef(BID_PERM)!;
    expect(def.wired).toBe(true);
    const owner = { id: "o", role: "owner" as const, systemAdmin: false };
    const office = { id: "a", role: "office_staff" as const, systemAdmin: false };
    expect(
      checkOverrideChange({ actor: owner, target: { id: "t", role: "office_staff" }, permKey: BID_PERM, effect: "grant" }).ok,
    ).toBe(true);
    expect(
      checkOverrideChange({ actor: office, target: { id: "t", role: "office_staff" }, permKey: BID_PERM, effect: "grant" }).ok,
    ).toBe(false);
    for (const target of ["site_supervisor", "field_assistant", "reviewer"] as const) {
      expect(
        checkOverrideChange({ actor: owner, target: { id: "t", role: target }, permKey: BID_PERM, effect: "grant" }).ok,
        target,
      ).toBe(false);
    }
  });

  it("合併共用設定的規則", async () => {
    const store = await openTab(new FakeServer());
    expect(
      store._mergeSettings(
        { mk: 12, laborMap: { a: 1 }, seq: { "11512": 2, "11601": 1 } },
        { mk: 10, laborMap: { b: 2 }, pats: ["x"], seq: { "11512": 5 } },
      ),
    ).toEqual({ mk: 12, laborMap: { b: 2, a: 1 }, pats: ["x"], seq: { "11512": 5, "11601": 1 } });
    await settle();
  });
});
