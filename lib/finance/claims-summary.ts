/**
 * 「付款給廠商」的合計:從財務系統的廠商請款(claims、claimbook)算出某幾個案場的數字。純函式、沒有 I/O。
 *
 * 算法照財務系統「請款輸入」那一頁最上面的五張數字卡,**一條一條照他的規則寫**(他的 app.js:
 * base / useAdv / applyAdv / calc 與 vClaims 的加總),所以案件頁跟財務系統兩邊的數字會一樣。
 * 他改算法時這裡要跟著改 — docs/FINANCE.md「案件頁的付款給廠商」節有寫要對哪幾段。
 *
 * 幾個他的規則(照抄,不是我們訂的):
 *   - 一條「請款線」＝公司＋案場＋廠商＋類別(有 lid 就用 lid)。期別、預付款與訂金的扣回都只在同一條線內算。
 *   - 預付款／訂金要「已付款」(st = 4)才進可扣餘額;後面的期別依期數順序扣回。
 *   - 已付款的期別只能扣在它付款之前就已經支付的預付款(比 paidTs)。
 *   - 退保留款(kind = ret)不是新的完成量:小計 0、保留款是負數。
 *   - 作廢的(void)不算。
 */

export type RawClaim = Record<string, unknown>;

/** 跟他的 num() 一樣:轉不成數字的一律當 0 */
function num(v: unknown): number {
  const n = Number(v as never);
  return Number.isFinite(n) ? n : 0;
}

const str = (v: unknown): string => (v == null ? "" : String(v));

/** 民國日期「115/10/3」→ 可以比大小的數字;看不懂的回 0(跟他的 pd() / dkey() 一樣) */
function dateKey(v: unknown): number {
  // 他讀進來時會先把日期欄整理過(只留空白前面那一段),這裡等同那一步
  const text = str(v).trim();
  return parseDate(text.split(" ")[0]) || parseDate(text);
}

function parseDate(text: string): number {
  const m = /^(\d{2,3})\/(\d{1,2})\/(\d{1,2})$/.exec(text.trim());
  if (!m) return 0;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > new Date(y + 1911, mo, 0).getDate()) return 0;
  return y * 10000 + mo * 100 + d;
}

const isPaid = (c: RawClaim): boolean => num(c.st) === 4;
const isAdvance = (c: RawClaim): boolean => c.kind === "pre" || c.kind === "dep";
const lineKey = (c: RawClaim): string =>
  str(c.lid) || [c.co, c.site, c.vendor, c.sub].map((x) => String(x)).join("|");

type Base = { sub: number; ret: number; tax: number; pay: number };

/** 一張計價單自己的數字:小計、保留款、稅、應付(還沒扣預付款) */
function base(c: RawClaim): Base {
  if (c.kind === "ret") {
    const a = num(c.amt);
    const tax = c.tax != null ? num(c.tax) : Math.round(a * 0.05);
    return { sub: 0, ret: -a, tax, pay: a + tax };
  }
  const sub = num(c.amt);
  const ret = Math.round(sub * num(c.rr));
  const tax = c.tax != null ? num(c.tax) : Math.round((sub - ret) * 0.05);
  return { sub, ret, tax, pay: sub - ret + tax };
}

type Advance = { kind: unknown; rem: number; sub: number; ct: number; ts: number };
type Line = { pre: number; dep: number; depTot: number; ratio: number; advs: Advance[] };

