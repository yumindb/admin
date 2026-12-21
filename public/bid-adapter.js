/* 投標估價系統的儲存轉接層(裕民系統版)。
 *
 * Phil 的程式原本把資料存在瀏覽器的 IndexedDB(src/store.js)。這個檔頂替那個 STORE,介面一模一樣
 * (open / get / put / del / all / clearAll / putBlob / uid / noidb),資料改存到裕民系統:
 *
 *   cases(投標案)、kv 的 settings / price / hist → /api/bid/store(正本 bid_raw,帶版本號)
 *   blobs(標單 Excel、合約)                       → /api/bid/blob(bucket bid-files)
 *   kv 的 dir / hdir / cdir:<案件>(資料夾連結)    → 還是這台電腦的 IndexedDB
 *       (瀏覽器給的「這台電腦上的資料夾」鑰匙,存不到伺服器,也不該共用)
 *
 * 存檔:他的程式每改一下就存(250ms),一個投標案可能好幾 MB,所以這裡合併 — 停手 2.5 秒才送,
 * 一直在改的話最多 10 秒送一次;內容沒變不送;壓縮後才送。put() 的 promise 在真的存進去之後才完成,
 * 他畫面右上角的「已存檔／存檔失敗」就照常運作。
 *
 * 兩個人同時改:伺服器發現版本號對不上就不寫(見 migration-2.52 的 bid_write)。
 *   投標案 → 存檔失敗,請對方重新整理;settings → 自動合併後再存;price / hist → 後存的贏(整份重讀的資料)。
 *
 * 這個檔是公開的靜態檔,沒有任何機密;資料都要登入、有投標估價權限才拿得到。
 */
