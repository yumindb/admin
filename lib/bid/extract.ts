/**
 * 投標估價系統:正本 → 查詢用資料庫的「拆表」。純函式,不讀寫資料庫、不 import 任何東西
 * (scripts/ 用 node 直接跑得動,測試也只要餵 JSON)。
 *
 * 正本是 Phil 的程式存的原始 JSON(bid_raw);這裡把它轉成 migration-2.52 的查詢表的列,
 * 再由 bid_replace_case() / bid_replace_prices() 整批換掉。**Phil 的資料結構改了,只改這個檔和它的測試**,
 * 改好之後全部重拆一次就對了(正本不受影響)。
 *
 * 他的資料長什麼樣子:交接包 00_交接說明.md 第 7 節。這裡只讀、不改他的物件。
 *
 * 金額不重算(見 migration-2.52 檔頭):成本 = 材料＋工資;報價、議價單價取他「已送出的版本」快照。
 */

/* ------------------------------------------------------------------ */
/* 他的資料(只列這裡用得到的欄位;其他欄位照樣留在正本裡)              */
/* ------------------------------------------------------------------ */

type Num = number | null | undefined;

export type RawLine = {
  idx?: number;
  h?: number; // 0 項目 / 1 標題 / 2 小計 / 3 彙總
  lv?: number;
  sh?: number;
  row?: number;
  k?: string;
  kRaw?: string;
  sec?: string;
  name?: string;
  unit?: string;
  qty?: Num;
  note?: string;
  origPrice?: Num;
  fx?: unknown;
  pkg?: string | null;
  kind?: string | null;
  mc?: string | null;
  mk?: Num;
  mat?: Num;
  labor?: Num;
  qp?: Num;
  np?: Num;
  recheck?: string | null;
  sheetHead?: boolean;
  src?: { t?: string; v?: string; [k: string]: unknown } | null;
};

export type RawVendor = {
  id?: string;
  name?: string;
  date?: string;
  file?: string;
  prices?: Record<string, Num>;
};

export type RawPackage = {
  id?: string;
  name?: string;
  mk?: Num;
  vendors?: RawVendor[];
  chosen?: string | null;
};

export type RawVersion = {
  label?: string;
  kind?: string; // 報價 / 議價
  at?: string;
  total?: Num;
  snap?: { idx?: number; sh?: number; row?: number; k?: string; name?: string; price?: Num }[];
};

export type RawDoc = {
  kind?: string;
  name?: string;
  size?: Num;
  blobId?: string;
  /** 裕民版:圖說、規範存在案件資料夾時,相對於案件資料夾的路徑 */
  path?: string;
};

export type RawCase = {
  id?: string;
  name?: string;
  owner?: string;
  company?: string;
  due?: string;
  status?: string;
  created?: string;
  locked?: boolean;
  caseNo?: string;
  file?: { name?: string; blobId?: string; sheets?: { sn?: string; on?: boolean }[] } | null;
  lines?: RawLine[];
  docs?: RawDoc[];
  pkgs?: RawPackage[];
  vers?: RawVersion[];
  nego?: { disc?: Num } | null;
  contract?: Record<string, unknown> | null;
};

export type RawPriceItem = {
  id?: string;
  cat?: string;
  item?: string;
  brand?: string;
  spec?: string;
  unit?: string;
  list?: Num;
  vl?: Record<string, Num>;
  grp?: string;
  how?: string;
  note?: string;
};

export type RawPriceGroup = {
  brand?: string;
  item?: string;
  d?: Num;
  t?: string;
  v?: Record<string, { d?: Num; t?: string }>;
};

export type RawPriceTable = { items?: RawPriceItem[]; groups?: Record<string, RawPriceGroup> };

/* ------------------------------------------------------------------ */
/* 輸出:migration-2.52 的欄位                                          */
/* ------------------------------------------------------------------ */

export type BidCaseRow = {
  name: string | null;
  owner_name: string | null;
  company: string | null;
  due: string | null;
  status: string | null;
  locked: boolean;
  case_no: string | null;
  case_type: string | null;
  created_text: string | null;
  boq_file_name: string | null;
  sheet_count: number;
  item_count: number;
  costed_count: number;
  package_count: number;
  quote_label: string | null;
  quote_at: string | null;
  quote_total: number | null;
  nego_label: string | null;
  nego_at: string | null;
  nego_total: number | null;
  nego_disc: number | null;
  contract_no: string | null;
  contract_date: string | null;
  contract_amount_ex: number | null;
  contract_amount_in: number | null;
  duration_days: number | null;
  prepay_pct: number | null;
  progress_pct: number | null;
  retention_pct: number | null;
  warranty_months: number | null;
  diff_reason: string | null;
  diff_by: string | null;
  contract_file_name: string | null;
};

