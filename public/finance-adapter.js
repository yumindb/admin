/* 裕民系統 × 財務系統:儲存層轉接(頂替 Phil 的 storage.js)。
   Phil 的畫面與程式(index.html / app.js)一個字不改,它只認得 window.claude.use("db" | "assets" | "downloads" | "user" | "sample")
   與 window.BU(id)。這個檔把那一層接到裕民系統:資料存資料庫、附件存 Storage、登入與權限用裕民的。
   說明與介面對照見 docs/FINANCE.md;行為由 lib/__tests__/finance-adapter.test.ts 釘住。

   跟他原本的儲存層一樣的地方:
   - 先存成功、才更新記憶體並通知畫面;存失敗就丟例外,記憶體維持原樣。
   - data() 回傳複本;集合的快照依路徑排序;update 是深層合併(陣列整個換掉),文件不存在時丟 invalid_argument。
   不一樣的地方:
   - 每份文件帶版本號。存的時候把「我手上這份是第幾版」一起送出去,資料庫發現已經被別人改過就不存,
     這邊丟例外(畫面會顯示儲存失敗的原因),同時把最新的內容更新到畫面上。
   - update 只改幾個欄位:別人改的是別的欄位時,會在最新的內容上重做一次;改到同一個欄位才算衝突。
   - 每 20 秒(以及切回這個分頁時)問一次伺服器「有沒有別人改的」,有就更新畫面。 */
