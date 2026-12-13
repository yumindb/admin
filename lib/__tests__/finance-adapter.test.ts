import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  FINANCE_ADAPTER_PATH,
  FINANCE_COLLECTIONS,
  isFinanceAssetId,
  isFinanceVersion,
  parseFinanceDocPath,
  resolveFinanceAppFile,
} from "../finance/config";
import { MODULES, permDef } from "../modules";
import { checkOverrideChange } from "../perms/rules";

/**
 * 財務系統第 1 步:我們的轉接層(public/finance-adapter.js)要對得上 Phil 原本的 storage.js。
 *
 * 做法:把轉接層丟進一個假的瀏覽器環境(node:vm),後面接一個假的伺服器 —
 * 假伺服器的版本檢查規則跟資料庫函式 finance_write() 一樣(migration-2.49 的自我檢查釘住真的那一份)。
 * 這裡釘的是「他的程式看到的行為」:快照的形狀與順序、存成功才更新、失敗丟例外、
 * 兩個人同時改同一筆時後寫的人被擋下來。
 */

const ADAPTER = readFileSync(join(__dirname, "..", "..", "public", "finance-adapter.js"), "utf8");

type Doc = { d: Record<string, unknown>; v: number; x: boolean };

class FakeServer {
  docs = new Map<string, Doc>();
  seq = 0;
  /** 下一次請求要怎麼壞:"offline" = 連不上;數字 = 回那個狀態碼 */
  failNext: "offline" | number | null = null;
  calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
  uploads: string[] = [];
  me = { id: "11111111-1111-4111-8111-111111111111", name: "測試會計" };

  put(path: string, d: Record<string, unknown>) {
    this.docs.set(path, { d: JSON.parse(JSON.stringify(d)), v: ++this.seq, x: false });
  }
  remove(path: string) {
    const cur = this.docs.get(path);
    if (cur) this.docs.set(path, { ...cur, v: ++this.seq, x: true });
  }
  live(path: string) {
    const cur = this.docs.get(path);
    return cur && !cur.x ? cur.d : undefined;
  }

  private json(body: unknown, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      redirected: false,
      headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "application/json" : null) },
      json: async () => JSON.parse(JSON.stringify(body)),
    };
  }

  fetch = async (url: string, init: { method?: string; body?: unknown } = {}) => {
    const method = init.method ?? "GET";
    if (url.startsWith("https://storage.test/")) {
      this.uploads.push(url);
      return { ok: true, status: 200 };
    }
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    this.calls.push({ method, url, body });
    if (this.failNext !== null) {
      const f = this.failNext;
      this.failNext = null;
      if (f === "offline") throw new TypeError("Failed to fetch");
      return this.json({ code: "unavailable" }, f);
    }

    if (url.startsWith("/api/finance/docs") && method === "GET") {
      const since = Number(new URL(url, "http://x").searchParams.get("since") ?? 0);
      const docs = [...this.docs.entries()]
        .filter(([, e]) => e.v > since && (since > 0 || !e.x))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([p, e]) => (e.x ? { p, v: e.v, x: true } : { p, v: e.v, d: e.d }));
      return this.json({ cursor: this.seq, docs, ...(since === 0 ? { me: this.me } : {}) });
    }
    if (url === "/api/finance/docs" && method === "POST") {
      const { op, path, data, base } = body as { op: string; path: string; data: Record<string, unknown>; base: number };
      const cur = this.docs.get(path);
      // 跟 finance_write() 同一套規則
      const okBase = !cur ? base === 0 : cur.x ? base === 0 : base === cur.v;
      if (!okBase) {
        return this.json(
          { code: "conflict", v: cur?.v ?? 0, ...(!cur || cur.x ? { x: true } : { d: cur.d }) },
          409,
        );
      }
      if (op === "delete") this.remove(path);
      else this.put(path, data);
      return this.json({ ok: true, v: this.seq });
    }
    if (url === "/api/finance/assets") {
      const b = body as { action: string; id?: string };
      if (b.action === "sign") return this.json({ id: "bfakeasset01", uploadUrl: "https://storage.test/up?token=t" });
      if (b.action === "commit") return this.json({ id: b.id, sizeBytes: 5, contentType: "image/png" });
      return this.json({ deleted: true });
    }
    if (url === "/api/finance/profiles") {
      return this.json({ names: { [this.me.id]: this.me.name } });
    }
    return this.json({ code: "not_found" }, 404);
  };
}

