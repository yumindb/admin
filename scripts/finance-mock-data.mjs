#!/usr/bin/env node
/**
 * 財務系統（Phil 寫的單頁程式）測試站用的「假資料」產生器。
 *
 * 這裡產生的廠商、案場、員工、金額、票號、發票號碼全部是編的，只用來讓測試站每一個分頁都有東西可以看。
 * 不是裕民的真實資料，也不要拿去正式站。
 *
 *   node scripts/finance-mock-data.mjs                      印出 JSON（一行，和財務系統「匯出測試資料」同一種格式）
 *   node scripts/finance-mock-data.mjs --pretty             印出排版過的 JSON，方便人看
 *   node scripts/finance-mock-data.mjs --default-site "<案場名稱>"  另外加 3 張掛在這個案場底下的計價單（見下方說明）
 *
 * 格式：一個扁平的物件 { "<集合>/<文件 id>": 資料 }，就是 Phil 的 storage.js 裡 JSON.stringify(mem) 的樣子。
 * 每次執行的結果完全一樣（沒有用 Math.random()、Date.now()；變化的地方用固定種子的亂數）。
 *
 * 日期以民國 115 年 10～12 月為主（民國字串、不補零，例如 115/12/7），「今天」假設是 115/12/13。
 * 公司名稱只能是 裕民／銘毅／陸毅（app.js 寫死）；案場名稱 app.js 接受清單以外的名字，所以全部用假案場。
 * 但「案場」下拉選單一開始固定停在 app.js 寫死的第一個案場，前三個分頁要先切到「全部案場」才看得到假資料；
 * 想讓一打開就有東西，用 --default-site 帶那個案場的名稱（那 3 張的廠商與金額一樣是假的）。
 * 那個名稱是真的案場，所以**不寫在這個檔裡**（repo 是公開的）；scripts/finance-import.mjs 匯入時會從 Phil 的 app.js 讀出來帶進來。
 *
 * 金額不是手填的：付款金額、預付款／訂金扣回、發票簿金額都照 app.js 的算法（base／applyAdv／calc）算出來，
 * 所以改了某一張計價單的金額，相關的付款紀錄會跟著對。最後有一段自我檢查，對不起來會直接丟錯。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

// ---------- 日期與金額的小工具（和 app.js 同一套規則） ----------

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** 解析民國日期字串；不是真的存在的日期回 null（同 app.js 的 pd） */
function pd(s) {
  const m = /^(\d{2,3})\/(\d{1,2})\/(\d{1,2})$/.exec(String(s || "").trim());
  if (!m) return null;
  const y = +m[1];
  const mo = +m[2];
  const d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y + 1911, mo, 0)).getUTCDate()) return null;
  return { y, m: mo, d };
}
const dkey = (s) => {
  const p = pd(s);
  return p ? p.y * 10000 + p.m * 100 + p.d : 0;
};
/** 星期幾（0 = 週日）。一律用 UTC 算，結果不受執行電腦的時區影響 */
const weekday = (y, m, d) => new Date(Date.UTC(y + 1911, m - 1, d)).getUTCDay();
/** 下一個營業日（只跳過六日，同 app.js 的 nextBiz） */
function nextBiz(s) {
  const p = pd(s);
  const t = new Date(Date.UTC(p.y + 1911, p.m - 1, p.d + 1));
  while (t.getUTCDay() === 0 || t.getUTCDay() === 6) t.setUTCDate(t.getUTCDate() + 1);
  return `${t.getUTCFullYear() - 1911}/${t.getUTCMonth() + 1}/${t.getUTCDate()}`;
}
/** 支票預定到期日：估驗日加上票期月數後的月底（同 app.js 的 due） */
function due(d, term) {
  const p = pd(d);
  if (!p || !term) return "";
  let m = p.m + Math.round(term / 30);
  let y = p.y;
  while (m > 12) {
    m -= 12;
    y++;
  }
  return `${y}/${m}/${new Date(Date.UTC(y + 1911, m, 0)).getUTCDate()}`;
}
/** "115/11/9 15:30"（台北時間）→ 毫秒時間戳，給 paidTs／ts 用 */
function tsOf(stamp) {
  const [d, hm] = stamp.split(" ");
  const p = pd(d);
  const [h, mi] = hm.split(":").map(Number);
  return Date.UTC(p.y + 1911, p.m - 1, p.d, h - 8, mi);
}
const dateOf = (stamp) => stamp.split(" ")[0];
/** 營業稅：含稅總額 ÷ 21 四捨五入（同 app.js 的 vat） */
const vat = (a) => Math.round(a / 21);

/** 固定種子的亂數（mulberry32），只用在不影響對帳的小變化：簽核時間的分鐘、加班時數 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function must(cond, msg) {
  if (!cond) throw new Error(`finance-mock-data 自我檢查失敗：${msg}`);
}

// ---------- 計價單金額（照 app.js 的 base／useAdv／applyAdv／calc） ----------

const lkey = (c) => c.lid || [c.co, c.site, c.vendor, c.sub].join("|");
function base(c) {
  const sub = num(c.amt);
  const ret = Math.round(sub * num(c.rr));
  const tax = c.tax != null ? num(c.tax) : Math.round((sub - ret) * 0.05);
  return { sub, ret, tax, pay: sub - ret + tax };
}
function useAdv(L, last, pay) {
  const pre = Math.min(pay, L.pre);
  const want = last ? L.dep : Math.round(pay * L.ratio);
  return { pre, dep: Math.max(0, Math.min(want, L.dep, pay - pre)) };
}
/** 回傳每一張計價單這一期扣回多少預付款／訂金 */
function applyAdv(list) {
  const ADV = {};
  const LINE = {};
  list
    .filter((c) => !c.void)
    .sort((a, b) => num(a.p) - num(b.p) || dkey(a.d) - dkey(b.d))
    .forEach((c) => {
      const key = lkey(c);
      const L = LINE[key] || (LINE[key] = { pre: 0, dep: 0, depTot: 0, ratio: 0, advs: [] });
      const k = base(c);
      let u = { pre: 0, dep: 0 };
      if (c.kind) {
        if (num(c.st) === 4) {
          L.advs.push({ kind: c.kind, rem: k.pay, sub: k.sub, ct: num(c.ct), ts: num(c.paidTs) });
          if (c.kind === "pre") L.pre += k.pay;
          else {
            L.dep += k.pay;
            L.depTot += k.sub;
            if (num(c.ct) > 0) L.ratio = Math.min(1, L.depTot / num(c.ct));
          }
        }
      } else {
        const xt = num(c.st) === 4 ? num(c.paidTs) : 0;
        const E = L.advs.filter((a) => !xt || !a.ts || a.ts <= xt);
        const pre = E.filter((a) => a.kind === "pre");
        const dep = E.filter((a) => a.kind === "dep");
        const dt = dep.reduce((t, a) => t + a.sub, 0);
        const ct = dep.reduce((m, a) => Math.max(m, a.ct), 0);
        u = useAdv(
          {
            pre: pre.reduce((t, a) => t + a.rem, 0),
            dep: dep.reduce((t, a) => t + a.rem, 0),
            ratio: ct ? Math.min(1, dt / ct) : 0,
          },
          !!c.last,
          k.pay,
        );
        let p = u.pre;
        pre.forEach((a) => {
          const t = Math.min(a.rem, p);
          a.rem -= t;
          p -= t;
        });
        let q = u.dep;
        dep.forEach((a) => {
          const t = Math.min(a.rem, q);
          a.rem -= t;
          q -= t;
        });
        L.pre -= u.pre;
        L.dep -= u.dep;
      }
      ADV[c.id] = u;
    });
  return ADV;
}
function calc(c, ADV) {
  const k = base(c);
  const a = ADV[c.id] || { pre: 0, dep: 0 };
  const dep = a.pre + a.dep;
  const ded = num(c.ded);
  return { ...k, dep, ded, net: k.pay - dep - ded };
}