(function () {
  "use strict";

  var API = "/api/finance";
  var POLL_MS = 20000;
  var MAX_ASSET_BYTES = 20 * 1024 * 1024;
  var ASSET_TYPE_RE = /^(image\/(png|jpeg|gif|webp)|application\/pdf)$/;

  /* 他的畫面把 e.code 直接放進訊息:「儲存失敗(<code>),請再試一次。」,所以這裡寫成看得懂的話 */
  var CODE = {
    conflict: "別人剛改過這筆資料，畫面已經更新成最新的",
    offline: "網路不通",
    auth: "登入已過期，請重新整理頁面",
    forbidden: "沒有使用權限",
    notReady: "財務資料表還沒建立",
    tooLarge: "資料太大",
    server: "系統忙碌"
  };

  var mem = {}; /* path -> { d: 內容, v: 版本號 } */
  var subs = [];
  var cursor = 0;
  var me = null;
  var loaded = false;
  var loadError = null;
  var meta = { fromCache: false, hasPendingWrites: false };

  var clone = function (o) { return JSON.parse(JSON.stringify(o)); };

  /* 比對內容用:欄位順序不影響結果(資料庫的 jsonb 會重排欄位) */
  function stable(o) {
    if (o === null || typeof o !== "object") return JSON.stringify(o === undefined ? null : o);
    if (Array.isArray(o)) return "[" + o.map(stable).join(",") + "]";
    return "{" + Object.keys(o).filter(function (k) { return o[k] !== undefined; }).sort().map(function (k) {
      return JSON.stringify(k) + ":" + stable(o[k]);
    }).join(",") + "}";
  }

  function merge(a, b) {
    Object.keys(b).forEach(function (k) {
      var v = b[k];
      a[k] = v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object" && !Array.isArray(a[k])
        ? merge(Object.assign({}, a[k]), v)
        : v;
    });
    return a;
  }

  function dsnap(p) {
    var e = mem[p];
    return {
      id: p.split("/").pop(),
      exists: e !== undefined,
      data: function () { return e === undefined ? undefined : clone(e.d); },
      metadata: meta
    };
  }

  function csnap(col) {
    var n = col.split("/").length + 1;
    var docs = Object.keys(mem).filter(function (p) {
      return p.indexOf(col + "/") === 0 && p.split("/").length === n;
    }).sort().map(dsnap);
    return { docs: docs, size: docs.length, empty: !docs.length, metadata: meta, docChanges: function () { return []; } };
  }

  var parentOf = function (p) { return p.slice(0, p.lastIndexOf("/")); };

  /* 通知畫面:同一個集合一次只通知一遍(一次同步進來很多筆時,畫面不用重畫很多次) */
  function fireMany(paths) {
    var cols = {}, docs = {};
    paths.forEach(function (p) { cols[parentOf(p)] = true; docs[p] = true; });
    subs.slice().forEach(function (s) {
      try {
        if (s.k === "c" && cols[s.p]) s.cb(csnap(s.p));
        if (s.k === "d" && docs[s.p]) s.cb(dsnap(s.p));
      } catch (e) { console.error(e); }
    });
  }
  var fire = function (p) { fireMany([p]); };
  function fireAll() {
    subs.slice().forEach(function (s) {
      try { s.cb(s.k === "c" ? csnap(s.p) : dsnap(s.p)); } catch (e) { console.error(e); }
    });
  }

  /* ---------- 跟伺服器講話 ---------- */

  async function call(method, url, body) {
    var res;
    try {
      res = await fetch(url, {
        method: method,
        credentials: "same-origin",
        cache: "no-store",
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch (e) {
      throw { code: CODE.offline, message: String(e) };
    }
    var type = (res.headers.get("content-type") || "").toLowerCase();
    /* 登入過期時 proxy 會把請求導去登入頁:拿到的是一頁 HTML,不是 JSON */
    if (res.redirected || type.indexOf("application/json") < 0) {
      throw { code: res.status === 404 ? CODE.forbidden : CODE.auth, status: res.status };
    }
    var json;
    try { json = await res.json(); } catch { throw { code: CODE.server, status: res.status }; }
    if (res.ok) return json;
    if (res.status === 409) return { conflict: true, v: json.v, x: json.x === true, d: json.d };
    var c = json && json.code;
    if (res.status === 401) throw { code: CODE.auth, status: 401 };
    if (res.status === 404) throw { code: CODE.forbidden, status: 404 };
    if (res.status === 413 || c === "too_large") throw { code: body && body.action ? "too_large" : CODE.tooLarge, status: res.status };
    if (c === "not_ready") throw { code: CODE.notReady, status: res.status };
    /* 附件的錯誤代碼他的畫面認得(unsupported_type / too_large / invalid_request),原樣丟回去 */
    if (c === "unsupported_type" || c === "invalid_request") throw { code: c, status: res.status };
    throw { code: CODE.server, status: res.status };
  }

  /* 伺服器說的「現在的樣子」寫進記憶體。只往新的版本走,不會被比較舊的回應蓋回去。 */
  function absorb(rows) {
    var changed = [];
    rows.forEach(function (r) {
      var cur = mem[r.p];
      if (r.x) {
        if (cur !== undefined && cur.v < r.v) { delete mem[r.p]; changed.push(r.p); }
      } else if (cur === undefined || cur.v < r.v) {
        mem[r.p] = { d: r.d, v: r.v };
        changed.push(r.p);
      }
    });
    return changed;
  }

  /* 存檔衝突時,伺服器把現在的內容一起回來:不管版本新舊都照它的(它就是資料庫現在的樣子) */
  function adopt(p, r) {
    /* 版本號 0 但有內容 = 資料庫裡還沒存過、內容來自站內資料(員工名單、出勤) */
    if (r.x || (!r.v && !r.d)) delete mem[p];
    else mem[p] = { d: r.d, v: r.v || 0 };
    fire(p);
  }

  var syncing = null;
  function sync() {
    if (syncing) return syncing;
    syncing = (async function () {
      try {
        var snap = await call("GET", API + "/docs?since=" + cursor);
        var changed = absorb(snap.docs || []);
        if (snap.cursor > cursor) cursor = snap.cursor;
        if (changed.length) fireMany(changed);
        return changed.length;
      } finally { syncing = null; }
    })();
    return syncing;
  }

  async function load() {
    try {
      var snap = await call("GET", API + "/docs");
      mem = {};
      absorb(snap.docs || []);
      cursor = snap.cursor || 0;
      me = snap.me && snap.me.id ? snap.me : null;
      loaded = true;
      loadError = null;
    } catch (e) {
      loaded = false;
      loadError = e;
    }
    return loaded;
  }

  /* ---------- 寫入:一筆一筆排隊,前一筆有結果才送下一筆 ---------- */

  var queue = Promise.resolve();
  function enqueue(fn) {
    var run = queue.then(fn, fn);
    queue = run.then(function () {}, function () {});
    return run;
  }

  function needLoaded() {
    if (!loaded) throw { code: (loadError && loadError.code) || CODE.offline };
  }

  function post(op, p, data, base) {
    return call("POST", API + "/docs", op === "delete" ? { op: op, path: p, base: base } : { op: op, path: p, data: data, base: base });
  }

  function setDoc(p, d) {
    /* 呼叫的當下就複製一份:排隊等前一筆的期間,畫面再怎麼改那個物件都不影響這一筆 */
    var data = clone(d);
    return enqueue(async function () {
      needLoaded();
      var cur = mem[p];
      var r = await post("set", p, data, cur ? cur.v : 0);
      /* r.d:這份文件有併進站內資料(員工名單、出勤)時,伺服器回的是併完之後的樣子 */
      if (!r.conflict) { mem[p] = { d: r.d || data, v: r.v }; fire(p); return; }
      adopt(p, r);
      /* 資料庫裡已經是我要存的內容(上一次其實有存進去,只是回應沒收到)→ 當作成功 */
      if (mem[p] && stable(mem[p].d) === stable(data)) return;
      throw { code: CODE.conflict };
    });
  }

  function updateDoc(p, d) {
    var patch = clone(d), keys = Object.keys(patch);
    return enqueue(async function () {
      needLoaded();
      for (var i = 0; i < 3; i++) {
        var cur = mem[p];
        if (cur === undefined) throw { code: "invalid_argument", message: "document does not exist" };
        var next = merge(clone(cur.d), clone(patch));
        var r = await post("set", p, next, cur.v);
        if (!r.conflict) { mem[p] = { d: r.d || next, v: r.v }; fire(p); return; }
        var before = cur.d;
        adopt(p, r);
        var now = mem[p];
        if (now === undefined) throw { code: CODE.conflict };
        if (stable(now.d) === stable(next)) return;
        /* 別人改的是別的欄位 → 在最新的內容上重做;改到我要改的欄位 → 衝突 */
        var same = keys.every(function (k) { return stable(before[k]) === stable(now.d[k]); });
        if (!same) throw { code: CODE.conflict };
      }
      throw { code: CODE.conflict };
    });
  }

  function deleteDoc(p) {
    return enqueue(async function () {
      needLoaded();
      var cur = mem[p];
      if (cur === undefined) return;
      var r = await post("delete", p, null, cur.v);
      if (!r.conflict) { delete mem[p]; fire(p); return; }
      adopt(p, r);
      if (mem[p] === undefined) return;
      throw { code: CODE.conflict };
    });
  }

  /* ---------- 他的程式看到的介面 ---------- */

  function subscribe(kind, p, cb, onErr) {
    var s = { k: kind, p: p, cb: cb, err: onErr };
    subs.push(s);
    setTimeout(function () {
      try {
        if (loaded) cb(kind === "c" ? csnap(p) : dsnap(p));
        else if (typeof onErr === "function") onErr({ code: (loadError && loadError.code) || CODE.offline });
      } catch (e) { console.error(e); }
    }, 0);
    return function () { var i = subs.indexOf(s); if (i >= 0) subs.splice(i, 1); };
  }

  function docRef(p) {
    return {
      id: p.split("/").pop(),
      path: p,
      get: async function () { return dsnap(p); },
      set: function (d) { return setDoc(p, d); },
      update: function (d) { return updateDoc(p, d); },
      delete: function () { return deleteDoc(p); },
      onSnapshot: function (cb, onErr) { return subscribe("d", p, cb, onErr); }
    };
  }

  function colRef(col) {
    return {
      path: col,
      doc: function (id) {
        return docRef(col + "/" + (id || "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)));
      },
      get: async function () { return csnap(col); },
      onSnapshot: function (cb, onErr) { return subscribe("c", col, cb, onErr); }
    };
  }

  var db = { doc: docRef, collection: colRef };

  window.BU = function (id) { return id ? API + "/file/" + encodeURIComponent(id) : ""; };

  var assets = {
    upload: async function (b) {
      if (!b || !b.size) throw { code: "invalid_request" };
      if (!ASSET_TYPE_RE.test(b.type)) throw { code: "unsupported_type" };
      if (b.size > MAX_ASSET_BYTES) throw { code: "too_large" };
      var s = await call("POST", API + "/assets", { action: "sign", type: b.type, size: b.size });
      /* 檔案直接傳給 Storage(一次性的上傳網址),不經過裕民系統的伺服器 */
      var form = new FormData();
      form.append("cacheControl", "3600");
      form.append("", b);
      var up;
      try { up = await fetch(s.uploadUrl, { method: "PUT", body: form }); }
      catch (e) { throw { code: CODE.offline, message: String(e) }; }
      if (!up.ok) throw { code: up.status === 413 ? "too_large" : up.status === 415 || up.status === 422 ? "unsupported_type" : CODE.server, status: up.status };
      var c = await call("POST", API + "/assets", { action: "commit", id: s.id });
      return { id: c.id, url: window.BU(c.id), sizeBytes: c.sizeBytes, contentType: c.contentType };
    },
    delete: async function (id) {
      await call("POST", API + "/assets", { action: "delete", id: id });
      return { deleted: true };
    },
    list: async function () { return { assets: [], usage: {} }; }
  };

  function save(filename, data) {
    var b = data instanceof Blob ? data : new Blob([data]);
    var a = document.createElement("a");
    a.href = URL.createObjectURL(b);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  var downloads = { save: async function (r) { save(r.filename, r.data); return { status: "saved" }; } };

  var user = {
    id: async function () { return me ? me.id : null; },
    profiles: async function (ids) {
      var r = await call("POST", API + "/profiles", { ids: ids || [] });
      var out = {};
      Object.keys(r.names || {}).forEach(function (id) { out[id] = { name: r.names[id] }; });
      return out;
    }
  };

  var DEF_ACCTS = [{ n: "現金", t: "現金", co: "" }];

  var ready = (async function () {
    await load();
    /* 跟他原本的儲存層一樣:一筆帳戶都沒有時先放一個「現金」。別人同時也在建的話會被版本檢查擋下,沒關係。 */
    if (loaded && mem["settings/accounts"] === undefined) {
      try { await setDoc("settings/accounts", { list: DEF_ACCTS }); } catch { /* 下次再說 */ }
    }
  })();

  /* 第一次沒讀到(網路斷了一下):之後每次同步的時間點重讀,讀到了就把所有畫面補上 */
  async function tick() {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    try {
      if (!loaded) {
        if (await load()) fireAll();
      } else {
        await sync();
      }
    } catch { /* 同步失敗不吵使用者;下一輪再試。存檔時真的連不上會有訊息。 */ }
  }

  ready.then(function () {
    setInterval(tick, POLL_MS);
    var last = 0;
    var soon = function () {
      var now = Date.now();
      if (now - last < 3000) return;
      last = now;
      tick();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", soon);
    window.addEventListener("focus", soon);
    window.addEventListener("online", soon);
  });

  window.claude = {
    use: async function (n) {
      await ready;
      if (n === "db") return db;
      if (n === "assets") return assets;
      if (n === "downloads") return downloads;
      if (n === "user") return me ? user : null;
      /* "sample"(拍照自動辨識)這一版沒有接:回 null,他的畫面會自己把那個功能收起來 */
      return null;
    }
  };

  /* 給測試與查問題用 */
  window.ymFinanceAdapter = {
    sync: sync,
    ready: ready,
    state: function () { return { loaded: loaded, cursor: cursor, docs: Object.keys(mem).length, me: me }; }
  };
})();