type Snap = {
  docs: { id: string; exists: boolean; data: () => Record<string, unknown> }[];
  size: number;
  empty: boolean;
  metadata: { fromCache: boolean };
};
type DocSnap = { id: string; exists: boolean; data: () => Record<string, unknown> | undefined };
type DocRef = {
  id: string;
  path: string;
  set: (d: unknown) => Promise<void>;
  update: (d: unknown) => Promise<void>;
  delete: () => Promise<void>;
  get: () => Promise<DocSnap>;
  onSnapshot: (cb: (s: DocSnap) => void, err?: (e: { code: string }) => void) => () => void;
};
type Db = {
  doc: (p: string) => DocRef;
  collection: (c: string) => {
    doc: (id?: string) => DocRef;
    get: () => Promise<Snap>;
    onSnapshot: (cb: (s: Snap) => void, err?: (e: { code: string }) => void) => () => void;
  };
};
type AdapterWindow = {
  claude: { use: (n: string) => Promise<unknown> };
  BU: (id: string) => string;
  ymFinanceAdapter: { sync: () => Promise<number>; ready: Promise<void> };
};

/** 開一個「瀏覽器分頁」:各自有自己的轉接層與記憶體,共用同一個假伺服器 */
async function openTab(server: FakeServer) {
  class FakeBlob {
    size: number;
    type: string;
    constructor(parts: unknown[] = [], opts: { type?: string } = {}) {
      this.size = parts.map(String).join("").length;
      this.type = opts.type ?? "";
    }
  }
  class FakeFormData {
    parts: [string, unknown][] = [];
    append(k: string, v: unknown) {
      this.parts.push([k, v]);
    }
  }
  const win: Record<string, unknown> = { addEventListener: () => {} };
  const context = vm.createContext({
    window: win,
    document: { visibilityState: "visible", addEventListener: () => {} },
    fetch: server.fetch,
    setTimeout,
    // 定時同步在測試裡手動觸發(ymFinanceAdapter.sync)
    setInterval: () => 0,
    console,
    Blob: FakeBlob,
    FormData: FakeFormData,
    URL,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Promise,
    encodeURIComponent,
  });
  vm.runInContext(ADAPTER, context);
  const w = win as unknown as AdapterWindow;
  const db = (await w.claude.use("db")) as Db;
  return { w, db, Blob: FakeBlob };
}

const tick = () => new Promise((r) => setTimeout(r, 5));
const code = async (p: Promise<unknown>) => p.then(() => "(沒有丟例外)", (e: { code?: string }) => e.code);