// ---------- 固定名稱（全部是假的） ----------

const SITE_A = "測試案場甲・新建工程";
const SITE_B = "測試案場乙・廠房增建";
const SITE_C = "測試案場丙・室內裝修";
const SITE_D = "測試案場丁・舊案"; // 只出現在「匯入的舊計價單」
/** 業主請款用的案名，故意和計價單的案場名稱不完全一樣（個案成本頁的名稱對照才有東西） */
const AR_C = "測試案場丙"; // 只差幾個字，app.js 會自動對到 SITE_C
const AR_D = "丁舊案（測試）"; // 靠 settings/sitealias 對到 SITE_D
const AR_E = "戊舊案（測試）"; // 沒有對照，會自己一列

const V1 = "測試水電行甲（假資料）";
const V2 = "測試鋼筋廠乙（假資料）";
const V3 = "測試模板工程丙（假資料）";
const V4 = "測試混凝土丁（假資料）";
const V5 = "測試油漆戊（假資料）";
const V6 = "測試五金行己（假資料）";
const V1_OLD = "測試水電行甲"; // 舊資料裡的另一種寫法，主檔頁示範「併入」

const ACC_YM = "裕民・測試銀行甲存";
const ACC_MY = "銘毅・測試銀行甲存";
const ACC_LY = "陸毅・測試銀行活存";
const ACC_BOSS = "測試負責人個人帳戶";
const CARD = "測試信用卡A";
const EMP_A = "測試員工A";
const EMP_B = "測試員工B";
const EMP_C = "測試員工C";
const EMP_D = "測試員工D"; // 辦公室員工（不算案場工數）

const ACCOUNTS = [
  { n: "現金", t: "現金", co: "" },
  { n: ACC_YM, t: "銀行帳戶", co: "裕民" },
  { n: ACC_MY, t: "銀行帳戶", co: "銘毅" },
  { n: ACC_LY, t: "銀行帳戶", co: "陸毅" },
  { n: ACC_BOSS, t: "個人帳戶", co: "" },
  { n: CARD, t: "信用卡", co: "" },
  { n: EMP_A, t: "代墊", co: "" },
  { n: EMP_B, t: "代墊", co: "" },
];

/**
 * @param {{ defaultSite?: string }} [opts] defaultSite：app.js 寫死的第一個案場的名稱；有給就另外加 3 張掛在它底下的計價單
 * @returns {Record<string, unknown>} { "<集合>/<文件 id>": 資料 }
 */
