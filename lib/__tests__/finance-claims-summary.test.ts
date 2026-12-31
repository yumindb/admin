import { describe, expect, it } from "vitest";
import {
  claimsFromDocs,
  summarizeClaims,
  unlinkedClaimSites,
  type RawClaim,
} from "@/lib/finance/claims-summary";

/**
 * 案件頁「付款給廠商」的合計。算法是照財務系統「請款輸入」頁最上面那五張數字卡抄的,
 * 這裡的期待值都是照他的規則手算的(廠商、案場都是假名)。
 */

const SITE = "測試一號新建工程";
const OTHER = "測試二號整修";

/** 一張一般的計價單:未稅 amt、保留款比例 rr、稅 5% */
const claim = (over: RawClaim): RawClaim => ({
  co: "裕民", site: SITE, vendor: "測試水電行", sub: "水電", lid: "L1",
  p: 1, d: "115/10/5", amt: 100000, rr: 0, ded: 0, st: 4, ...over,
});

describe("一張計價單自己的數字", () => {
  it("沒有保留款:應付 = 未稅 + 5% 稅", () => {
    const s = summarizeClaims([claim({ id: "a" })], [SITE]);
    expect(s).toMatchObject({ count: 1, cost: 105000, net: 105000, wait: 0, unpaid: 0, retention: 0 });
  });

  it("有保留款:稅用扣掉保留款後的金額算,保留款記在待退", () => {
    const s = summarizeClaims([claim({ id: "a", rr: 0.1 })], [SITE]);
    // 小計 100000、保留 10000、稅 4500、應付 94500
    expect(s).toMatchObject({ cost: 94500, net: 94500, retention: 10000 });
  });

  it("稅有自己填的就用填的;扣款從成本與實付都扣掉", () => {
    const s = summarizeClaims([claim({ id: "a", tax: 0, ded: 2000 })], [SITE]);
    expect(s).toMatchObject({ cost: 98000, net: 98000 });
  });

  it("還沒付款的算在「簽核中或待付款」", () => {
    const s = summarizeClaims([claim({ id: "a", st: 2 }), claim({ id: "b", p: 2, st: 4 })], [SITE]);
    expect(s).toMatchObject({ count: 2, wait: 1, unpaid: 105000, net: 210000, paid: 105000 });
  });

  it("作廢的不算", () => {
    const s = summarizeClaims([claim({ id: "a", void: true }), claim({ id: "b" })], [SITE]);
    expect(s.count).toBe(1);
  });
});

describe("退保留款", () => {
  it("已付的退保留款:待退減少,不是新的成本以外的完成量", () => {
    const s = summarizeClaims(
      [claim({ id: "a", rr: 0.1 }), claim({ id: "r", p: 2, kind: "ret", amt: 10000 })],
      [SITE],
    );
    // 退 10000 + 稅 500 = 10500 付出去;保留款 10000 − 10000 = 0
    expect(s).toMatchObject({ retention: 0, retentionRequested: 0, net: 94500 + 10500, cost: 94500 + 10500 });
  });

  it("申請了還沒付:待退不變,另外記「已申請退還」", () => {
    const s = summarizeClaims(
      [claim({ id: "a", rr: 0.1 }), claim({ id: "r", p: 2, kind: "ret", amt: 10000, st: 1 })],
      [SITE],
    );
    expect(s).toMatchObject({ retention: 10000, retentionRequested: 10000, wait: 1, unpaid: 10500 });
  });
});

describe("預付款的扣回", () => {
  const prepay = (over: RawClaim = {}) =>
    claim({ id: "pre", p: 0, kind: "pre", amt: 30000, tax: 0, paidTs: 100, ...over });

  it("預付款付了才扣;扣在後面的期別,成本不重複算", () => {
    const s = summarizeClaims([prepay(), claim({ id: "a", p: 1, st: 2 })], [SITE]);
    // 預付 30000(不算成本);第一期應付 105000、扣回 30000 → 還要付 75000
    expect(s).toMatchObject({
      cost: 105000, net: 30000 + 75000, unpaid: 75000,
      advancePaid: 30000, advanceUsed: 0, advancePlanned: 30000, advanceOpen: 0,
    });
  });

  it("預付款還在申請中:不能扣,後面的期別照全額", () => {
    const s = summarizeClaims([prepay({ st: 1 }), claim({ id: "a", p: 1, st: 2 })], [SITE]);
    expect(s).toMatchObject({ advancePaid: 0, advanceRequested: 30000, advancePlanned: 0, unpaid: 30000 + 105000 });
  });

  it("已付款的期別只能扣在它付款之前就付出去的預付款", () => {
    const s = summarizeClaims(
      [prepay({ paidTs: 500 }), claim({ id: "a", p: 1, st: 4, paidTs: 200 }), claim({ id: "b", p: 2, st: 2 })],
      [SITE],
    );
    // 第一期付款(200)比預付款(500)早 → 不扣;第二期還沒付 → 預計扣 30000
    expect(s).toMatchObject({ advanceUsed: 0, advancePlanned: 30000, unpaid: 75000, net: 30000 + 105000 + 75000 });
  });

  it("已付款的期別扣掉的算「確認扣回」", () => {
    const s = summarizeClaims([prepay(), claim({ id: "a", p: 1, st: 4, paidTs: 300 })], [SITE]);
    expect(s).toMatchObject({ advanceUsed: 30000, advancePlanned: 0, advanceOpen: 0, net: 105000 });
  });

  it("別條請款線(別家廠商)的預付款不會拿來扣", () => {
    const s = summarizeClaims(
      [prepay(), claim({ id: "x", lid: "L2", vendor: "測試木作行", sub: "木作", st: 2 })],
      [SITE],
    );
    expect(s).toMatchObject({ advancePlanned: 0, advanceOpen: 30000, unpaid: 105000 });
  });
});