describe("財務轉接層:讀", () => {
  it("集合的快照依路徑排序、不含更深一層的文件、data() 是複本、fromCache 是 false", async () => {
    const server = new FakeServer();
    server.put("claims/n2", { amt: 2 });
    server.put("claims/n10", { amt: 10 });
    server.put("claims/n1", { amt: 1, log: { 0: "115/12/1 09:10" } });
    server.put("settings/accounts", { list: [{ n: "現金", t: "現金", co: "" }] });
    const { db } = await openTab(server);

    const snap = await db.collection("claims").get();
    expect(snap.docs.map((d) => d.id)).toEqual(["n1", "n10", "n2"]);
    expect(snap.size).toBe(3);
    expect(snap.empty).toBe(false);
    // 他的程式只在這個值是 false 時才把畫面標成「讀完了」
    expect(snap.metadata.fromCache).toBe(false);

    const first = snap.docs[0].data();
    (first.log as Record<string, string>)[0] = "被畫面改掉";
    first.amt = 999;
    expect((await db.collection("claims").get()).docs[0].data()).toEqual({
      amt: 1,
      log: { 0: "115/12/1 09:10" },
    });

    const one = await db.doc("settings/accounts").get();
    expect(one.exists).toBe(true);
    expect(one.id).toBe("accounts");
    expect((await db.doc("settings/nope").get()).exists).toBe(false);
    expect((await db.doc("settings/nope").get()).data()).toBeUndefined();
    expect((await db.collection("pays").get()).empty).toBe(true);
  });

  it("onSnapshot:訂閱後非同步先給一次,之後有變動再給;回傳的函式可以取消", async () => {
    const server = new FakeServer();
    server.put("settings/accounts", { list: [] });
    server.put("income/i1", { amt: 100 });
    const { db } = await openTab(server);
    const seen: number[] = [];
    const off = db.collection("income").onSnapshot((s) => seen.push(s.size));
    expect(seen).toEqual([]);
    await tick();
    expect(seen).toEqual([1]);
    await db.collection("income").doc("i2").set({ amt: 200 });
    expect(seen).toEqual([1, 2]);
    off();
    await db.collection("income").doc("i3").set({ amt: 300 });
    expect(seen).toEqual([1, 2]);
  });

  it("一筆帳戶都沒有時,先放一個「現金」(跟他原本的儲存層一樣)", async () => {
    const server = new FakeServer();
    await openTab(server);
    expect(server.live("settings/accounts")).toEqual({ list: [{ n: "現金", t: "現金", co: "" }] });
  });

  it("別人的變動:同步之後畫面收到,一個集合只通知一次;被刪掉的也會消失", async () => {
    const server = new FakeServer();
    server.put("settings/accounts", { list: [] });
    server.put("exp/x1", { amt: 1 });
    const { db, w } = await openTab(server);
    const sizes: number[] = [];
    db.collection("exp").onSnapshot((s) => sizes.push(s.size));
    await tick();

    server.put("exp/x2", { amt: 2 });
    server.put("exp/x3", { amt: 3 });
    server.remove("exp/x1");
    expect(await w.ymFinanceAdapter.sync()).toBe(3);
    expect(sizes).toEqual([1, 2]);
    expect((await db.collection("exp").get()).docs.map((d) => d.id)).toEqual(["x2", "x3"]);
    // 沒有新的變動就不通知
    expect(await w.ymFinanceAdapter.sync()).toBe(0);
    expect(sizes).toEqual([1, 2]);
  });

  it("一開始就讀不到:訂閱的錯誤回呼會被叫到(他的畫面顯示連線中斷),不是當成空的資料", async () => {
    const server = new FakeServer();
    server.failNext = "offline";
    const { db } = await openTab(server);
    const errors: string[] = [];
    let got = 0;
    db.collection("claims").onSnapshot(
      () => got++,
      (e) => errors.push(e.code),
    );
    await tick();
    expect(got).toBe(0);
    expect(errors).toEqual(["網路不通"]);
    expect(await code(db.collection("claims").doc("n1").set({ amt: 1 }))).toBe("網路不通");
    expect(server.docs.size).toBe(0);
  });
});

describe("財務轉接層:寫", () => {
  async function setup() {
    const server = new FakeServer();
    server.put("settings/accounts", { list: [] });
    server.put("claims/n1", { amt: 100, st: 0, log: { 0: "a" }, att: [{ id: "b1" }], note: "" });
    const tab = await openTab(server);
    return { server, ...tab };
  }

  it("set:存成功才更新並通知;送出去的是複本", async () => {
    const { server, db } = await setup();
    const fired: number[] = [];
    db.collection("pays").onSnapshot((s) => fired.push(s.size));
    await tick();
    const doc = { face: 500, alloc: [{ cid: "n1", amt: 500 }] };
    const p = db.collection("pays").doc("p1").set(doc);
    doc.face = 1; // 送出之後畫面再改,不影響已經送出的內容
    expect(fired).toEqual([0]);
    await p;
    expect(fired).toEqual([0, 1]);
    expect(server.live("pays/p1")).toEqual({ face: 500, alloc: [{ cid: "n1", amt: 500 }] });
  });

  it("set 失敗:丟例外、記憶體維持原樣、不通知", async () => {
    const { server, db } = await setup();
    let fired = 0;
    db.collection("claims").onSnapshot(() => fired++);
    await tick();
    server.failNext = 500;
    expect(await code(db.doc("claims/n1").set({ amt: 1 }))).toBe("系統忙碌");
    server.failNext = "offline";
    expect(await code(db.doc("claims/n1").set({ amt: 1 }))).toBe("網路不通");
    expect(fired).toBe(1);
    expect((await db.doc("claims/n1").get()).data()?.amt).toBe(100);
    expect(server.live("claims/n1")?.amt).toBe(100);
  });

  it("update:深層合併、陣列整個換掉、可以寫 null;文件不存在丟 invalid_argument", async () => {
    const { server, db } = await setup();
    await db.doc("claims/n1").update({ st: 1, log: { 1: "b" }, att: [], paid: null });
    expect(server.live("claims/n1")).toEqual({
      amt: 100,
      st: 1,
      log: { 0: "a", 1: "b" },
      att: [],
      note: "",
      paid: null,
    });
    await expect(db.doc("claims/none").update({ st: 1 })).rejects.toEqual({
      code: "invalid_argument",
      message: "document does not exist",
    });
  });

  it("delete:刪掉後集合裡就沒有;刪不存在的不算錯", async () => {
    const { server, db } = await setup();
    await db.doc("claims/n1").delete();
    expect(server.live("claims/n1")).toBeUndefined();
    expect((await db.collection("claims").get()).empty).toBe(true);
    await db.doc("claims/n1").delete();
    // 刪掉之後可以用同一個 id 再建
    await db.doc("claims/n1").set({ amt: 7 });
    expect(server.live("claims/n1")).toEqual({ amt: 7 });
  });

  it("沒給 id 的 doc():自動 id 的樣子跟他原本的一樣", async () => {
    const { db } = await setup();
    const ref = db.collection("income").doc();
    expect(ref.id).toMatch(/^d[0-9a-z]{8,9}[0-9a-z]{1,6}$/);
    expect(ref.path).toBe(`income/${ref.id}`);
    expect(parseFinanceDocPath(ref.path)).not.toBeNull();
  });

  it("連續寫同一份文件:排隊一筆一筆送,後面那筆用的是前面存完的版本", async () => {
    const { server, db } = await setup();
    await Promise.all([
      db.doc("settings/staff").set({ office: ["甲"] }),
      db.doc("settings/staff").set({ office: ["甲", "乙"] }),
      db.doc("settings/staff").update({ note: "x" }),
    ]);
    expect(server.live("settings/staff")).toEqual({ office: ["甲", "乙"], note: "x" });
  });
});