var STORE = (function () {
  "use strict";

  var API = "/api/bid";
  var SHARED_KV = { settings: 1, price: 1, hist: 1 };
  var FORCE_KV = { price: 1, hist: 1 };
  var DEBOUNCE_MS = 2500;
  var MAX_WAIT_MS = 10000;

  /** 伺服器上每一筆的狀態:"cases/BID-…" → { v: 版本號, d: 內容(讀過才有), sent: 上次送出的 JSON } */
  var items = new Map();
  var cache = new Map(); // blobs:id → Blob
  var queues = new Map(); // 等著送出去的寫入

  function k(st, key) {
    return st + "/" + key;
  }

  /* ---------------- 本機 IndexedDB:只放資料夾連結 ---------------- */
  var ldb = null;
  function openLocal() {
    return new Promise(function (res) {
      var r;
      try {
        r = indexedDB.open("bid01-handles", 1);
      } catch (e) {
        return res();
      }
      r.onupgradeneeded = function () {
        if (!r.result.objectStoreNames.contains("kv")) r.result.createObjectStore("kv");
      };
      r.onsuccess = function () {
        ldb = r.result;
        res();
      };
      r.onerror = function () {
        res();
      };
    });
  }
  function ltx(mode, fn) {
    return new Promise(function (res, rej) {
      if (!ldb) return res(undefined);
      var t = ldb.transaction("kv", mode);
      var out = fn(t.objectStore("kv"));
      t.oncomplete = function () {
        res(out && out.result !== undefined ? out.result : undefined);
      };
      t.onerror = t.onabort = function () {
        rej(t.error || new Error("這台電腦的瀏覽器存不了資料夾連結"));
      };
    });
  }

  /* ---------------- 跟伺服器講話 ---------------- */
  function fail(res, body) {
    var code = body && body.code;
    if (res.status === 401) return new Error("登入已經過期，請重新整理頁面再登入");
    if (res.status === 404) return new Error("沒有投標估價的權限");
    if (code === "too_large") return new Error("資料太大，存不進去（請通知系統管理者）");
    if (code === "not_ready") return new Error("系統還沒準備好（資料表沒建立），請通知系統管理者");
    return new Error("連不到裕民系統，請檢查網路後再試一次");
  }

  /**
   * 登入過期時 proxy 會把請求轉去登入頁(307),fetch 自動跟過去 → 拿到的是 200 的網頁,不是 401。
   * 不擋的話,存檔會被當成成功或跳出看不懂的英文錯誤。
   */
  function expired(res, body) {
    return res.redirected === true || (res.ok && body === null);
  }
  function expiredError() {
    return new Error("登入已經過期，剛剛的修改還沒存進去。請另開一個分頁登入，再回來改一下任何一格就會存");
  }

  async function getJson(url) {
    var res;
    try {
      res = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    } catch (e) {
      throw new Error("連不到裕民系統，請檢查網路後再試一次");
    }
    var body = null;
    try {
      body = await res.json();
    } catch (e) {}
    if (expired(res, body)) throw expiredError();
    if (!res.ok) throw fail(res, body);
    return body;
  }

  async function gzip(text) {
    if (typeof CompressionStream === "undefined") return { body: text, enc: "" };
    var cs = new CompressionStream("gzip");
    var stream = new Blob([text]).stream().pipeThrough(cs);
    return { body: await new Response(stream).arrayBuffer(), enc: "gzip" };
  }

  async function postStore(payload) {
    var z = await gzip(JSON.stringify(payload));
    var headers = { "Content-Type": "application/json" };
    if (z.enc) headers["X-Bid-Encoding"] = z.enc;
    var res;
    try {
      res = await fetch(API + "/store", { method: "POST", credentials: "same-origin", headers: headers, body: z.body });
    } catch (e) {
      throw new Error("連不到裕民系統，請檢查網路後再試一次");
    }
    var body = null;
    try {
      body = await res.json();
    } catch (e) {}
    if (expired(res, body)) throw expiredError();
    if (res.status === 409) return { conflict: true, body: body || {} };
    if (!res.ok) throw fail(res, body);
    return { ok: true, v: body.v };
  }

  /** 讀一筆(還沒讀過才去拿) */
  async function load(st, key) {
    var it = items.get(k(st, key));
    if (!it) return undefined;
    if (!("d" in it)) {
      var r = await getJson(API + "/store?s=" + encodeURIComponent(st) + "&k=" + encodeURIComponent(key));
      if (!r || r.missing) {
        items.delete(k(st, key));
        return undefined;
      }
      it.v = r.v;
      it.d = r.d;
      it.sent = JSON.stringify(r.d);
    }
    return it.d;
  }

  /* ---------------- 寫入排隊 ---------------- */

  /** settings 撞到別人:兩邊合併(別人新增的設定留著,我改的蓋過去;流水號取大的),再存一次 */
  function mergeSettings(mine, theirs) {
    var out = Object.assign({}, theirs || {}, mine || {});
    for (var f in mine || {}) {
      var a = mine[f];
      var b = theirs && theirs[f];
      if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
        out[f] = Object.assign({}, b, a);
      }
    }
    if (theirs && theirs.seq && mine && mine.seq) {
      out.seq = Object.assign({}, theirs.seq, mine.seq);
      for (var ym in theirs.seq) out.seq[ym] = Math.max(Number(theirs.seq[ym]) || 0, Number(mine.seq[ym]) || 0);
    }
    return out;
  }

  async function send(id, q) {
    var parts = id.split("/");
    var st = parts[0];
    var key = parts.slice(1).join("/");
    var it = items.get(id) || { v: 0 };
    var value = q.value;
    var text = q.remove ? null : JSON.stringify(value);
    if (!q.remove && "sent" in it && it.sent === text) return; // 沒變
    for (var attempt = 0; attempt < 3; attempt++) {
      var r = await postStore({
        op: q.remove ? "delete" : "set",
        s: st,
        k: key,
        d: q.remove ? undefined : value,
        base: it.v || 0,
      });
      if (r.ok) {
        if (q.remove) {
          items.delete(id);
        } else {
          items.set(id, { v: r.v, d: value, sent: text });
        }
        return;
      }
      var cur = r.body || {};
      if (st === "kv" && key === "settings" && !q.remove) {
        // 拿別人的那一份來合併
        var fresh = await getJson(API + "/store?s=kv&k=settings");
        it = { v: fresh && !fresh.missing ? fresh.v : 0 };
        value = mergeSettings(value, fresh && fresh.d);
        text = JSON.stringify(value);
        continue;
      }
      if (q.remove && cur.x) {
        items.delete(id);
        return;
      }
      var who = cur.by ? "（" + cur.by + "）" : "";
      throw new Error("別人" + who + "剛改過這個投標案，請重新整理頁面後再改（這次的修改沒有存進去）");
    }
    throw new Error("一直跟別人的修改撞在一起，請重新整理頁面再試一次");
  }

  function flush(id) {
    var q = queues.get(id);
    if (!q || q.running) return;
    clearTimeout(q.timer);
    q.timer = null;
    q.running = true;
    var waiting = q.waiting;
    var job = { value: q.value, remove: q.remove };
    q.waiting = [];
    q.first = 0;
    send(id, job).then(
      function () {
        waiting.forEach(function (w) {
          w.res();
        });
      },
      function (e) {
        waiting.forEach(function (w) {
          w.rej(e);
        });
      },
    ).then(function () {
      q.running = false;
      if (q.waiting.length) schedule(id, q);
      else queues.delete(id);
    });
  }

  function schedule(id, q) {
    clearTimeout(q.timer);
    var now = Date.now();
    if (!q.first) q.first = now;
    var wait = Math.max(0, Math.min(DEBOUNCE_MS, q.first + MAX_WAIT_MS - now));
    q.timer = setTimeout(function () {
      flush(id);
    }, wait);
  }

  function enqueue(st, key, value, remove, immediate) {
    var id = k(st, key);
    var q = queues.get(id);
    if (!q) {
      q = { waiting: [], timer: null, running: false, first: 0 };
      queues.set(id, q);
    }
    q.value = value;
    q.remove = !!remove;
    return new Promise(function (res, rej) {
      q.waiting.push({ res: res, rej: rej });
      if (q.running) return; // 送完這一次會再排
      if (immediate) flush(id);
      else schedule(id, q);
    });
  }

  // 還有沒送出去的修改:離開前先問一聲,並試著立刻送
  function pending() {
    var n = 0;
    queues.forEach(function (q) {
      if (q.waiting.length || q.running) n++;
    });
    return n;
  }
  window.addEventListener("beforeunload", function (e) {
    if (!pending()) return;
    queues.forEach(function (_q, id) {
      flush(id);
    });
    e.preventDefault();
    e.returnValue = "";
  });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") {
      queues.forEach(function (_q, id) {
        flush(id);
      });
    }
  });

  /* ---------------- 檔案(標單 Excel、合約) ---------------- */
  async function uploadBlob(b, wantedId) {
    var body = await (async function () {
      var res = await fetch(API + "/blob", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "sign",
          id: wantedId || undefined,
          name: b.name || "",
          type: b.type || "application/octet-stream",
          size: b.size,
        }),
      }).catch(function () {
        throw new Error("連不到裕民系統，請檢查網路後再試一次");
      });
      var j = null;
      try {
        j = await res.json();
      } catch (e) {}
      if (expired(res, j)) throw expiredError();
      if (!res.ok) {
        if (j && j.code === "too_large") throw new Error("檔案太大（上限 25MB）");
        throw fail(res, j);
      }
      return j;
    })();
    var up = await fetch(body.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": b.type || "application/octet-stream", "x-upsert": "false" },
      body: b,
    }).catch(function () {
      throw new Error("檔案上傳失敗，請檢查網路後再試一次");
    });
    if (!up.ok) throw new Error("檔案上傳失敗（" + up.status + "）");
    var c = await fetch(API + "/blob", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "commit", id: body.id }),
    });
    if (!c.ok) throw new Error("檔案上傳後確認失敗，請再傳一次");
    cache.set(body.id, b);
    return body.id;
  }

  async function getBlob(id) {
    if (!id) return undefined;
    if (cache.has(id)) return cache.get(id);
    var res;
    try {
      res = await fetch(API + "/blob/" + encodeURIComponent(id), { credentials: "same-origin", cache: "no-store" });
    } catch (e) {
      throw new Error("連不到裕民系統，請檢查網路後再試一次");
    }
    // 正常也會轉址(到 Storage 的限時網址),所以要看是不是轉去登入頁
    if (res.redirected && String(res.url).split("?")[0].slice(-6) === "/login") throw expiredError();
    if (res.status === 404) return undefined;
    if (!res.ok) throw fail(res, null);
    var b = await res.blob();
    cache.set(id, b);
    return b;
  }

  /* ---------------- STORE 介面 ---------------- */
  async function open() {
    await openLocal();
    var r = await getJson(API + "/store");
    items.clear();
    (r.items || []).forEach(function (x) {
      items.set(k(x.s, x.k), { v: x.v });
    });
  }

  async function get(st, key) {
    if (st === "blobs") return getBlob(key);
    if (st === "kv" && !SHARED_KV[key]) return ltx("readonly", function (o) {
      return o.get(key);
    });
    return load(st, key);
  }

  function put(st, key, v) {
    if (st === "blobs") return uploadBlob(v, key).then(function () {});
    if (st === "kv" && !SHARED_KV[key]) return ltx("readwrite", function (o) {
      o.put(v, key);
    });
    // 價格表、以前的報價:整份換掉,後存的贏,馬上送
    if (st === "kv" && FORCE_KV[key]) return sendForce(key, v);
    return enqueue(st, key, v, false, false);
  }

  async function sendForce(key, v) {
    var text = JSON.stringify(v);
    var it = items.get(k("kv", key));
    if (it && it.sent === text) return;
    var z = await gzip(JSON.stringify({ op: "set", s: "kv", k: key, d: v, base: 0, force: true }));
    var headers = { "Content-Type": "application/json" };
    if (z.enc) headers["X-Bid-Encoding"] = z.enc;
    var res = await fetch(API + "/store", { method: "POST", credentials: "same-origin", headers: headers, body: z.body }).catch(function () {
      throw new Error("連不到裕民系統，請檢查網路後再試一次");
    });
    var body = null;
    try {
      body = await res.json();
    } catch (e) {}
    if (expired(res, body)) throw expiredError();
    if (!res.ok) throw fail(res, body);
    items.set(k("kv", key), { v: body.v, d: v, sent: text });
  }

  function del(st, key) {
    if (st === "blobs") {
      cache.delete(key);
      return fetch(API + "/blob", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "delete", id: key }),
      }).then(
        function () {},
        function () {},
      );
    }
    if (st === "kv" && !SHARED_KV[key]) return ltx("readwrite", function (o) {
      o.delete(key);
    });
    if (!items.has(k(st, key)) && !queues.has(k(st, key))) return Promise.resolve();
    return enqueue(st, key, null, true, true);
  }

  async function all(st) {
    if (st === "blobs") {
      // 只有「匯出全部資料」會用到:把系統裡的檔案一個一個拿回來
      var r = await getJson(API + "/blob");
      var out = [];
      for (var i = 0; i < (r.ids || []).length; i++) {
        var b = await getBlob(r.ids[i]);
        if (b) out.push([r.ids[i], b]);
      }
      return out;
    }
    if (st === "kv") {
      var kv = [];
      for (var key in SHARED_KV) {
        var v = await load("kv", key);
        if (v !== undefined) kv.push([key, v]);
      }
      return kv;
    }
    // 投標案:一次拿四筆,全部拿完
    var keys = [];
    items.forEach(function (_it, id) {
      if (id.indexOf(st + "/") === 0) keys.push(id.slice(st.length + 1));
    });
    var res = new Array(keys.length);
    var next = 0;
    async function worker() {
      while (next < keys.length) {
        var i = next++;
        res[i] = [keys[i], await load(st, keys[i])];
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()]);
    return res.filter(function (x) {
      return x[1] !== undefined;
    });
  }

  /** 「清除這台電腦的資料夾連結」:系統裡的資料不動 */
  async function clearAll() {
    if (ldb) ldb.close();
    ldb = null;
    await new Promise(function (r) {
      var q = indexedDB.deleteDatabase("bid01-handles");
      q.onsuccess = q.onerror = q.onblocked = r;
    });
  }

  var uid = function (p) {
    return (p || "") + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  };

  async function putBlob(b) {
    return uploadBlob(b, null);
  }

  return {
    open: open,
    get: get,
    put: put,
    del: del,
    all: all,
    clearAll: clearAll,
    putBlob: putBlob,
    uid: uid,
    get noidb() {
      return false;
    },
    /** 測試用 */
    _mergeSettings: mergeSettings,
  };
})();