export type BidLineRow = {
  bid_id: string;
  idx: number;
  sheet: string | null;
  src_row: number | null;
  level: number;
  depth: number | null;
  item_no: string | null;
  section: string | null;
  name: string | null;
  unit: string | null;
  qty: number | null;
  note: string | null;
  orig_price: number | null;
  formula: string | null;
  package_id: string | null;
  kind: string | null;
  markup_class: string | null;
  markup_pct: number | null;
  material_price: number | null;
  labor_price: number | null;
  cost_price: number | null;
  price_source: string | null;
  source_vendor: string | null;
  source_detail: Record<string, unknown> | null;
  manual_quote: number | null;
  quote_price: number | null;
  nego_price: number | null;
  recheck: string | null;
};

export type BidPackageRow = {
  bid_id: string;
  package_id: string;
  name: string | null;
  markup_pct: number | null;
  chosen_vendor: string | null;
  item_count: number;
};

export type BidVendorQuoteRow = {
  bid_id: string;
  quote_id: string;
  package_id: string | null;
  vendor: string | null;
  quote_date: string | null;
  file_name: string | null;
  item_count: number;
  total: number | null;
  chosen: boolean;
};

export type BidVendorPriceRow = { bid_id: string; quote_id: string; line_idx: number; price: number | null };

export type BidFileRow = {
  kind: string;
  file_name: string;
  size_bytes: number | null;
  location: "cloud" | "nas";
  blob_id: string | null;
  nas_path: string | null;
};

export type BidCaseExtract = {
  case: BidCaseRow;
  lines: BidLineRow[];
  packages: BidPackageRow[];
  quotes: BidVendorQuoteRow[];
  prices: BidVendorPriceRow[];
  files: BidFileRow[];
};

export type PriceGroupRow = {
  group_code: string;
  brand: string | null;
  item: string | null;
  discount: number | null;
  effective: string | null;
  vendors: Record<string, { d: number | null; t: string }>;
};

export type PriceNet = { v: string; list: number; disc: number; net: number; date: string };

export type PriceItemRow = {
  item_id: string;
  category: string | null;
  item: string | null;
  brand: string | null;
  spec: string | null;
  unit: string | null;
  list_price: number | null;
  vendor_list: Record<string, number>;
  group_code: string | null;
  nets: PriceNet[];
  pricing_method: string | null;
  note: string | null;
};

export type PriceTableExtract = { groups: PriceGroupRow[]; items: PriceItemRow[] };

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