describe("財務轉接層:兩個人同時改同一筆", () => {
  async function two() {
    const server = new FakeServer();
    server.put("settings/accounts", { list: [{ n: "現金", t: "現金", co: "" }] });
    server.put("claims/n1", { amt: 100, st: 0, note: "" });
    server.put("claimbook/k001", { rows: [{ id: "k001-1", amt: 1 }, { id: "k001-2", amt: 2 }] });
    const a = await openTab(server);
    const b = await openTab(server);
    return { server, a, b };
  }
  const CONFLICT = "別人剛改過這筆資料，畫面已經更新成最新的";

  it("整包寫回去的資料(帳冊、主檔清單):後寫的人被擋下來,不會蓋掉先寫的;畫面換成最新的", async () => {
    const { server, a, b } = await two();
    const seenByB: unknown[] = [];
    b.db.collection("claimbook").onSnapshot((s) => seenByB.push(s.docs[0]?.data().rows));
    await tick();

    // 甲改第 1 列
    await a.db.doc("claimbook/k001").set({ rows: [{ id: "k001-1", amt: 111 }, { id: "k001-2", amt: 2 }] });
    // 乙還沒同步到,拿舊的那一包改第 2 列寫回去
    const attempt = b.db.doc("claimbook/k001").set({ rows: [{ id: "k001-1", amt: 1 }, { id: "k001-2", amt: 222 }] });
    expect(await code(attempt)).toBe(CONFLICT);

    expect(server.live("claimbook/k001")).toEqual({
      rows: [{ id: "k001-1", amt: 111 }, { id: "k001-2", amt: 2 }],
    });
    // 乙的畫面已經換成甲存的內容;照著最新的再做一次就會成功
    expect(seenByB.at(-1)).toEqual([{ id: "k001-1", amt: 111 }, { id: "k001-2", amt: 2 }]);
    await b.db.doc("claimbook/k001").set({ rows: [{ id: "k001-1", amt: 111 }, { id: "k001-2", amt: 222 }] });
    expect(server.live("claimbook/k001")).toEqual({
      rows: [{ id: "k001-1", amt: 111 }, { id: "k001-2", amt: 222 }],
    });
  });

  it("兩個人同時新增同一份(例:同一個月的帳冊):後到的被擋,不會蓋掉", async () => {
    const { server, a, b } = await two();
    await a.db.doc("work/115-12").set({ rows: [{ w: "甲" }] });
    expect(await code(b.db.doc("work/115-12").set({ rows: [{ w: "乙" }] }))).toBe(CONFLICT);
    expect(server.live("work/115-12")).toEqual({ rows: [{ w: "甲" }] });
  });

  it("update 改不同欄位:在最新的內容上重做,兩邊的修改都留著", async () => {
    const { server, a, b } = await two();
    await a.db.doc("claims/n1").update({ note: "甲的備註" });
    await b.db.doc("claims/n1").update({ st: 1 });
    expect(server.live("claims/n1")).toEqual({ amt: 100, st: 1, note: "甲的備註" });
  });

  it("update 改到同一個欄位(兩個人同時按核准):後按的人被擋", async () => {
    const { server, a, b } = await two();
    await a.db.doc("claims/n1").update({ st: 1, log: { 1: "甲 10:00" } });
    expect(await code(b.db.doc("claims/n1").update({ st: 1, log: { 1: "乙 10:00" } }))).toBe(CONFLICT);
    expect(server.live("claims/n1")).toEqual({ amt: 100, st: 1, note: "", log: { 1: "甲 10:00" } });
  });

  it("一個人改、另一個人刪:改的人被擋(文件不見了);刪的人碰到別人剛改過也被擋", async () => {
    const { server, a, b } = await two();
    await a.db.doc("claims/n1").delete();
    expect(await code(b.db.doc("claims/n1").update({ st: 1 }))).toBe(CONFLICT);
    expect(server.live("claims/n1")).toBeUndefined();
    expect((await b.db.doc("claims/n1").get()).exists).toBe(false);

    await a.db.doc("settings/accounts").set({ list: [] });
    expect(await code(b.db.doc("settings/accounts").delete())).toBe(CONFLICT);
    expect(server.live("settings/accounts")).toEqual({ list: [] });
  });

  it("其實已經存進去、只是回應沒收到:再按一次儲存當作成功,不會跳衝突", async () => {
    const { server, a } = await two();
    // 伺服器收到了,但這個分頁以為失敗(記憶體還是舊版本)
    server.put("claims/n1", { amt: 100, st: 2, note: "" });
    await a.db.doc("claims/n1").set({ note: "", st: 2, amt: 100 });
    expect(server.live("claims/n1")).toEqual({ amt: 100, st: 2, note: "" });
  });
});