/** 每一張計價單扣回了多少預付款(pre)與訂金(dep) — 他的 applyAdv() */
function advanceUse(live: RawClaim[]): Map<RawClaim, { pre: number; dep: number }> {
  const used = new Map<RawClaim, { pre: number; dep: number }>();
  const lines = new Map<string, Line>();
  // 同一條線之內的先後看期數,期數相同才看日期(他的 pOrder);排序是穩定的,其餘照讀進來的順序
  const ordered = [...live].sort(
    (a, b) => num(a.p) - num(b.p) || dateKey(a.d) - dateKey(b.d),
  );
  for (const c of ordered) {
    const key = lineKey(c);
    let L = lines.get(key);
    if (!L) {
      L = { pre: 0, dep: 0, depTot: 0, ratio: 0, advs: [] };
      lines.set(key, L);
    }
    const k = base(c);
    let u = { pre: 0, dep: 0 };
    if (c.kind === "ret") {
      // 退保留款不扣預付款
    } else if (c.kind) {
      // 預付款／訂金:付了才進可扣餘額
      if (isPaid(c)) {
        L.advs.push({ kind: c.kind, rem: k.pay, sub: k.sub, ct: num(c.ct), ts: num(c.paidTs) });
        if (c.kind === "pre") L.pre += k.pay;
        else {
          L.dep += k.pay;
          L.depTot += k.sub;
          if (num(c.ct) > 0) L.ratio = Math.min(1, L.depTot / num(c.ct));
        }
      }
    } else {
      const paidAt = isPaid(c) ? num(c.paidTs) : 0;
      const usable = L.advs.filter((a) => !paidAt || !a.ts || a.ts <= paidAt);
      const pre = usable.filter((a) => a.kind === "pre");
      const dep = usable.filter((a) => a.kind === "dep");
      const depSub = dep.reduce((t, a) => t + a.sub, 0);
      const ct = dep.reduce((m, a) => Math.max(m, a.ct), 0);
      const havePre = pre.reduce((t, a) => t + a.rem, 0);
      const haveDep = dep.reduce((t, a) => t + a.rem, 0);
      const ratio = ct ? Math.min(1, depSub / ct) : 0;
      // 他的 useAdv():預付款能扣多少扣多少;訂金照比例扣,最後一期扣完
      const usePre = Math.min(k.pay, havePre);
      const want = c.last ? haveDep : Math.round(k.pay * ratio);
      u = { pre: usePre, dep: Math.max(0, Math.min(want, haveDep, k.pay - usePre)) };
      let p = u.pre;
      for (const a of pre) {
        const t = Math.min(a.rem, p);
        a.rem -= t;
        p -= t;
      }
      let q = u.dep;
      for (const a of dep) {
        const t = Math.min(a.rem, q);
        a.rem -= t;
        q -= t;
      }
      L.pre -= u.pre;
      L.dep -= u.dep;
    }
    used.set(c, u);
  }
  return used;
}

export type VendorPaymentRow = {
  vendor: string;
  /** 這家廠商在這個案場有幾張計價單(不含作廢) */
  count: number;
  /** 計價(工程款成本,含稅) */
  cost: number;
  /** 實付(現金):應付扣掉預付款扣回與扣款 — 含還沒付的(他的畫面上的「累計實付」) */
  net: number;
  /** 已經付出去的 = net − unpaid */
  paid: number;
  /** 還沒付的張數與金額 */
  wait: number;
  unpaid: number;
  /** 保留款還扣在我們這邊的 */
  retention: number;
};

export type ClaimsSummary = {
  /** 幾張計價單(不含作廢) */
  count: number;
  /** 累計計價(工程款成本,含稅) */
  cost: number;
  /** 累計實付(現金) — 他的算法包含還沒付的,所以另外列 paid 與 unpaid */
  net: number;
  /** 已經付出去的 = net − unpaid(案件頁顯示這個,比較不會誤會) */
  paid: number;
  /** 簽核中或待付款:幾張、共多少 */
  wait: number;
  unpaid: number;
  /** 保留款待退;retentionRequested = 其中已申請退還、還沒付的 */
  retention: number;
  retentionRequested: number;
  /** 預付款／訂金:已支付、確認扣回、預計扣回、申請中還沒付 */
  advancePaid: number;
  advanceUsed: number;
  advancePlanned: number;
  advanceRequested: number;
  /** 預付款／訂金未扣回 = 已支付 − 確認扣回 − 預計扣回 */
  advanceOpen: number;
  /** 每家廠商一列,計價多的排前面 */
  vendors: VendorPaymentRow[];
};

/**
 * 某幾個案場名稱的合計。allClaims 要給**全部**的計價單(不只這個案場的)—
 * 請款線是用 lid 認的,同一條線的預付款要看得到才扣得對。
 */