/** 數字或 null。他的合約欄位是輸入框的字串(「1,234,000」也要讀得懂) */
export function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.replace(/[,，\s]/g, "");
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function str(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

/** 跟他的程式一樣:四捨五入到小數兩位 */
function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** 某一種版本(報價 / 議價)最後送出的那一個 */
function lastVersion(vers: RawVersion[] | undefined, kind: string): RawVersion | null {
  const list = (vers ?? []).filter((v) => v && v.kind === kind);
  return list.length ? list[list.length - 1] : null;
}

/**
 * 版本快照的單價對回現在的標單列。用(工作表、原列、品名)對,不用 idx:
 * 標單重新上傳時他會重排 idx,但舊版本的快照不會跟著改。對不到的就沒有(不猜)。
 */
function snapPrices(v: RawVersion | null): Map<string, number | null> {
  const m = new Map<string, number | null>();
  for (const s of v?.snap ?? []) m.set(`${s.sh ?? 0}|${s.row ?? ""}|${s.name ?? ""}`, num(s.price));
  return m;
}

function lineKey(l: RawLine): string {
  return `${l.sh ?? 0}|${l.row ?? ""}|${l.name ?? ""}`;
}

/* ------------------------------------------------------------------ */
/* 一個投標案                                                          */
/* ------------------------------------------------------------------ */

export function extractBidCase(bidId: string, c: RawCase): BidCaseExtract {
  const sheets = c.file?.sheets ?? [];
  const lines = c.lines ?? [];
  const k = (c.contract ?? {}) as Record<string, unknown>;

  const quoteV = lastVersion(c.vers, "報價");
  const negoV = lastVersion(c.vers, "議價");
  const quoteMap = snapPrices(quoteV);
  const negoMap = snapPrices(negoV);

  const lineRows: BidLineRow[] = lines.map((l, i) => {
    const level = l.h === 1 || l.h === 2 || l.h === 3 ? l.h : 0;
    const isItem = level === 0;
    const mat = num(l.mat);
    const labor = num(l.labor);
    const src = l.src && typeof l.src === "object" ? l.src : null;
    const key = lineKey(l);
    return {
      bid_id: bidId,
      idx: typeof l.idx === "number" ? l.idx : i,
      sheet: str(sheets[l.sh ?? 0]?.sn),
      src_row: typeof l.row === "number" ? l.row : null,
      level,
      depth: typeof l.lv === "number" ? l.lv : null,
      item_no: str(l.kRaw ?? l.k),
      section: str(l.sec),
      name: str(l.name),
      unit: isItem ? str(l.unit) : null,
      qty: isItem ? num(l.qty) : null,
      note: str(l.note),
      orig_price: num(l.origPrice),
      formula: l.fx == null ? null : typeof l.fx === "string" ? l.fx : JSON.stringify(l.fx),
      package_id: isItem ? str(l.pkg) : null,
      kind: str(l.kind),
      markup_class: str(l.mc),
      markup_pct: num(l.mk),
      material_price: mat,
      labor_price: labor,
      cost_price: mat == null && labor == null ? null : r2((mat ?? 0) + (labor ?? 0)),
      price_source: str(src?.t),
      source_vendor: str(src?.v),
      source_detail: src ? { ...src } : null,
      manual_quote: num(l.qp),
      quote_price: isItem ? (quoteMap.get(key) ?? null) : null,
      nego_price: isItem ? (negoMap.get(key) ?? null) : null,
      recheck: str(l.recheck),
    };
  });

  const items = lines.filter((l) => !l.h);
  const qtyByIdx = new Map<number, number>();
  lines.forEach((l, i) => {
    if (!l.h) qtyByIdx.set(typeof l.idx === "number" ? l.idx : i, num(l.qty) ?? 0);
  });

  const packages: BidPackageRow[] = [];
  const quotes: BidVendorQuoteRow[] = [];
  const prices: BidVendorPriceRow[] = [];
  for (const p of c.pkgs ?? []) {
    const pid = str(p.id);
    if (!pid) continue;
    packages.push({
      bid_id: bidId,
      package_id: pid,
      name: str(p.name),
      markup_pct: num(p.mk),
      chosen_vendor: str(p.chosen),
      item_count: items.filter((l) => l.pkg === pid).length,
    });
    for (const v of p.vendors ?? []) {
      const qid = str(v.id);
      if (!qid) continue;
      let total = 0;
      let count = 0;
      for (const [idxText, raw] of Object.entries(v.prices ?? {})) {
        const idx = Number(idxText);
        if (!Number.isInteger(idx)) continue;
        const price = num(raw);
        prices.push({ bid_id: bidId, quote_id: qid, line_idx: idx, price });
        if (price != null) {
          count += 1;
          total += Math.round(price * (qtyByIdx.get(idx) ?? 0));
        }
      }
      quotes.push({
        bid_id: bidId,
        quote_id: qid,
        package_id: pid,
        vendor: str(v.name),
        quote_date: str(v.date),
        file_name: str(v.file),
        item_count: count,
        total: count ? total : null,
        chosen: p.chosen === qid,
      });
    }
  }

  const files: BidFileRow[] = [];
  if (c.file?.name) {
    files.push({
      kind: "標單",
      file_name: c.file.name,
      size_bytes: null,
      location: "cloud",
      blob_id: str(c.file.blobId),
      nas_path: null,
    });
  }
  for (const d of c.docs ?? []) {
    if (!d?.name) continue;
    const onNas = !d.blobId && !!d.path;
    files.push({
      kind: str(d.kind) ?? "其他",
      file_name: d.name,
      size_bytes: num(d.size),
      location: onNas ? "nas" : "cloud",
      blob_id: onNas ? null : str(d.blobId),
      nas_path: onNas ? str(d.path) : null,
    });
  }
  if (k.blobId && k.fileName) {
    files.push({
      kind: "合約",
      file_name: String(k.fileName),
      size_bytes: null,
      location: "cloud",
      blob_id: str(k.blobId),
      nas_path: null,
    });
  }

  const caseRow: BidCaseRow = {
    name: str(c.name),
    owner_name: str(c.owner),
    company: str(c.company),
    due: str(c.due),
    status: str(c.status),
    locked: c.locked === true,
    case_no: str(c.caseNo),
    case_type: str(k.caseType),
    created_text: str(c.created),
    boq_file_name: str(c.file?.name),
    sheet_count: sheets.filter((s) => s?.on !== false).length,
    item_count: items.length,
    costed_count: items.filter((l) => num(l.mat) != null || num(l.labor) != null).length,
    package_count: packages.length,
    quote_label: str(quoteV?.label),
    quote_at: str(quoteV?.at),
    quote_total: num(quoteV?.total),
    nego_label: str(negoV?.label),
    nego_at: str(negoV?.at),
    nego_total: num(negoV?.total),
    nego_disc: num(c.nego?.disc),
    contract_no: str(k.no),
    contract_date: str(k.date),
    contract_amount_ex: num(k.amtEx),
    contract_amount_in: num(k.amtIn),
    duration_days: num(k.days),
    prepay_pct: num(k.pre),
    progress_pct: num(k.prog),
    retention_pct: num(k.ret),
    warranty_months: num(k.warr),
    diff_reason: str(k.dfReason),
    diff_by: str(k.dfBy),
    contract_file_name: str(k.fileName),
  };

  return { case: caseRow, lines: lineRows, packages, quotes, prices, files };
}

/* ------------------------------------------------------------------ */
/* 材料價格表                                                          */
/* ------------------------------------------------------------------ */

/**
 * 各經銷商的實售價 = 該經銷商的牌價(沒有就用總牌價)× 該經銷商在這個折數群組的折數。
 * 跟他的 vendorNets() 同一個算法;他另外有一個「預設」價(總折數 × 某一家的牌價),這裡用總牌價代替。
 */
export function priceNets(it: RawPriceItem, g: RawPriceGroup | undefined): PriceNet[] {
  const out: PriceNet[] = [];
  const names = new Set<string>([...Object.keys(g?.v ?? {}), ...Object.keys(it.vl ?? {})]);
  for (const v of names) {
    const gv = g?.v?.[v];
    const disc = num(gv?.d);
    const list = num(it.vl?.[v]) ?? num(it.list);
    if (disc != null && list != null) {
      out.push({ v, list, disc, net: r2(list * disc), date: gv?.t ? String(gv.t) : "" });
    }
  }
  const d = num(g?.d);
  const list = num(it.list);
  if (d != null && list != null) {
    out.push({ v: "預設", list, disc: d, net: r2(list * d), date: g?.t ? String(g.t) : "" });
  }
  return out;
}

export function extractPriceTable(p: RawPriceTable | null | undefined): PriceTableExtract {
  const groups: PriceGroupRow[] = [];
  for (const [code, g] of Object.entries(p?.groups ?? {})) {
    const vendors: PriceGroupRow["vendors"] = {};
    for (const [v, x] of Object.entries(g?.v ?? {})) vendors[v] = { d: num(x?.d), t: x?.t ? String(x.t) : "" };
    groups.push({
      group_code: code,
      brand: str(g?.brand),
      item: str(g?.item),
      discount: num(g?.d),
      effective: str(g?.t),
      vendors,
    });
  }

  const seen = new Set<string>();
  const items: PriceItemRow[] = [];
  (p?.items ?? []).forEach((it, i) => {
    let id = str(it.id) ?? String(i + 1);
    // 價格表的編號重複時(原檔手打的),後面那筆加上列號,不要讓整批寫入失敗
    if (seen.has(id)) id = `${id}#${i + 1}`;
    seen.add(id);
    const vendorList: Record<string, number> = {};
    for (const [v, x] of Object.entries(it.vl ?? {})) {
      const n = num(x);
      if (n != null) vendorList[v] = n;
    }
    items.push({
      item_id: id,
      category: str(it.cat),
      item: str(it.item),
      brand: str(it.brand),
      spec: str(it.spec),
      unit: str(it.unit),
      list_price: num(it.list),
      vendor_list: vendorList,
      group_code: str(it.grp),
      nets: priceNets(it, it.grp ? p?.groups?.[it.grp] : undefined),
      pricing_method: str(it.how),
      note: str(it.note),
    });
  });
  return { groups, items };
}

/* ------------------------------------------------------------------ */
/* 存檔時要不要馬上拆                                                  */
/* ------------------------------------------------------------------ */

/**
 * 「重要的變動」:狀態、案號、定案、名稱、送出新版本、議價、合約、詢價包或廠商報價的數量、標單換了。
 * 拿新拆出來的投標案那一列跟查詢庫裡現在那一列比(不用再讀一次好幾 MB 的正本)。
 * 有重要變動就馬上換掉查詢庫;平常改單價就等節流(最多一分鐘一次)或下次有人查詢時再拆。
 */
export function caseSummaryKey(row: Partial<BidCaseRow> | null | undefined): string {
  if (!row) return "";
  const n = (v: unknown) => (v == null ? null : Number(v));
  return JSON.stringify([
    row.status ?? null,
    row.case_no ?? null,
    row.locked === true,
    row.name ?? null,
    row.owner_name ?? null,
    row.due ?? null,
    row.quote_label ?? null,
    row.nego_label ?? null,
    n(row.nego_disc),
    row.contract_no ?? null,
    n(row.contract_amount_ex),
    n(row.contract_amount_in),
    row.contract_file_name ?? null,
    row.boq_file_name ?? null,
    n(row.item_count),
    n(row.package_count),
  ]);
}

/** 查詢庫裡那一列要拿哪些欄位來比(給 select 用) */
export const CASE_SUMMARY_COLUMNS =
  "status, case_no, locked, name, owner_name, due, quote_label, nego_label, nego_disc, contract_no, contract_amount_ex, contract_amount_in, contract_file_name, boq_file_name, item_count, package_count";