describe("財務轉接層:附件、下載、使用者、其他介面", () => {
  async function setup() {
    const server = new FakeServer();
    server.put("settings/accounts", { list: [] });
    return { server, ...(await openTab(server)) };
  }

  it("BU(id) 是同步的,回固定網址;沒有 id 回空字串", async () => {
    const { w } = await setup();
    expect(w.BU("babc12345")).toBe("/api/finance/file/babc12345");
    expect(w.BU("")).toBe("");
  });

  it("上傳:先擋掉空檔、不收的類型、超過 20MB(錯誤代碼他的畫面認得),其餘走 登記 → 直傳 → 確認", async () => {
    const { server, w, Blob } = await setup();
    const assets = (await w.claude.use("assets")) as {
      upload: (b: unknown) => Promise<{ id: string; url: string; sizeBytes: number; contentType: string }>;
      delete: (id: string) => Promise<{ deleted: boolean }>;
      list: () => Promise<{ assets: unknown[] }>;
    };
    expect(await code(assets.upload(null))).toBe("invalid_request");
    expect(await code(assets.upload(new Blob([], { type: "image/png" })))).toBe("invalid_request");
    expect(await code(assets.upload(new Blob(["abc"], { type: "text/plain" })))).toBe("unsupported_type");
    expect(await code(assets.upload({ size: 20 * 1024 * 1024 + 1, type: "application/pdf" }))).toBe("too_large");
    expect(server.calls.filter((c) => c.url === "/api/finance/assets")).toEqual([]);

    const r = await assets.upload(new Blob(["hello"], { type: "image/png" }));
    expect(r).toEqual({
      id: "bfakeasset01",
      url: "/api/finance/file/bfakeasset01",
      sizeBytes: 5,
      contentType: "image/png",
    });
    expect(server.uploads).toEqual(["https://storage.test/up?token=t"]);
    expect(server.calls.filter((c) => c.url === "/api/finance/assets").map((c) => c.body?.action)).toEqual([
      "sign",
      "commit",
    ]);
    expect(await assets.delete("bfakeasset01")).toEqual({ deleted: true });
    expect(await assets.list()).toEqual({ assets: [], usage: {} });
  });

  it("user:id 是登入的人,profiles 回 { id: { name } };sample(拍照辨識)沒有接 → null", async () => {
    const { server, w } = await setup();
    const user = (await w.claude.use("user")) as {
      id: () => Promise<string>;
      profiles: (ids: string[]) => Promise<Record<string, { name: string }>>;
    };
    expect(await user.id()).toBe(server.me.id);
    expect(await user.profiles([server.me.id])).toEqual({ [server.me.id]: { name: "測試會計" } });
    expect(await w.claude.use("sample")).toBeNull();
    expect(await w.claude.use("whatever")).toBeNull();
    expect(await w.claude.use("downloads")).toHaveProperty("save");
  });
});