describe("訂金照比例扣回", () => {
  it("訂金占合約的比例 = 每一期扣的比例;最後一期扣完", () => {
    const deposit = claim({ id: "dep", p: 0, kind: "dep", amt: 20000, tax: 0, ct: 200000, paidTs: 100 });
    const first = claim({ id: "a", p: 1, amt: 100000, tax: 0, st: 4, paidTs: 200 });
    const last = claim({ id: "b", p: 2, amt: 100000, tax: 0, st: 2, last: true });
    const s = summarizeClaims([deposit, first, last], [SITE]);
    // 比例 20000/200000 = 10%:第一期扣 10000;最後一期把剩下的 10000 扣完
    expect(s).toMatchObject({
      advancePaid: 20000, advanceUsed: 10000, advancePlanned: 10000, advanceOpen: 0,
      net: 20000 + 90000 + 90000, unpaid: 90000,
    });
  });
});

describe("只算這個案件的", () => {
  const all = [
    claim({ id: "a" }),
    claim({ id: "b", site: OTHER, lid: "L9" }),
    claim({ id: "c", site: "測試一號(舊名)", lid: "L8", vendor: "測試木作行" }),
  ];

  it("別的案場不算進來;名稱要一模一樣(前後空白不算差異)", () => {
    expect(summarizeClaims(all, [SITE]).count).toBe(1);
    expect(summarizeClaims(all, [` ${SITE} `]).count).toBe(1);
    expect(summarizeClaims(all, ["測試一號"]).count).toBe(0);
    expect(summarizeClaims(all, [])).toMatchObject({ count: 0, vendors: [] });
  });

  it("對不到任何案件的案場名稱列得出來(作廢的不算)", () => {
    const more = [...all, claim({ id: "v", site: "只有作廢的案場", void: true })];
    expect(unlinkedClaimSites(more, [SITE, OTHER])).toEqual(["測試一號(舊名)"]);
    expect(unlinkedClaimSites(more, [])).toHaveLength(3);
  });

  it("每家廠商一列,計價多的排前面", () => {
    const s = summarizeClaims(
      [
        claim({ id: "a", amt: 50000 }),
        claim({ id: "b", p: 2, amt: 20000, st: 1 }),
        claim({ id: "c", lid: "L2", vendor: "測試木作行", sub: "木作", amt: 200000, rr: 0.05 }),
      ],
      [SITE],
    );
    expect(s.vendors.map((v) => v.vendor)).toEqual(["測試木作行", "測試水電行"]);
    expect(s.vendors[1]).toMatchObject({ count: 2, cost: 73500, wait: 1, unpaid: 21000, paid: 52500 });
    expect(s.vendors[0]).toMatchObject({ retention: 10000 });
  });
});

describe("資料庫的列 → 計價單", () => {
  it("claims 一份一張(id 用文件 id);claimbook 一份裡好幾張;別的集合不看", () => {
    const list = claimsFromDocs([
      { collection: "claimbook", doc_id: "bk1", data: { rows: [{ id: "r1", site: OTHER }, { id: "r2", site: OTHER }] } },
      { collection: "claims", doc_id: "c2", data: { site: SITE } },
      { collection: "claims", doc_id: "c1", data: { site: SITE } },
      { collection: "pays", doc_id: "p1", data: { amt: 1 } },
      { collection: "claims", doc_id: "bad", data: null },
      { collection: "claimbook", doc_id: "bk0", data: { rows: "不是陣列" } },
    ]);
    expect(list.map((c) => c.id)).toEqual(["c1", "c2", "r1", "r2"]);
  });
});