export function buildMockData(opts = {}) {
  const rnd = mulberry32(20261213);
  const mm = () => String(10 + Math.floor(rnd() * 50)); // 10～59 分
  const out = {};
  const put = (col, id, data) => {
    must(!(`${col}/${id}` in out), `重複的文件 ${col}/${id}`);
    out[`${col}/${id}`] = data;
  };

  // ===== 付款帳戶 =====
  put("settings", "accounts", { list: ACCOUNTS });

  // ===== 廠商合約（vcons）與廠商電話（vinfo）=====
  // 附件一律空的：假資料沒有真的檔案，放假的附件 id 只會變成壞掉的圖。
  const VC = {
    water: { id: "vcmock01", co: "裕民", site: SITE_A, vendor: V1, name: "給排水工程", ct: 800000 },
    rebar: { id: "vcmock02", co: "裕民", site: SITE_A, vendor: V2, name: "鋼筋工程", ct: 1200000 },
    form: { id: "vcmock03", co: "裕民", site: SITE_B, vendor: V3, name: "模板工程", ct: 600000 },
    conc: { id: "vcmock04", co: "銘毅", site: SITE_B, vendor: V4, name: "混凝土工程", ct: 500000 },
    paint: { id: "vcmock05", co: "陸毅", site: SITE_C, vendor: V5, name: "油漆工程", ct: 300000 },
    elec: { id: "vcmock06", co: "裕民", site: SITE_A, vendor: V1, name: "電氣工程", ct: 0 }, // 沒填合約總價的合約
    wood: { id: "vcmock07", co: "陸毅", site: SITE_C, vendor: V3, name: "木作工程", ct: 400000 },
  };
  Object.values(VC).forEach((v, i) => {
    put("vcons", v.id, { co: v.co, site: v.site, vendor: v.vendor, name: v.name, ct: v.ct, att: [], at: `115/10/${1 + i} 09:${mm()}` });
  });
  [
    [V1, "00-0000-0001"],
    [V2, "00-0000-0002"],
    [V3, "00-0000-0003"],
    [V6, "0900-000-006"],
  ].forEach(([vendor, tel], i) => put("vinfo", `vimock0${i + 1}`, { vendor, tel, at: `115/10/${2 + i} 10:${mm()}` }));

  // ===== 計價單（claims）=====
  /** @type {Map<string, any>} */
  const claims = new Map();
  /**
   * 建一張計價單，並依 stage（0～3）蓋到那一關。付款（第 4 關）另外用 pay()。
   * 簽核時間：建檔與現場工務在估驗日當天，會計助理是下一個營業日，總經理再下一個營業日。
   */
  function claim(id, o) {
    const sub = o.con ? o.con.name : "付款"; // 沒有合約（零星材料）歸在「付款」這條線
    const co = o.con ? o.con.co : o.co;
    const site = o.con ? o.con.site : o.site;
    const vendor = o.con ? o.con.vendor : o.vendor;
    const term = o.term || 0;
    const stage = o.stage || 0;
    const days = [o.d, o.d, nextBiz(o.d), nextBiz(nextBiz(o.d))];
    const hours = ["09", "11", "10", "10"];
    const log = {};
    for (let i = 0; i <= stage; i++) log[i] = `${days[i]} ${hours[i]}:${mm()}`;
    const doc = {
      site,
      sub,
      co,
      lid: [co, site, vendor, sub].join("|"),
      vendor,
      work: o.work,
      p: o.p,
      d: o.d,
      amt: o.amt,
      rr: o.rr || 0, // 保留款比例存成小數（10% → 0.1）
      ded: o.ded || 0,
      invNo: o.invNo || "",
      invD: o.invNo ? o.invD || o.d : "",
      invT: 0, // 下面算完應付再填
      term,
      chq: "",
      chqD: due(o.d, term),
      note: o.note || "",
      st: stage,
      log,
      src: "新增",
    };
    if (o.con) doc.vcid = o.con.id;
    if (o.kind) {
      doc.kind = o.kind;
      if (o.kind === "dep") doc.ct = o.con.ct;
    }
    if (o.noTax) doc.tax = 0; // 免稅（無發票）
    if (o.items) doc.items = o.items;
    if (o.bid) {
      doc.bid = o.bid;
      doc.bn = o.bn;
    }
    doc.invT = o.invT || base(doc).pay;
    claims.set(id, doc);
  }
  const claimList = () => [...claims].map(([id, c]) => ({ id, ...c }));

  /** 付款紀錄（pays），照 app.js 的 payClaims：金額當下算出來寫死在付款紀錄與計價單上 */
  const pays = new Map();
  function pay(pid, cids, o) {
    const cs = cids.map((id) => ({ id, ...claims.get(id) }));
    must(cs.every((c) => c.st === 3 && !c.void), `${pid}：只有待財務部付款的計價單可以付款`);
    must(new Set(cs.map((c) => c.co + "|" + c.vendor)).size === 1, `${pid}：一筆付款只能付同公司同廠商`);
    const ADV = applyAdv(claimList());
    const nets = {};
    const offs = {};
    cs.forEach((c) => {
      const k = calc(c, ADV);
      nets[c.id] = k.net;
      offs[c.id] = k.dep + k.ded;
    });
    const sum = cs.reduce((t, c) => t + nets[c.id], 0);
    const zero = !(sum > 0);
    const kind = zero ? "zero" : o.kind;
    must(kind === o.kind, `${pid}：預期是 ${o.kind}，算出來卻是 ${kind}（實付 ${sum}）`);
    const chq = kind === "chq";
    if (!zero) must(cs.every((c) => num(c.term) > 0 === chq), `${pid}：付款方式和計價單的付款條件不同`);
    const co = cs[0].co;
    const ts = tsOf(o.when);
    const doc = {
      kind,
      co,
      pco: co,
      acct: zero ? "" : o.acct,
      vendor: cs[0].vendor,
      no: chq ? o.no : "",
      due: chq ? o.due : "",
      d: chq || zero ? dateOf(o.when) : o.d,
      face: zero ? 0 : sum,
      alloc: cs.map((c) => ({ cid: c.id, amt: nets[c.id], off: offs[c.id], site: c.site, work: c.work, p: c.p })),
      at: o.when,
      ts,
    };
    if (o.repl) doc.repl = o.repl; // 換票：這張票取代哪一張
    if (o.cashD) doc.cashD = o.cashD; // 銀行實際兌現日
    pays.set(pid, doc);
    cs.forEach((c) => {
      const t = claims.get(c.id);
      Object.assign(t, { st: 4, pid, paid: nets[c.id], paidTs: ts });
      t.log[4] = o.when;
      if (chq) Object.assign(t, { chq: doc.no, chqD: doc.due });
      else {
        Object.assign(t, { payD: doc.d, payAcct: doc.acct });
        if (cs.length > 1) t.rid = pid; // 併付的計價單共用 rid
      }
    });
    return doc;
  }

  // --- 裕民｜測試案場甲｜給排水（保留款 10%、30 天票，三期）---
  claim("nmock01", { con: VC.water, work: "給排水配管", p: 1, d: "115/10/5", amt: 100000, rr: 0.1, term: 30, stage: 3, invNo: "TC30000001" });
  claim("nmock02", { con: VC.water, work: "給排水配管", p: 2, d: "115/11/5", amt: 150000, rr: 0.1, term: 30, stage: 3, invNo: "TC30000002" });
  claim("nmock03", { con: VC.water, work: "衛浴設備安裝", p: 3, d: "115/12/4", amt: 120000, rr: 0.1, term: 30, stage: 3 }); // 等開票、發票未到
  // --- 裕民｜測試案場甲｜鋼筋（訂金 20%，之後每期依比例扣回）---
  claim("nmock04", { con: VC.rebar, work: "鋼筋材料訂金", p: 1, d: "115/10/8", amt: 240000, kind: "dep", stage: 3, invNo: "TC30000003" });
  claim("nmock05", { con: VC.rebar, work: "鋼筋進場及綁紮", p: 2, d: "115/10/26", amt: 300000, term: 60, stage: 3, invNo: "TC30000004", invT: 252000, note: "發票總額 252,000，差額原因：預付款或訂金扣抵。" });
  claim("nmock06", { con: VC.rebar, work: "鋼筋進場及綁紮", p: 3, d: "115/12/8", amt: 200000, term: 60, stage: 2 }); // 待總經理核准，訂金是「預計扣回」
  // --- 裕民｜測試案場乙｜模板（預付款，之後出多少扣多少）---
  claim("nmock07", { con: VC.form, work: "模板工程預付款", p: 1, d: "115/10/15", amt: 100000, kind: "pre", stage: 3, invNo: "TC30000005" });
  claim("nmock08", { con: VC.form, work: "模板組立", p: 2, d: "115/11/12", amt: 60000, stage: 3 }); // 全額被預付款沖掉 → 零元沖抵
  claim("nmock09", { con: VC.form, work: "模板組立", p: 3, d: "115/12/3", amt: 80000, stage: 3 }); // 等匯款，預付款餘額扣到完
  // --- 裕民｜零星材料（無合約）：一張發票分攤兩個案場、併成一筆匯款 ---
  claim("nmock10", { co: "裕民", site: SITE_A, vendor: V6, work: "五金材料", p: 1, d: "115/11/16", amt: 20000, stage: 3, invNo: "TC30000006", invT: 31500, bid: "bmock01", bn: 2, note: `和${SITE_B} $10,500一起開票。` });
  claim("nmock11", { co: "裕民", site: SITE_B, vendor: V6, work: "五金材料", p: 1, d: "115/11/16", amt: 10000, stage: 3, invNo: "TC30000006", invT: 31500, bid: "bmock01", bn: 2, note: `和${SITE_A} $21,000一起開票。` });
  claim("nmock12", { co: "裕民", site: SITE_A, vendor: V6, work: "五金材料", p: 2, d: "115/12/10", amt: 8000, stage: 0 }); // 剛建檔
  // --- 裕民｜已付款後作廢、退款已收回 ---
  claim("nmock13", { co: "裕民", site: SITE_C, vendor: V6, work: "零星五金", p: 1, d: "115/10/23", amt: 5000, stage: 3 });
  // --- 裕民｜測試案場甲｜電氣（有品項明細、90 天票）---
  claim("nmock14", {
    con: VC.elec, work: "配電盤及線材", p: 1, d: "115/12/9", amt: 75000, term: 90, stage: 2,
    items: [
      { n: "配電盤", u: "組", p: 30000, q: 2 },
      { n: "線材", u: "式", p: 15000, q: 1 },
    ],
  });
  // --- 銘毅 ---
  claim("nmock15", { con: VC.conc, work: "混凝土澆置", p: 1, d: "115/10/20", amt: 80000, rr: 0.05, term: 30, stage: 3, invNo: "TC30000007" });
  claim("nmock16", { con: VC.conc, work: "混凝土澆置", p: 2, d: "115/11/20", amt: 120000, rr: 0.05, term: 30, stage: 1, invNo: "TC30000008" }); // 待會計助理確認
  claim("nmock17", { co: "銘毅", site: SITE_B, vendor: V6, work: "零星五金", p: 1, d: "115/12/1", amt: 12000, stage: 3, invNo: "TC30000009" }); // 等匯款
  // --- 陸毅 ---
  claim("nmock18", { con: VC.paint, work: "室內油漆", p: 1, d: "115/11/3", amt: 50000, noTax: true, stage: 3 }); // 免稅、無發票
  claim("nmock19", { con: VC.paint, work: "室內油漆", p: 2, d: "115/12/2", amt: 40000, noTax: true, ded: 2000, stage: 0, note: "扣款 2,000：現場清潔費（測試）。" });
  claim("nmock20", { con: VC.wood, work: "木作天花", p: 1, d: "115/10/28", amt: 90000, term: 30, stage: 3, invNo: "TC30000010" });
  claim("nmock21", { con: VC.wood, work: "木作天花", p: 2, d: "115/11/9", amt: 70000, term: 30, stage: 3, invNo: "TC30000011" });

  if (opts.defaultSite) {
    // 掛在 app.js 寫死的第一個案場底下，讓一打開（案場還沒切換）就有東西。廠商與金額一樣是假的。
    const SITE0 = String(opts.defaultSite);
    const V7 = "測試防水工程庚（假資料）";
    claim("nmock91", { co: "裕民", site: SITE0, vendor: V7, work: "屋頂防水（測試）", p: 1, d: "115/12/1", amt: 10000, stage: 2 });
    claim("nmock92", { co: "裕民", site: SITE0, vendor: V7, work: "屋頂防水（測試）", p: 2, d: "115/12/7", amt: 20000, stage: 1 });
    claim("nmock93", { co: "裕民", site: SITE0, vendor: V7, work: "屋頂防水（測試）", p: 3, d: "115/12/11", amt: 30000, stage: 0 });
  }

  // --- 付款（照發生的先後順序；預付款／訂金要先付，後面的期別才扣得到）---
  pay("pmock01", ["nmock01"], { kind: "chq", no: "TY0000001", due: "115/11/30", acct: ACC_YM, when: "115/10/9 15:05", cashD: "115/12/1" });
  pay("pmock02", ["nmock04"], { kind: "wire", d: "115/10/12", acct: ACC_YM, when: "115/10/12 15:10" });
  pay("pmock03", ["nmock07"], { kind: "wire", d: "115/10/20", acct: ACC_YM, when: "115/10/20 15:20" });
  pay("pmock04", ["nmock15"], { kind: "chq", no: "TM0000001", due: "115/11/30", acct: ACC_MY, when: "115/10/23 15:00", cashD: "115/12/1" });
  pay("pmock05", ["nmock13"], { kind: "wire", d: "115/10/28", acct: ACC_YM, when: "115/10/28 15:15" });
  pay("pmock06", ["nmock05"], { kind: "chq", no: "TY0000004", due: "115/12/31", acct: ACC_YM, when: "115/10/30 15:25" }); // 還沒兌現
  pay("pmock07", ["nmock20"], { kind: "chq", no: "TL0000001", due: "115/11/30", acct: ACC_LY, when: "115/10/30 15:40", cashD: "115/12/1" });
  pay("pmock08", ["nmock18"], { kind: "wire", d: "115/11/6", acct: ACC_LY, when: "115/11/6 15:05" });
  // 支票開錯 → 撤票 → 換票：舊票保留成「已撤銷」，新票記著它取代哪一張
  pay("pmock09", ["nmock02"], { kind: "chq", no: "TY0000002", due: "115/12/31", acct: ACC_YM, when: "115/11/9 15:00" });
  Object.assign(pays.get("pmock09"), { void: true, voidAt: "115/11/9 15:20", rev: true, revAt: "115/11/9 15:20", revWhy: "票面抬頭寫錯，重開一張（測試）" });
  Object.assign(claims.get("nmock02"), { pid: "", paid: null, chq: "", payD: "", payAcct: "", rid: "", st: 3 });
  pay("pmock10", ["nmock02"], { kind: "chq", no: "TY0000003", due: "115/12/31", acct: ACC_YM, when: "115/11/9 15:30", repl: "pmock09" });
  pay("pmock11", ["nmock21"], { kind: "chq", no: "TL0000002", due: "115/12/10", acct: ACC_LY, when: "115/11/12 15:10", cashD: "115/12/11" });
  pay("pmock12", ["nmock08"], { kind: "zero", when: "115/11/16 15:00" }); // 零元沖抵：沒有現金流出
  pay("pmock13", ["nmock10", "nmock11"], { kind: "wire", d: "115/11/20", acct: ACC_YM, when: "115/11/20 15:35" }); // 兩張併一筆匯款

  // 已付款的計價單作廢：付出去的錢留在匯款紀錄，另外登一筆「退款收回」（kind: adj）把差額沖平
  Object.assign(claims.get("nmock13"), { void: true, voidAt: "115/11/4 10:12", voidWhy: "重複請款，已請廠商退款（測試）", pWas: 1 });
  pays.set("jmock01", {
    kind: "adj", co: "裕民", pco: "裕民", cid: "nmock13", vendor: V6, site: SITE_C,
    amt: -claims.get("nmock13").paid, d: "115/11/6", acct: ACC_YM, note: "廠商退款入帳（測試）", at: "115/11/6 14:30",
  });
  // 手動新增的支票與匯款（公司營運費用，不經過計價單）
  pays.set("pmmock01", {
    kind: "chq", man: true, co: "裕民", pco: "裕民", acct: ACC_YM, vendor: "測試會計師事務所（假資料）", cat: "其他支出", item: "11 月記帳費（測試）",
    no: "TY0000090", due: "115/12/15", d: "115/11/25", face: 6000, alloc: [], at: "115/11/25 16:05", ts: tsOf("115/11/25 16:05"),
  });
  pays.set("pmmock02", {
    kind: "wire", man: true, co: "裕民", pco: "裕民", acct: ACC_YM, vendor: "測試保險公司（假資料）", cat: "保險費", item: "工地保險費（測試）",
    no: "", due: "", d: "115/11/18", face: 8400, alloc: [], at: "115/11/18 16:20", ts: tsOf("115/11/18 16:20"),
  });

  claims.forEach((c, id) => put("claims", id, c));
  pays.forEach((p, id) => put("pays", id, p));

  // ===== 匯入的舊計價單（claimbook）：文件 id k001、列 id k001-0…（同 app.js 的 importClaims）=====
  // 舊資料沒有獨立的付款紀錄：支票的兌現狀態另外存在 chqstat，匯款只有 payD。
  const bookRows = [
    { site: SITE_D, vendor: V1_OLD, co: "裕民", sub: "付款", work: "水電材料（舊案）", p: 1, d: "115/10/2", amt: 40000, rr: 0, term: 30, st: 4, invNo: "TI40000001", invD: "115/10/2", invT: 42000, chq: "TY0000050", chqD: "115/10/30", note: "", src: "匯入" },
    { site: SITE_D, vendor: V1_OLD, co: "裕民", sub: "付款", work: "水電材料（舊案）", p: 2, d: "115/11/20", amt: 30000, rr: 0, term: 30, st: 4, invNo: "TI40000002", invD: "115/11/20", invT: 31500, chq: "TY0000051", chqD: "115/12/20", note: "", src: "匯入" },
    { site: SITE_D, vendor: V4, co: "裕民", sub: "付款", work: "混凝土（舊案）", p: 1, d: "115/10/13", amt: 25000, rr: 0, term: 0, st: 4, invNo: "TI40000003", invD: "115/10/13", invT: 26250, chq: "", chqD: "", payD: "115/10/16", note: "", src: "匯入" },
    { site: SITE_D, vendor: V4, co: "裕民", sub: "付款", work: "混凝土（舊案）", p: 2, d: "115/12/4", amt: 18000, rr: 0, term: 0, st: 2, invNo: "", invD: "", invT: 18900, chq: "", chqD: "", note: "舊案尾款，等總經理核准（測試）", src: "匯入" },
  ];
  put("claimbook", "k001", { rows: bookRows.map((r, k) => ({ ...r, id: `k001-${k}` })) });
  // 舊支票的兌現標記：文件 id ＝ 公司代碼-年-月（到期日的月份），c ＝ { 票號: 實際兌現日 }
  put("chqstat", "YM-115-10", { c: { TY0000050: "115/11/2" } });

  // ===== 零用金與現金支出（exp）、轉帳傳票（settle）=====
  const exps = new Map();
  function exp(id, o) {
    const acc = ACCOUNTS.find((a) => a.n === o.payer);
    must(acc, `${id}：找不到付款人 ${o.payer}`);
    const inv = o.doc === "inv";
    const doc = {
      d: o.d, co: o.co, cat: o.cat, item: o.item, vendor: o.vendor || "", amt: o.amt, site: o.site || "",
      payer: acc.n, ptype: acc.t, doc: o.doc, invNo: inv ? o.invNo : "", tax: inv ? Math.round(o.amt / 21) : 0, invT: inv ? o.invT || o.amt : 0,
      st: 0, at: `${o.d} 17:${mm()}`, src: "新增",
    };
    // 公司帳戶或現金直接付的：存檔就算付款完成（sid 固定是 "direct"），並記下是哪間公司的帳戶
    if (!(acc.t === "信用卡" || acc.t === "代墊")) {
      doc.sid = "direct";
      doc.pco = acc.co || "";
    }
    if (o.ok) Object.assign(doc, { st: 1, okAt: o.ok, okNote: o.okNote || "" }); // 會計已確認
    if (o.voidAt) Object.assign(doc, { void: true, voidAt: o.voidAt });
    exps.set(id, doc);
  }
  const settles = new Map();
  /** 一般還款／繳卡費：金額＝所沖銷支出的合計，支出標上這張傳票的 id */
  function settle(id, o) {
    const amt = o.ids.reduce((t, x) => t + exps.get(x).amt, 0);
    const acc = ACCOUNTS.find((a) => a.n === o.from);
    settles.set(id, { d: o.d, to: o.to, tt: ACCOUNTS.find((a) => a.n === o.to).t, from: o.from, co: acc.co || "", amt, ids: o.ids, at: `${o.d} 16:${mm()}` });
    o.ids.forEach((x) => {
      must(exps.get(x).st === 1 && !exps.get(x).sid && exps.get(x).payer === o.to, `${id}：支出 ${x} 不能沖銷`);
      exps.get(x).sid = id;
    });
  }
  /** 撥款給員工（先給的零用金）：文件 id 是 a 開頭 */
  function advance(id, o) {
    const acc = ACCOUNTS.find((a) => a.n === o.from);
    const doc = { kind: "adv", d: o.d, to: o.to, tt: "代墊", from: acc.n, co: acc.co || "", amt: o.amt, ids: [], at: `${o.d} 16:${mm()}` };
    if (o.voidAt) Object.assign(doc, { void: true, voidAt: o.voidAt });
    settles.set(id, doc);
  }

  // 測試員工A 代墊 —— 10 月三筆，月底由公司帳戶還款
  exp("xmock01", { d: "115/10/6", co: "裕民", cat: "工程支出", item: "五金零件", vendor: "測試五金店（假資料）", amt: 1260, site: SITE_A, payer: EMP_A, doc: "inv", invNo: "TE10000001", ok: "115/10/7 09:20" });
  exp("xmock02", { d: "115/10/14", co: "裕民", cat: "燃料費", item: "加油", amt: 900, payer: EMP_A, doc: "rcp", ok: "115/10/15 09:25" });
  exp("xmock03", { d: "115/10/22", co: "裕民", cat: "伙食費", item: "", amt: 0, site: SITE_A, payer: EMP_A, doc: "rcp", ok: "115/10/23 09:30" }); // 金額等出勤人數算出來再填
  // 測試員工A —— 11 月先撥款 10,000，三筆支出用撥款沖抵
  exp("xmock04", { d: "115/11/5", co: "裕民", cat: "工程支出", item: "水泥砂漿", vendor: "測試建材行（假資料）", amt: 2100, site: SITE_B, payer: EMP_A, doc: "inv", invNo: "TE10000002", ok: "115/11/6 09:15" });
  exp("xmock05", { d: "115/11/12", co: "裕民", cat: "伙食費", item: "", amt: 0, site: SITE_A, payer: EMP_A, doc: "rcp", ok: "115/11/13 09:40" });
  exp("xmock06", { d: "115/11/18", co: "共同", cat: "交通費", item: "高鐵票", amt: 1490, payer: EMP_A, doc: "rcp", ok: "115/11/19 09:10" });
  // 測試員工A —— 12 月還沒沖銷；第二筆沒有單據又超過 500 元，會被標紅字、等會計填詢問結果
  exp("xmock07", { d: "115/12/3", co: "陸毅", cat: "工程支出", item: "油漆刷具", amt: 650, site: SITE_C, payer: EMP_A, doc: "rcp", ok: "115/12/4 09:35" });
  exp("xmock08", { d: "115/12/9", co: "裕民", cat: "交通費", item: "停車費", amt: 800, payer: EMP_A, doc: "none" });
  // 測試員工B —— 撥款 3,000 不夠沖 4,300：先沖抵 3,000、差額 1,300 由帳戶補付（兩張傳票一組）
  exp("xmock09", { d: "115/11/20", co: "裕民", cat: "工程支出", item: "矽利康與填縫劑", amt: 2500, site: SITE_B, payer: EMP_B, doc: "rcp", ok: "115/11/23 09:20" });
  exp("xmock10", { d: "115/11/25", co: "裕民", cat: "修繕費", item: "工具維修", amt: 1800, payer: EMP_B, doc: "rcp", ok: "115/11/26 09:45" });
  exp("xmock11", { d: "115/12/12", co: "裕民", cat: "伙食費", item: "便當 5 個", amt: 600, site: SITE_B, payer: EMP_B, doc: "rcp" }); // 週六，當天沒有出勤資料
  // 測試信用卡A —— 10 月兩筆已繳卡費；11 月一張發票分攤兩個案場；12 月一筆待確認
  exp("xmock12", { d: "115/10/9", co: "裕民", cat: "辦公用品", item: "影印紙", vendor: "測試文具店（假資料）", amt: 1050, payer: CARD, doc: "inv", invNo: "TE10000003", ok: "115/10/12 09:30" });
  exp("xmock13", { d: "115/10/21", co: "共同", cat: "交際費", item: "餐敘", amt: 3200, payer: CARD, doc: "rcp", ok: "115/10/22 09:50" });
  exp("xmock14", { d: "115/11/26", co: "裕民", cat: "辦公設備", item: "工務所印表機", vendor: "測試電腦行（假資料）", amt: 4200, site: SITE_A, payer: CARD, doc: "inv", invNo: "TE10000004", invT: 6300, ok: "115/11/27 09:15" });
  exp("xmock15", { d: "115/11/26", co: "裕民", cat: "辦公設備", item: "工務所印表機", vendor: "測試電腦行（假資料）", amt: 2100, site: SITE_B, payer: CARD, doc: "inv", invNo: "TE10000004", invT: 6300, ok: "115/11/27 09:16" });
  exp("xmock16", { d: "115/12/2", co: "銘毅", cat: "郵電費", item: "手機通訊費", vendor: "測試電信公司（假資料）", amt: 999, payer: CARD, doc: "inv", invNo: "TE10000005" });
  // 公司帳戶或現金直接付的（「現金支出」分頁）
  exp("xmock17", { d: "115/10/15", co: "裕民", cat: "保險費", item: "勞健保費（測試）", amt: 32000, payer: ACC_YM, doc: "rcp", ok: "115/10/16 09:20" });
  exp("xmock18", { d: "115/11/10", co: "裕民", cat: "水電費", item: "工務所電費", vendor: "測試電力公司（假資料）", amt: 4200, site: SITE_A, payer: ACC_YM, doc: "inv", invNo: "TE10000006", ok: "115/11/11 09:25" });
  exp("xmock19", { d: "115/11/16", co: "銘毅", cat: "租金支出", item: "倉庫租金（測試）", amt: 15000, payer: ACC_MY, doc: "rcp", ok: "115/11/17 09:30" });
  exp("xmock20", { d: "115/12/4", co: "共同", cat: "其他支出", item: "清潔用品", amt: 450, payer: "現金", doc: "rcp" });
  exp("xmock21", { d: "115/12/10", co: "裕民", cat: "應付稅金", item: "營業稅 9、10 月（測試）", amt: 21500, payer: ACC_YM, doc: "rcp", ok: "115/12/11 09:10" });
  exp("xmock22", { d: "115/12/8", co: "銘毅", cat: "手續費", item: "匯款手續費", amt: 30, payer: ACC_YM, doc: "none" }); // 裕民的帳戶付銘毅的支出 → 跨公司代付的警示
  exp("xmock23", { d: "115/11/3", co: "裕民", cat: "交通費", item: "計程車（登錯，已作廢）", amt: 350, payer: EMP_B, doc: "rcp", voidAt: "115/11/3 17:55" });

  // ===== 出勤工數（work）：文件 id ＝ 年-月；每列 { d 日期, w 姓名, s 案場簡稱, g 出工數, o 加班時數 } =====
  // 簡稱故意用月工作表的寫法（「甲案」「乙案」），靠 settings/sitealias 對回正式案場名稱。
  const ALIAS = { 甲案: SITE_A, 乙案: SITE_B, 丙案: SITE_C, [AR_D]: SITE_D };
  const OFFICE = [EMP_D];
  const workDocs = {};
  [
    [115, 10, 31],
    [115, 11, 30],
    [115, 12, 11], // 12 月只到 12/11（「今天」是 12/13）
  ].forEach(([y, m, last]) => {
    const rows = [];
    let n = 0;
    for (let day = 1; day <= last; day++) {
      const wd = weekday(y, m, day);
      if (wd === 0 || wd === 6) continue;
      n++;
      const d = `${y}/${m}/${day}`;
      const ot = () => (rnd() < 0.2 ? 2 : 0);
      rows.push({ d, w: EMP_A, s: "甲案", g: 1, o: ot() });
      rows.push({ d, w: EMP_B, s: n % 5 === 0 ? "甲案.乙案" : "甲案", g: 1, o: ot() }); // 每第 5 個工作天跑兩個案場
      rows.push({ d, w: EMP_C, s: n === 7 ? "倉庫" : n % 4 === 0 ? "丙案" : "乙案", g: n % 9 === 0 ? 0.5 : 1, o: ot() });
      rows.push({ d, w: EMP_D, s: "公司", g: 1, o: 0 });
    }
    workDocs[`${y}-${String(m).padStart(2, "0")}`] = {
      y, m, src: "月工作表（LINE 回報）", rate: { [EMP_A]: 2800, [EMP_B]: 2600, [EMP_C]: 2600, [EMP_D]: 1800 }, rows,
    };
  });
  Object.entries(workDocs).forEach(([id, doc]) => put("work", id, doc));
  /** 某天某案場的現場出工人數（同 app.js 的 buildHead／headAt；辦公室員工不算） */
  function headAt(d, site) {
    let t = 0;
    Object.values(workDocs).forEach((b) =>
      b.rows.forEach((r) => {
        if (r.d !== d || OFFICE.includes(r.w) || !num(r.g)) return;
        const ss = r.s.split(".");
        ss.forEach((x) => {
          if ((ALIAS[x] || x) === site) t += num(r.g) / ss.length;
        });
      }),
    );
    return t;
  }
  // 便當費照當天的出工人數算（每人 120 元，低於 app.js 的上限 130），這樣不會被標「與出工狀況有出入」
  ["xmock03", "xmock05"].forEach((id) => {
    const e = exps.get(id);
    const heads = Math.floor(headAt(e.d, e.site));
    must(heads >= 1, `${id}：${e.d} 在 ${e.site} 沒有出工紀錄，便當費對不到人數`);
    e.amt = heads * 120;
    e.item = `便當 ${heads} 個`;
  });

  settle("smock01", { d: "115/10/30", to: EMP_A, from: ACC_YM, ids: ["xmock01", "xmock02", "xmock03"] }); // 還款給員工
  settle("smock02", { d: "115/11/5", to: CARD, from: ACC_YM, ids: ["xmock12", "xmock13"] }); // 繳信用卡費
  advance("amock01", { d: "115/11/2", to: EMP_A, from: ACC_YM, amt: 10000 });
  advance("amock02", { d: "115/11/3", to: EMP_B, from: ACC_YM, amt: 3000 });
  advance("amock03", { d: "115/11/4", to: EMP_B, from: ACC_YM, amt: 2000, voidAt: "115/11/4 16:40" }); // 登錯、已作廢的撥款
  {
    // 用之前的撥款沖抵（不動現金）：kind apply，from 固定寫「撥款沖抵」
    const ids = ["xmock04", "xmock05", "xmock06"];
    const amt = ids.reduce((t, x) => t + exps.get(x).amt, 0);
    settles.set("smock03", { d: "115/11/30", to: EMP_A, tt: "代墊", from: "撥款沖抵", co: "", amt, ids, at: `115/11/30 16:${mm()}`, kind: "apply" });
    ids.forEach((x) => (exps.get(x).sid = "smock03"));
  }
  {
    // 撥款不夠：先沖抵 3,000、差額由帳戶補付。兩張傳票用 grp 綁在一起，各自帶著整組的預期組成 plan；支出標的是整組的 id。
    const ids = ["xmock09", "xmock10"];
    const sum = ids.reduce((t, x) => t + exps.get(x).amt, 0);
    const bal = settles.get("amock02").amt;
    const plan = [
      { id: "smock04", kind: "apply", amt: bal, from: "撥款沖抵", co: "" },
      { id: "smock05", kind: "", amt: sum - bal, from: ACC_YM, co: "裕民" },
    ];
    settles.set("smock04", { d: "115/11/27", to: EMP_B, tt: "代墊", from: "撥款沖抵", co: "", amt: bal, ids, at: "115/11/27 16:31", kind: "apply", grp: "smock04", plan });
    settles.set("smock05", { d: "115/11/27", to: EMP_B, tt: "代墊", from: ACC_YM, co: "裕民", amt: sum - bal, ids, at: "115/11/27 16:31", grp: "smock04", plan });
    ids.forEach((x) => (exps.get(x).sid = "smock04"));
  }
  exps.forEach((e, id) => put("exp", id, e));
  settles.forEach((s, id) => put("settle", id, s));

  // ===== 匯入的舊現金支出（expbook）：文件 id ＝ 年-月，rows[{ d 日期, c 科目, i 內容, a 金額 }] =====
  put("expbook", "115-09", {
    y: 115, m: 9,
    rows: [
      { d: "115/9/4", c: "水電費", i: "公司電費（舊資料）", a: 3200 },
      { d: "115/9/15", c: "薪資支出", i: "九月薪資（舊資料）", a: 180000 },
      { d: "115/9/21", c: "租金支出", i: "辦公室租金（舊資料）", a: 25000 },
      { d: "115/9/30", c: "手續費", i: "匯費（舊資料）", a: 60 },
    ],
  });
  put("expbook", "115-10", {
    y: 115, m: 10,
    rows: [
      { d: "115/10/5", c: "水電費", i: "公司電費（舊資料）", a: 3400 },
      { d: "115/10/15", c: "薪資支出", i: "十月薪資（舊資料）", a: 185000 },
      { d: "115/10/20", c: "租金支出", i: "辦公室租金（舊資料）", a: 25000 },
      { d: "115/10/27", c: "郵電費", i: "電話費（舊資料）", a: 1500 },
    ],
  });

  // ===== 其他收入（income）=====
  put("income", "imock01", { d: "115/10/21", item: "測試銀行利息（測試）", amt: 1200, acct: ACC_YM, at: "115/10/21 16:10" });
  put("income", "imock02", { d: "115/11/20", item: "廢料回收款（測試）", amt: 3000, acct: ACC_YM, at: "115/11/20 16:15" });
  put("income", "imock03", { d: "115/12/1", item: "保險退費（測試）", amt: 2000, acct: ACC_MY, at: "115/12/1 16:20" });

  // ===== 業主合約（contracts）、請款單（ar）、收款（rcpts）=====
  const CL_A = { name: "測試業主甲（假資料）", tax: "00000001", tel: "00-0000-1001", fax: "00-0000-1002", addr: "測試市測試區測試路 1 號" };
  const CL_B = { name: "測試業主乙（假資料）", tax: "00000002", tel: "00-0000-2001", fax: "", addr: "測試市測試區測試路 2 號" };
  const CL_C = { name: "測試業主丙（假資料）", tax: "", tel: "0900-000-003", fax: "", addr: "測試市測試區測試路 3 號" };
  // 合約價＝原合約 ct ＋ 追加減 chg；days＝請款後幾天內應收到（超過會跳紅色警示）
  put("contracts", "cnmock01", { site: SITE_A, cl: CL_A, ct: 5000000, days: 45, att: [], chg: [{ d: "115/11/2", amt: 300000, note: "第一次追加，B1 給水變更（測試）", at: "115/11/2 11:05" }], at: "115/10/1 10:00" });
  put("contracts", "cnmock02", { site: SITE_B, cl: CL_B, ct: 3000000, days: 15, att: [], chg: [{ d: "115/11/10", amt: -100000, note: "追減：取消雨遮（測試）", at: "115/11/10 11:20" }], at: "115/10/1 10:10" });
  put("contracts", "cnmock03", { site: AR_C, cl: CL_C, ct: 800000, days: 0, att: [], chg: [], at: "115/10/30 10:20" });

  /** 在系統裡開立的請款單；sub＝各項目合計，加稅的話 tax＝5% */
  function ar(id, o) {
    const sub = o.items.reduce((t, i) => t + Math.round(i.q * i.p), 0);
    const taxed = o.taxed !== false;
    const tax = taxed ? Math.round(sub * 0.05) : 0;
    const doc = {
      site: o.site, co: o.co, pno: o.pno, items: o.items, sub, tax, taxed, amt: sub + tax, d: o.d, invNo: o.invNo || "", note: o.note || "",
      ct: o.ct, cl: o.cl, stt: o.draft ? "draft" : "", ver: 1, at: `${o.d} 14:${mm()}`,
      rno: "", ramt: 0, bank: "", gotD: "", dueD: "", acct: "", src: "新增",
    };
    put("ar", id, Object.assign(doc, o.extra || {}));
    return doc;
  }
  const one = (n, p) => [{ n, u: "式", q: 1, p }];
  const ar1 = ar("armock01", { site: SITE_A, co: "裕民", pno: "1", d: "115/10/12", items: one("第一期工程款", 1000000), invNo: "TS20000001", note: "第一期：基礎工程完成（測試）", ct: 5000000, cl: CL_A });
  const ar2 = ar("armock02", { site: SITE_A, co: "裕民", pno: "2", d: "115/11/12", items: one("第二期工程款", 800000), invNo: "TS20000002", note: "第二期：一樓結構完成（測試）", ct: 5300000, cl: CL_A });
  ar("armock03", { site: SITE_A, co: "裕民", pno: "3", d: "115/12/10", items: one("第三期工程款", 500000), note: "草稿，金額待工務確認（測試）", ct: 5300000, cl: CL_A, draft: true });
  const ar4 = ar("armock04", { site: SITE_B, co: "銘毅", pno: "1", d: "115/10/20", items: one("第一期工程款", 600000), invNo: "TS20000003", ct: 3000000, cl: CL_B });
  ar("armock05", { site: SITE_B, co: "銘毅", pno: "2", d: "115/11/25", items: one("第二期工程款", 400000), note: "發票後補（測試）", ct: 2900000, cl: CL_B }); // 還沒收款，已超過 15 天期限
  const ar6 = ar("armock06", { site: AR_C, co: "陸毅", pno: "1", d: "115/11/3", items: one("室內裝修第一期", 200000), taxed: false, ct: 800000, cl: CL_C }); // 未稅承攬，不開發票
  const woodItems = (q) => [{ n: "木作工程", u: "坪", q, p: 5000 }];
  ar("armock07", {
    site: AR_C, co: "陸毅", pno: "2", d: "115/12/1", items: woodItems(20), invNo: "TS20000004", ct: 800000, cl: CL_C,
    // 修訂過一次：舊版本留在 vers（當時的快照）
    extra: {
      ver: 2,
      vers: [{ ver: 1, at: "115/12/3 11:20", why: "數量更正（測試）", snap: { items: woodItems(18), sub: 90000, tax: 4500, taxed: true, amt: 94500, d: "115/12/1", pno: "2", invNo: "TS20000004", note: "", cl: CL_C, co: "陸毅" } }],
    },
  });
  ar("armock08", { site: SITE_B, co: "銘毅", pno: "3", d: "115/12/2", items: one("追加工程款", 100000), ct: 2900000, cl: CL_B, extra: { void: true, voidWhy: "重複開立（測試）", voidAt: "115/12/2 15:40" } });

  // 收款：一筆＝一張支票或一筆匯款，alloc 記沖哪一張請款單各多少。匯款以 gotD 入帳，支票要有 cashD 才算入帳。
  put("rcpts", "rcmock01", { site: SITE_A, kind: "匯款", no: "", bank: "", gotD: "115/10/28", dueD: "", cashD: "", acct: ACC_YM, acctT: "銀行帳戶", amt: ar1.amt, alloc: [{ aid: "armock01", amt: ar1.amt }], at: "115/10/28 15:30" });
  put("rcpts", "rcmock02", { site: SITE_A, kind: "支票", no: "RT0000001", bank: "測試銀行", gotD: "115/11/20", dueD: "115/12/10", cashD: "115/12/11", acct: ACC_YM, acctT: "銀行帳戶", amt: 500000, alloc: [{ aid: "armock02", amt: 500000 }], at: "115/11/20 15:10" }); // 第二期只收到一部分
  put("rcpts", "rcmock03", { site: SITE_B, kind: "支票", no: "RT0000002", bank: "測試銀行", gotD: "115/11/5", dueD: "115/12/31", cashD: "", acct: ACC_MY, acctT: "銀行帳戶", amt: ar4.amt, alloc: [{ aid: "armock04", amt: ar4.amt }], at: "115/11/5 15:20" }); // 已收票、還沒兌現
  put("rcpts", "rcmock04", { site: AR_C, kind: "匯款", no: "", bank: "", gotD: "115/11/16", dueD: "", cashD: "", acct: ACC_BOSS, acctT: "個人帳戶", amt: ar6.amt + 20000, alloc: [{ aid: "armock06", amt: ar6.amt }], at: "115/11/16 15:45" }); // 多收 20,000 → 預收款；進個人帳戶
  put("rcpts", "rcmock05", { site: SITE_A, kind: "支票", no: "RT0000009", bank: "測試銀行", gotD: "115/11/19", dueD: "115/12/10", cashD: "", acct: ACC_YM, acctT: "銀行帳戶", amt: 500000, alloc: [{ aid: "armock02", amt: 500000 }], at: "115/11/19 15:05", void: true, voidAt: "115/11/20 15:00" }); // 票號登錯，已作廢
  must(ar2.amt > 500000, "armock02 要大於已收的 500,000 才會是「部分收款」");

  // 匯入的舊請款（arbook）：文件 id r001、列 id r001-0…。舊資料每筆請款只有一次收款，直接記在同一列：
  // rno 票號（匯款寫「匯款」）、ramt 金額、gotD 收票日、dueD 到期日、acct 入帳戶（舊表寫的是公司名）、cashD 人工補的兌現日。
  put("arbook", "r001", {
    rows: [
      { site: AR_D, d: "115/10/2", amt: 300000, ct: 900000, rno: "匯款", ramt: 300000, bank: "", gotD: "115/10/9", dueD: "", acct: "裕民" },
      { site: AR_D, d: "115/10/30", amt: 250000, ct: 900000, rno: "LT0000001", ramt: 250000, bank: "測試銀行", gotD: "115/11/6", dueD: "115/11/30", acct: "裕民", cashD: "115/12/1" },
      { site: AR_D, d: "115/11/27", amt: 200000, ct: 900000, rno: "LT0000002", ramt: 200000, bank: "測試銀行", gotD: "115/12/4", dueD: "115/12/31", acct: "裕民" }, // 支票待核對
      { site: AR_E, d: "115/10/16", amt: 150000, ct: 150000, rno: "", ramt: 0, bank: "", gotD: "", dueD: "", acct: "" }, // 還沒收款
    ].map((r, k) => ({ ...r, id: `r001-${k}`, src: "匯入" })),
  });

  // ===== 外帳發票簿（invbooks）：文件 id ＝ 公司代碼-年-期別的單數月；rows[{ n 號碼, v 開立公司, i 品名, s 銷售額, t 稅額, d, site, src, dir }] =====
  // 金額由計價單、支出、請款單算出來，所以「同一號碼兩邊金額不同」會是 0。故意留幾張沒登入，讓「待確認」清單有東西。
  const ADV = applyAdv([...claimList(), ...bookRows.map((r, k) => ({ ...r, id: `k001-${k}` }))]);
  const allClaims = [...claimList(), ...bookRows.map((r, k) => ({ ...r, id: `k001-${k}` }))];
  /** 一張進項發票在內帳的金額：各張計價單（應付 − 扣回）的合計，和發票總額取大的（同 app.js 的 innerInv） */
  function claimInv(no, src) {
    const cs = allClaims.filter((c) => !c.void && c.invNo === no);
    must(cs.length, `找不到發票 ${no} 的計價單`);
    const tot = cs.reduce((t, c) => t + (calc(c, ADV).pay - calc(c, ADV).dep), 0);
    const amt = Math.max(tot, ...cs.map((c) => num(c.invT)));
    const t = vat(amt);
    return { n: no, v: cs[0].vendor, i: [...new Set(cs.map((c) => c.work))].join("、"), s: amt - t, t, d: cs[0].invD || cs[0].d, site: [...new Set(cs.map((c) => c.site))].join("、"), src, dir: "in" };
  }
  function expInv(no) {
    const es = [...exps.values()].filter((e) => !e.void && e.invNo === no);
    must(es.length, `找不到發票 ${no} 的支出`);
    const amt = Math.max(es.reduce((t, e) => t + e.amt, 0), ...es.map((e) => e.invT));
    const t = vat(amt);
    return { n: no, v: es[0].vendor || es[0].item, i: [...new Set(es.map((e) => e.item))].join("、"), s: amt - t, t, d: es[0].d, site: [...new Set(es.map((e) => e.site).filter(Boolean))].join("、"), src: es[0].sid === "direct" ? "現金支出" : "零用金", dir: "in" };
  }
  const outInv = (a) => ({ n: a.invNo, v: a.site, i: "工程款", s: a.amt - vat(a.amt), t: vat(a.amt), d: a.d, site: a.site, src: "請款", dir: "out" });

  put("invbooks", "YM-115-09", {
    co: "裕民", y: 115, m: 9,
    rows: [
      claimInv("TI40000001", "匯入"),
      claimInv("TI40000003", "匯入"),
      claimInv("TC30000001", "計價單"),
      claimInv("TC30000003", "計價單"),
      claimInv("TC30000004", "計價單"),
      claimInv("TC30000005", "計價單"),
      expInv("TE10000001"),
      expInv("TE10000003"),
      outInv(ar1),
    ],
  });
  put("invbooks", "YM-115-11", {
    co: "裕民", y: 115, m: 11, carry: 5000, // 上期留抵稅額
    rows: [
      claimInv("TI40000002", "匯入"),
      // 發票簿有、計價單找不到的一張（稽核表示範用）
      { n: "TI40000009", v: "測試建材行（假資料）", i: "建材", s: 10000, t: 500, d: "115/11/9", site: "測試案場甲", src: "匯入", dir: "in" },
      claimInv("TC30000002", "計價單"),
      expInv("TE10000006"),
      { n: "TF50000001", v: "測試電信公司（假資料）", i: "電話費", s: 2000, t: 100, d: "115/11/16", site: "", src: "固定費用", dir: "in" },
      outInv(ar2),
    ],
  });
  put("invbooks", "MY-115-09", { co: "銘毅", y: 115, m: 9, rows: [claimInv("TC30000007", "計價單"), outInv(ar4)] });
  put("invbooks", "LY-115-09", { co: "陸毅", y: 115, m: 9, rows: [claimInv("TC30000010", "計價單")] });
  // 沒登入發票簿的（會出現在「待確認」）：TC30000006、TC30000008、TC30000009、TC30000011、TE10000002、TE10000004、TE10000005，銷項 TS20000004。

  // ===== 個案成本頁用的設定 =====
  put("settings", "sitealias", { map: ALIAS }); // 月工作表簡稱、請款案名 → 正式案場名稱
  put("settings", "staff", { office: OFFICE }); // 辦公室員工（不算案場工數）
  put("settings", "wage", { list: [{ from: "115/01", rate: 3000 }, { from: "115/11", rate: 3200 }] }); // 每工單價，依生效月份

  // ===== 主檔與編號 =====
  // 只給一部分編號，留幾個沒編的讓「依序給號」有事做；alias 是被併進來的其他寫法。
  put("settings", "vendors", {
    list: [
      { id: "V0001", name: V1, alias: [V1_OLD] },
      { id: "V0002", name: V2, alias: [] },
      { id: "V0003", name: V3, alias: [] },
    ],
    at: "115/12/1 10:30",
  });
  put("settings", "cases", {
    list: [
      { id: "115P001", name: SITE_A, alias: [] },
      { id: "115P002", name: SITE_B, alias: [] },
      { id: "115I001", name: SITE_C, alias: [AR_C] },
    ],
    at: "115/12/1 10:35",
  });

  // ===== 自我檢查：金額與連結要和 app.js 的算法對得起來 =====
  const finalAdv = applyAdv(claimList());
  claimList().forEach((c) => {
    must(pd(c.d), `計價單 ${c.id} 的日期不對`);
    if (c.vcid) must(Object.values(VC).some((v) => v.id === c.vcid), `計價單 ${c.id} 的合約 ${c.vcid} 不存在`);
    if (c.invNo) must(/^[A-Z]{2}\d{8}$/.test(c.invNo), `計價單 ${c.id} 的發票號碼格式不對`);
    if (c.st === 4) {
      const p = pays.get(c.pid);
      must(p && !p.void && p.alloc.some((a) => a.cid === c.id && a.amt === c.paid), `計價單 ${c.id} 的付款紀錄對不上`);
      const adj = [...pays.values()].filter((x) => x.kind === "adj" && x.cid === c.id).reduce((t, x) => t + x.amt, 0);
      // 付款當下寫死的金額，要等於現在重算的實付（作廢的算 0）扣掉已登錄的補退款，否則會跳「付款後重算差異」
      must((c.void ? 0 : calc(c, finalAdv).net) - c.paid - adj === 0, `計價單 ${c.id} 付款後重算有差異`);
    }
  });
  pays.forEach((p, id) => {
    if (p.void || p.kind === "adj") return;
    must(p.alloc.every((a) => claims.get(a.cid) && claims.get(a.cid).pid === id), `付款 ${id} 分攤到的計價單沒有標回來`);
    must(p.face === p.alloc.reduce((t, a) => t + a.amt, 0) || p.man, `付款 ${id} 的票面金額不等於分攤合計`);
  });
  exps.forEach((e, id) => {
    const owed = e.ptype === "信用卡" || e.ptype === "代墊";
    if (owed && e.sid) must([...settles].some(([sid, s]) => !s.void && (sid === e.sid || s.grp === e.sid)), `支出 ${id} 標記已沖銷，但找不到轉帳傳票`);
    must(e.amt > 0, `支出 ${id} 沒有金額`);
  });

  // 文件依路徑排序（IndexedDB 讀出來就是這個順序），再轉一次 JSON 確保只有純資料
  const sorted = {};
  Object.keys(out)
    .sort()
    .forEach((k) => {
      sorted[k] = out[k];
    });
  return JSON.parse(JSON.stringify(sorted));
}

// 直接執行時把 JSON 印到 stdout（被 import 時不印）
const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--default-site");
  const data = buildMockData({ defaultSite: at >= 0 ? args[at + 1] : undefined });
  process.stdout.write(JSON.stringify(data, null, args.includes("--pretty") ? 2 : undefined) + "\n");
}
