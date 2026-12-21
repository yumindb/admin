import { describe, expect, it } from "vitest";
import { caseSummaryKey, extractBidCase, extractPriceTable, num, type RawCase } from "../bid/extract";

/** 假的投標案(結構照交接包 00_交接說明.md 第 7 節;名稱與金額都是編的) */
function sampleCase(): RawCase {
  return {
    id: "BID-11512-001",
    name: "測試倉庫新建工程",
    owner: "測試業主",
    company: "裕民工務",
    due: "115.12.30",
    status: "已得標",
    created: "115.12.01 09:00",
    locked: true,
    caseNo: "115G099",
    file: { name: "標單.xlsx", blobId: "babc123xyz", sheets: [{ sn: "詳細表", on: true }, { sn: "備註", on: false }] },
    lines: [
      { idx: 0, h: 1, lv: 1, sh: 0, row: 3, k: "一", kRaw: "一", name: "電氣工程", sec: "電氣工程" },
      { idx: 1, h: 0, sh: 0, row: 4, k: "1", name: "PVC 管 22mm", unit: "M", qty: 100, sec: "電氣工程",
        pkg: "p1", mat: 10.5, labor: 20, src: { t: "quote", v: "甲廠" } },
      { idx: 2, h: 0, sh: 0, row: 5, k: "2", name: "配電盤", unit: "面", qty: 2, sec: "電氣工程",
        mat: 15000, labor: null, src: { t: "price", v: "乙商" }, qp: 30000, recheck: "數量改了" },
      { idx: 3, h: 0, sh: 0, row: 6, k: "3", name: "雜項", unit: "式", qty: 1, sec: "電氣工程" },
      { idx: 4, h: 2, sh: 0, row: 7, name: "小計" },
    ],
    docs: [
      { kind: "圖說", name: "E-01.pdf", size: 1024, path: "01_業主資料/圖說/E-01.pdf" },
      { kind: "規範", name: "舊的.pdf", size: 2048, blobId: "bold0001" },
    ],
    pkgs: [
      {
        id: "p1", name: "管材", mk: 12, chosen: "v2",
        vendors: [
          { id: "v1", name: "甲廠", date: "115.12.05", file: "甲.xlsx", prices: { "1": 11, "2": null } },
          { id: "v2", name: "丙廠", date: "115.12.06", prices: { "1": 10.5 } },
        ],
      },
    ],
    vers: [
      { label: "報價 v1", kind: "報價", at: "115.12.10", total: 100000,
        snap: [{ idx: 1, sh: 0, row: 4, name: "PVC 管 22mm", price: 40 }, { idx: 2, sh: 0, row: 5, name: "配電盤", price: 33000 }] },
      { label: "報價 v2", kind: "報價", at: "115.12.11", total: 95000,
        snap: [{ idx: 1, sh: 0, row: 4, name: "PVC 管 22mm", price: 38 }, { idx: 2, sh: 0, row: 5, name: "配電盤", price: 31000 }] },
      { label: "議價 v1", kind: "議價", at: "115.12.20", total: 90000,
        snap: [{ idx: 99, sh: 0, row: 4, name: "PVC 管 22mm", price: 36 }] },
    ],
    nego: { disc: 0.95 },
    contract: { no: "C-001", date: "115.12.25", amtEx: "1,234,000", amtIn: 1295700, days: "120", caseType: "G",
                blobId: "bcontract1", fileName: "合約.pdf", dfReason: "", dfBy: "" },
  };
}