describe("財務系統的設定與權限", () => {
  it("文件路徑:只收清單上的集合、id 不能有斜線或空白", () => {
    expect(parseFinanceDocPath("claims/n1a2b3")).toEqual({ collection: "claims", docId: "n1a2b3" });
    expect(parseFinanceDocPath("settings/vendors")).toEqual({ collection: "settings", docId: "vendors" });
    expect(parseFinanceDocPath("invbooks/YM-115-11")).not.toBeNull();
    for (const bad of ["claims", "claims/", "/n1", "nope/x", "claims/a/b", "claims/a b", "profiles/x", 5, null]) {
      expect(parseFinanceDocPath(bad), String(bad)).toBeNull();
    }
    expect(new Set(FINANCE_COLLECTIONS).size).toBe(FINANCE_COLLECTIONS.length);
  });

  it("程式檔的網址:入口是沒有副檔名的 index;不收 .html、往上跳的路徑、不認得的副檔名", () => {
    expect(resolveFinanceAppFile(["index"])).toEqual({
      file: "index.html",
      contentType: "text/html; charset=utf-8",
    });
    expect(resolveFinanceAppFile(["app.js"])?.file).toBe("app.js");
    expect(resolveFinanceAppFile(["lib", "xlsx.full.min.js"])?.file).toBe("lib/xlsx.full.min.js");
    expect(resolveFinanceAppFile(["style.css"])?.contentType).toBe("text/css; charset=utf-8");
    for (const bad of [[], ["index.html"], [".."], ["lib", "..", "x.js"], ["a.exe"], [".env"], ["data", "ar.json", "x", "y", "z"]]) {
      expect(resolveFinanceAppFile(bad), bad.join("/")).toBeNull();
    }
    expect(isFinanceVersion("phil-2026-12-07")).toBe(true);
    expect(isFinanceVersion("../x")).toBe(false);
    expect(isFinanceVersion("Phil")).toBe(false);
    expect(isFinanceAssetId("bmj3k2x9abcdefgh12")).toBe(true);
    expect(isFinanceAssetId("x123456789")).toBe(false);
    expect(FINANCE_ADAPTER_PATH).toBe("/finance-adapter.js");
  });

  it("mod.finance:核定人預設有、三層都看這個權限、只有核定人能開給辦公室助理", () => {
    const m = MODULES.find((x) => x.key === "finance")!;
    expect(m.roles).toEqual(["owner"]);
    expect(m.zone).toBe("finance");
    const def = permDef("mod.finance")!;
    expect(def.wired).toBe(true);
    expect(def.grant).toEqual({ by: ["owner"], to: ["office_staff"] });
    // 其他功能的 mod.* 還是只決定導覽列(沒有因為這次的改動變成可以個人開通)
    expect(permDef("mod.payroll")!.wired).toBe(false);
    expect(permDef("mod.cases")!.grant).toBeUndefined();

    const owner = { id: "o", role: "owner" as const };
    const ok = checkOverrideChange({
      actor: owner,
      target: { id: "s", role: "office_staff" },
      permKey: "mod.finance",
      effect: "grant",
    });
    expect(ok.ok).toBe(true);
    for (const target of ["site_supervisor", "field_assistant", "reviewer"] as const) {
      expect(
        checkOverrideChange({ actor: owner, target: { id: "t", role: target }, permKey: "mod.finance", effect: "grant" }).ok,
        target,
      ).toBe(false);
    }
    expect(
      checkOverrideChange({
        actor: { id: "s1", role: "office_staff" },
        target: { id: "s2", role: "office_staff" },
        permKey: "mod.finance",
        effect: "grant",
      }).ok,
    ).toBe(false);
  });
});