export function summarizeClaims(allClaims: RawClaim[], siteNames: Iterable<string>): ClaimsSummary {
  const want = new Set([...siteNames].map((s) => s.trim()).filter(Boolean));
  const live = allClaims.filter((c) => !c.void);
  const used = advanceUse(live);

  const out: ClaimsSummary = {
    count: 0, cost: 0, net: 0, paid: 0, wait: 0, unpaid: 0, retention: 0, retentionRequested: 0,
    advancePaid: 0, advanceUsed: 0, advancePlanned: 0, advanceRequested: 0, advanceOpen: 0,
    vendors: [],
  };
  const byVendor = new Map<string, VendorPaymentRow>();

  for (const c of live) {
    const site = str(c.site).trim();
    if (!want.has(site)) continue;
    const k = base(c);
    const u = used.get(c) ?? { pre: 0, dep: 0 };
    const back = u.pre + u.dep;
    const net = k.pay - back - num(c.ded);
    const cost = isAdvance(c) ? 0 : k.pay - num(c.ded);
    const paid = isPaid(c);

    out.count += 1;
    out.net += net;
    out.cost += cost;
    if (c.kind === "ret" && !paid) out.retentionRequested -= k.ret;
    else out.retention += k.ret;
    if (!paid) {
      out.wait += 1;
      out.unpaid += net;
      out.advancePlanned += back;
    }
    if (isAdvance(c)) {
      if (paid) out.advancePaid += k.pay;
      else out.advanceRequested += k.pay;
    }
    out.advanceUsed += back;

    const name = str(c.vendor).trim() || "（沒填廠商）";
    let row = byVendor.get(name);
    if (!row) {
      row = { vendor: name, count: 0, cost: 0, net: 0, paid: 0, wait: 0, unpaid: 0, retention: 0 };
      byVendor.set(name, row);
    }
    row.count += 1;
    row.cost += cost;
    row.net += net;
    row.retention += k.ret;
    if (!paid) {
      row.wait += 1;
      row.unpaid += net;
    }
  }

  // 他的畫面上「確認扣回」= 全部扣回 − 預計扣回
  out.advanceUsed -= out.advancePlanned;
  out.advanceOpen = out.advancePaid - out.advanceUsed - out.advancePlanned;
  out.paid = out.net - out.unpaid;
  for (const row of byVendor.values()) row.paid = row.net - row.unpaid;
  out.vendors = [...byVendor.values()].sort(
    (a, b) => b.cost - a.cost || b.net - a.net || a.vendor.localeCompare(b.vendor, "zh-Hant"),
  );
  return out;
}

/**
 * 財務資料裡有、但對不到任何案件的案場名稱(不含作廢的計價單)。
 *
 * 他的資料只記案場名稱、沒有案件 id,所以案件跟財務只能用**一模一樣的名稱**對。
 * 不做「名稱很像就算」:這是錢的合計,對錯案件比空白糟。對不到的列出來給人看,由人去把名稱改成一樣。
 */
export function unlinkedClaimSites(allClaims: RawClaim[], caseNames: Iterable<string>): string[] {
  const known = new Set([...caseNames].map((s) => s.trim()));
  const out = new Set<string>();
  for (const c of allClaims) {
    if (c.void) continue;
    const site = str(c.site).trim();
    if (site && !known.has(site)) out.add(site);
  }
  return [...out].sort((a, b) => a.localeCompare(b, "zh-Hant"));
}

type DocRow = { collection: string; doc_id: string; data: unknown };

/**
 * 資料庫的幾列 → 他的程式看到的那一串計價單:先是 claims(一份文件一張,照 id 排),
 * 再來是匯入的 claimbook(一份文件裡 rows 好幾張)。順序跟轉接層給他的一樣(期數與日期都相同時,先後看這個)。
 */
export function claimsFromDocs(rows: DocRow[]): RawClaim[] {
  const byId = (a: DocRow, b: DocRow) => (a.doc_id < b.doc_id ? -1 : a.doc_id > b.doc_id ? 1 : 0);
  const isObj = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  const out: RawClaim[] = [];
  for (const r of rows.filter((x) => x.collection === "claims").sort(byId)) {
    if (isObj(r.data)) out.push({ id: r.doc_id, ...r.data });
  }
  for (const r of rows.filter((x) => x.collection === "claimbook").sort(byId)) {
    const list = isObj(r.data) ? r.data.rows : null;
    if (Array.isArray(list)) for (const row of list) if (isObj(row)) out.push({ ...row });
  }
  return out;
}