describe("extractBidCase", () => {
  const r = extractBidCase("BID-11512-001", sampleCase());

  it("投標案一列:基本資料、統計、最後的報價與議價、合約", () => {
    expect(r.case).toMatchObject({
      name: "測試倉庫新建工程",
      status: "已得標",
      locked: true,
      case_no: "115G099",
      case_type: "G",
      boq_file_name: "標單.xlsx",
      sheet_count: 1,
      item_count: 3,
      costed_count: 2,
      package_count: 1,
      quote_label: "報價 v2",
      quote_total: 95000,
      nego_label: "議價 v1",
      nego_total: 90000,
      nego_disc: 0.95,
      contract_no: "C-001",
      contract_amount_ex: 1234000,
      contract_amount_in: 1295700,
      duration_days: 120,
      diff_reason: null,
    });
  });

  it("標單項目:層級、成本 = 材料＋工資、報價取最後一版快照(用工作表＋原列＋品名對)", () => {
    expect(r.lines).toHaveLength(5);
    const [title, pipe, panel, misc, subtotal] = r.lines;
    expect(title).toMatchObject({ level: 1, depth: 1, item_no: "一", unit: null, qty: null, quote_price: null });
    expect(pipe).toMatchObject({
      level: 0, sheet: "詳細表", src_row: 4, qty: 100, package_id: "p1",
      material_price: 10.5, labor_price: 20, cost_price: 30.5,
      price_source: "quote", source_vendor: "甲廠", quote_price: 38, nego_price: 36,
    });
    expect(panel).toMatchObject({ cost_price: 15000, manual_quote: 30000, quote_price: 31000, nego_price: null, recheck: "數量改了" });
    expect(misc).toMatchObject({ cost_price: null, price_source: null, quote_price: null });
    expect(subtotal).toMatchObject({ level: 2, name: "小計" });
  });

  it("詢價包與廠商報價:報價合計 = 單價 × 標單數量,選定的廠商有標記", () => {
    expect(r.packages).toEqual([
      { bid_id: "BID-11512-001", package_id: "p1", name: "管材", markup_pct: 12, chosen_vendor: "v2", item_count: 1 },
    ]);
    expect(r.quotes.map((q) => [q.quote_id, q.vendor, q.item_count, q.total, q.chosen])).toEqual([
      ["v1", "甲廠", 1, 1100, false],
      ["v2", "丙廠", 1, 1050, true],
    ]);
    expect(r.prices).toContainEqual({ bid_id: "BID-11512-001", quote_id: "v1", line_idx: 2, price: null });
    expect(r.prices).toHaveLength(3);
  });

  it("檔案清單:標單與合約在雲端,圖說在案件資料夾(NAS)只記路徑", () => {
    expect(r.files).toEqual([
      { kind: "標單", file_name: "標單.xlsx", size_bytes: null, location: "cloud", blob_id: "babc123xyz", nas_path: null },
      { kind: "圖說", file_name: "E-01.pdf", size_bytes: 1024, location: "nas", blob_id: null, nas_path: "01_業主資料/圖說/E-01.pdf" },
      { kind: "規範", file_name: "舊的.pdf", size_bytes: 2048, location: "cloud", blob_id: "bold0001", nas_path: null },
      { kind: "合約", file_name: "合約.pdf", size_bytes: null, location: "cloud", blob_id: "bcontract1", nas_path: null },
    ]);
  });

  it("剛建立、什麼都沒有的投標案也拆得出來", () => {
    const empty = extractBidCase("BID-11512-002", { id: "BID-11512-002", name: "新案", status: "投標中", file: null });
    expect(empty.case).toMatchObject({ name: "新案", item_count: 0, sheet_count: 0, quote_total: null, locked: false });
    expect(empty.lines).toEqual([]);
    expect(empty.files).toEqual([]);
  });

  it("不改他的物件", () => {
    const c = sampleCase();
    const before = JSON.stringify(c);
    extractBidCase("x", c);
    expect(JSON.stringify(c)).toBe(before);
  });
});

describe("extractPriceTable", () => {
  it("實售價 = 經銷商牌價(沒有就用總牌價)× 經銷商折數;重複編號不讓整批失敗", () => {
    const r = extractPriceTable({
      groups: {
        G1: { brand: "某牌", item: "電線", d: 0.5, t: "115.12", v: { 甲商: { d: 0.45, t: "115.11" }, 乙商: { d: 0.48 } } },
      },
      items: [
        { id: "A1", cat: "電線", item: "絞線", brand: "某牌", spec: "2.0mm", unit: "M", list: 100, vl: { 乙商: 110 }, grp: "G1" },
        { id: "A1", item: "重複的", list: 50 },
        { item: "沒編號", list: null },
      ],
    });
    expect(r.groups).toEqual([
      { group_code: "G1", brand: "某牌", item: "電線", discount: 0.5, effective: "115.12",
        vendors: { 甲商: { d: 0.45, t: "115.11" }, 乙商: { d: 0.48, t: "" } } },
    ]);
    expect(r.items.map((i) => i.item_id)).toEqual(["A1", "A1#2", "3"]);
    expect(r.items[0].nets).toEqual([
      { v: "甲商", list: 100, disc: 0.45, net: 45, date: "115.11" },
      { v: "乙商", list: 110, disc: 0.48, net: 52.8, date: "" },
      { v: "預設", list: 100, disc: 0.5, net: 50, date: "115.12" },
    ]);
    expect(r.items[1].nets).toEqual([]);
  });

  it("還沒讀過價格表", () => {
    expect(extractPriceTable(null)).toEqual({ groups: [], items: [] });
  });
});

describe("caseSummaryKey", () => {
  const key = (c: RawCase) => caseSummaryKey(extractBidCase("x", c).case);
  it("改單價不算重要變動;狀態、定案、送出新版本、新增詢價包算", () => {
    const a = sampleCase();
    const b = sampleCase();
    b.lines![1].mat = 99;
    expect(key(b)).toBe(key(a));
    for (const change of [
      (c: RawCase) => { c.status = "未得標"; },
      (c: RawCase) => { c.locked = false; },
      (c: RawCase) => { c.vers!.push({ kind: "報價", label: "報價 v3" }); },
      (c: RawCase) => { c.pkgs!.push({ id: "p2", name: "燈具" }); },
    ]) {
      const x = sampleCase();
      change(x);
      expect(key(x)).not.toBe(key(a));
    }
  });
  it("資料庫讀回來的數字是字串也一樣", () => {
    const row = extractBidCase("x", sampleCase()).case;
    expect(caseSummaryKey({ ...row, contract_amount_ex: "1234000" as unknown as number })).toBe(caseSummaryKey(row));
    expect(caseSummaryKey(null)).toBe("");
  });
});

describe("num", () => {
  it("讀得懂輸入框裡的數字", () => {
    expect([num("1,234"), num(" 12.5 "), num(""), num("abc"), num(Infinity), num(null), num(3)]).toEqual([
      1234, 12.5, null, null, null, null, 3,
    ]);
  });
});
