import { describe, expect, it } from "vitest";
import {
  ACCOUNTS_PATH,
  STAFF_PATH,
  WORK_SOURCE,
  applySiteCases,
  applySiteData,
  hasSiteListLines,
  linkAccounts,
  linkStaff,
  linkWork,
  linkedDoc,
  linkedKindOf,
  rocDate,
  unlinkAccounts,
  unlinkStaff,
  unlinkedDoc,
  workDocId,
  type LinkRow,
  type SiteData,
} from "@/lib/finance/site-link";

/** 全部是假名 */
const SITE: SiteData = {
  employees: [
    { name: "測試阿明", active: true, office: false },
    { name: "測試小華", active: true, office: true },
    { name: "測試老陳", active: false, office: false },
    { name: "測試阿珍", active: false, office: true },
  ],
  attendance: [
    { date: "2026-10-01", name: "測試阿明", days: 1, otHours: 2, sites: ["甲案新建工程"] },
    { date: "2026-10-01", name: "測試小華", days: 1, otHours: 0, sites: [] },
    { date: "2026-10-02", name: "測試阿明", days: 0.5, otHours: 0, sites: ["甲案新建工程", "乙案、丙棟整修"] },
    { date: "2026-10-02", name: "測試老陳", days: 0, otHours: 0, sites: [] },
    { date: "2026-12-03", name: "測試阿明", days: 0, otHours: 1.5, sites: ["倉庫"] },
  ],
};
const NONE: SiteData = { employees: [], attendance: [] };

describe("哪些文件會併站內資料", () => {
  it("帳戶、員工類型、月工作表;其他不動", () => {
    expect(linkedKindOf("settings/accounts")).toBe("accounts");
    expect(linkedKindOf("settings/staff")).toBe("staff");
    expect(linkedKindOf("work/115-10")).toBe("work");
    expect(linkedKindOf("work/abc")).toBeNull();
    expect(linkedKindOf("settings/wage")).toBeNull();
    expect(linkedKindOf("claims/c1")).toBeNull();
  });

  it("日期換算跟他匯入 Excel 的寫法一樣", () => {
    expect(workDocId("2026-10-03")).toBe("115-10");
    expect(workDocId("2027-01-31")).toBe("116-01");
    expect(rocDate("2026-10-03")).toBe("115/10/3");
    expect(rocDate("2026-12-21")).toBe("115/12/21");
  });
});

describe("員工 → 代墊名單", () => {
  const stored = {
    list: [
      { n: "測試銀行帳戶", t: "銀行帳戶", co: "裕民" },
      { n: "測試公司卡", t: "信用卡", co: "" },
      { n: "測試外人", t: "代墊", co: "" },
    ],
  };

  it("在職的員工接在後面,離職的不加;財務自己加的照舊", () => {
    const list = linkAccounts(stored, SITE)!.list as { n: string; t: string }[];
    expect(list.slice(0, 3).map((a) => a.n)).toEqual(["測試銀行帳戶", "測試公司卡", "測試外人"]);
    expect(list.slice(3).map((a) => a.n).sort()).toEqual(["測試小華", "測試阿明"].sort());
    expect(list.filter((a) => a.t === "代墊")).toHaveLength(3);
    expect(list.some((a) => a.n === "測試老陳")).toBe(false);
  });

  it("資料庫裡還沒有這份文件也生得出來;沒有員工就不生", () => {
    expect((linkAccounts(null, SITE)!.list as unknown[]).length).toBe(2);
    expect(linkAccounts(null, NONE)).toBeNull();
    expect(linkAccounts(stored, NONE)).toBe(stored);
  });

  it("已經有同名的帳戶就不重複加", () => {
    const own = { list: [{ n: "測試阿明", t: "代墊", co: "裕民" }] };
    const list = linkAccounts(own, SITE)!.list as { n: string; co: string }[];
    expect(list.filter((a) => a.n === "測試阿明")).toEqual([{ n: "測試阿明", t: "代墊", co: "裕民" }]);
  });

  it("存檔時把名冊帶進來的拿掉;讀回來又跟畫面上一樣", () => {
    const shown = linkAccounts(stored, SITE)!;
    const saved = unlinkAccounts(shown, SITE);
    expect(saved).toEqual(stored);
    expect(linkAccounts(saved, SITE)).toEqual(shown);
  });

  it("同名但不是代墊、或有填公司的,是財務自己的,不拿掉", () => {
    const data = { list: [{ n: "測試阿明", t: "信用卡", co: "" }, { n: "測試小華", t: "代墊", co: "裕民" }] };
    expect(unlinkAccounts(data, SITE)).toEqual(data);
  });

  it("使用者在畫面上新增一個帳戶:只有新的那個被存進去", () => {
    const shown = linkAccounts(stored, SITE)!;
    const edited = { list: [...(shown.list as unknown[]), { n: "測試新卡", t: "信用卡", co: "" }] };
    const saved = unlinkAccounts(edited, SITE).list as { n: string }[];
    expect(saved.map((a) => a.n)).toEqual(["測試銀行帳戶", "測試公司卡", "測試外人", "測試新卡"]);
  });
});

describe("職務 → 辦公室員工", () => {
  it("名冊上的人照名冊(含離職的),不在名冊上的名字照他存的", () => {
    const stored = { office: ["舊表上的人", "測試阿明"] };
    expect(linkStaff(stored, SITE)!.office).toEqual(["舊表上的人", "測試小華", "測試阿珍"]);
  });

  it("存檔時只留不在名冊上的名字", () => {
    const shown = linkStaff({ office: ["舊表上的人"] }, SITE)!;
    expect(unlinkStaff(shown, SITE)).toEqual({ office: ["舊表上的人"] });
    // 在畫面上把名冊上的人勾成辦公室:存不進去,下次還是照名冊
    expect(unlinkStaff({ office: ["舊表上的人", "測試阿明"] }, SITE)).toEqual({ office: ["舊表上的人"] });
  });

  it("沒有名冊就完全不動", () => {
    const stored = { office: ["舊表上的人"] };
    expect(linkStaff(stored, NONE)).toBe(stored);
    expect(linkStaff(null, NONE)).toBeNull();
  });
});

describe("出勤登記 → 月工作表", () => {
  it("有案場、有出工或加班的才算一筆;多個案場用 . 接,名稱裡的分隔符號換成空白", () => {
    const doc = linkWork("115-10", null, SITE)!;
    expect(doc.y).toBe(115);
    expect(doc.m).toBe(10);
    expect(doc.src).toBe(WORK_SOURCE);
    expect(doc.rate).toEqual({});
    expect(doc.rows).toEqual([
      { d: "115/10/1", w: "測試阿明", s: "甲案新建工程", g: 1, o: 2 },
      { d: "115/10/2", w: "測試阿明", s: "甲案新建工程.乙案 丙棟整修", g: 0.5, o: 0 },
    ]);
  });

  it("只有加班沒有出工也算", () => {
    expect(linkWork("115-12", null, SITE)!.rows).toEqual([{ d: "115/12/3", w: "測試阿明", s: "倉庫", g: 0, o: 1.5 }]);
  });

  it("點過名的日子用出勤登記的,沒點過的日子留著匯入的;同一天不會算兩次", () => {
    const stored = {
      y: 115,
      m: 10,
      src: "月工作表（LINE 回報）",
      rate: { 舊表上的人: 2500 },
      rows: [
        { d: "115/10/1", w: "阿明", s: "甲案", g: 1, o: 0 },
        { d: "115/10/02", w: "阿明", s: "甲案", g: 1, o: 0 },
        { d: "115/10/3", w: "阿明", s: "甲案", g: 1, o: 0 },
        { d: "115/10/20", w: "舊表上的人", s: "乙案", g: 1, o: 3 },
      ],
    };
    const doc = linkWork("115-10", stored, SITE)!;
    const rows = doc.rows as { d: string; w: string }[];
    expect(rows.map((r) => `${r.d} ${r.w}`)).toEqual([
      "115/10/3 阿明",
      "115/10/20 舊表上的人",
      "115/10/1 測試阿明",
      "115/10/2 測試阿明",
    ]);
    expect(doc.src).toBe(`${WORK_SOURCE}＋月工作表（LINE 回報）`);
    expect(doc.rate).toEqual({ 舊表上的人: 2500 });
  });

  it("那個月沒有點名:匯入的原樣;兩邊都沒有就沒有這份文件", () => {
    const stored = { y: 115, m: 11, rows: [{ d: "115/11/3", w: "阿明", s: "甲案", g: 1, o: 0 }] };
    expect(linkWork("115-11", stored, SITE)).toBe(stored);
    expect(linkWork("115-11", null, SITE)).toBeNull();
  });

  it("匯入月工作表時原樣存(不把出勤登記抄一份進去)", () => {
    const imported = { y: 115, m: 10, rows: [{ d: "115/10/9", w: "阿明", s: "甲案", g: 1, o: 0 }] };
    expect(unlinkedDoc("work/115-10", imported, SITE)).toBe(imported);
  });
});

/** 一列裡面帳戶清單有幾個(被刪掉的列沒有內容 → -1) */
const listLength = (row: LinkRow): number => ("x" in row ? -1 : (row.d.list as unknown[]).length);

describe("併進一批讀出來的文件", () => {
  const rows = [
    { p: "claims/c1", v: 5, d: { site: "甲案" } },
    { p: ACCOUNTS_PATH, v: 7, d: { list: [{ n: "測試銀行帳戶", t: "銀行帳戶", co: "" }] } },
    { p: "work/115-11", v: 9, d: { y: 115, m: 11, rows: [] } },
  ];

  it("全部重讀:沒存過的也生出來(版本 0),存過的版本號不變,其他文件不動", () => {
    const out = applySiteData(rows, SITE, true);
    const at = (p: string) => out.find((r) => r.p === p)!;
    expect(at("claims/c1")).toBe(rows[0]);
    expect(at(ACCOUNTS_PATH).v).toBe(7);
    expect(listLength(at(ACCOUNTS_PATH))).toBe(3);
    expect(at(STAFF_PATH).v).toBe(0);
    expect(at("work/115-10").v).toBe(0);
    expect(at("work/115-12").v).toBe(0);
    expect(at("work/115-11")).toBe(rows[2]);
    expect(out).toHaveLength(6);
  });

  it("只讀變動:只重算這一批裡有的,不多生文件", () => {
    const out = applySiteData([rows[0], rows[1]], SITE, false);
    expect(out.map((r) => r.p)).toEqual(["claims/c1", ACCOUNTS_PATH]);
    expect(listLength(out[1])).toBe(3);
  });

  it("資料庫裡那份被刪了,但站內還有資料 → 還是看得到", () => {
    const out = applySiteData([{ p: "work/115-10", v: 12, x: true }], SITE, false);
    expect(out).toHaveLength(1);
    expect("x" in out[0]).toBe(false);
    expect(out[0].v).toBe(12);
  });

  it("沒有站內資料:什麼都不變", () => {
    expect(applySiteData(rows, NONE, true)).toEqual(rows);
  });

  it("linkedDoc 對不相干的文件原樣回傳", () => {
    const d = { a: 1 };
    expect(linkedDoc("claims/c1", d, SITE)).toBe(d);
  });
});

describe("案件 → 案場清單", () => {
  const js = '"use strict";\r\nconst SITE0="舊案甲";\r\nconst SITES=[SITE0,"舊案乙","舊案\\"丙\\""];\r\nconst STAGE=["a"];\r\nlet site=SITE0;\r\n';

  it("換掉開頭那兩行,其他一個字不動", () => {
    const out = applySiteCases(js, ["新案一", "新案二", "新案一", "  "]);
    expect(out).toBe('"use strict";\r\nconst SITE0="新案一";\r\nconst SITES=["新案一","新案二"];\r\nconst STAGE=["a"];\r\nlet site=SITE0;\r\n');
  });

  it("名稱裡有引號、反斜線、$ 也不會壞掉", () => {
    const out = applySiteCases(js, ['案"A"', "案\\B", "案$&C"]);
    const m = /^const SITES=(.*);\r?$/m.exec(out)!;
    expect(JSON.parse(m[1])).toEqual(['案"A"', "案\\B", "案$&C"]);
  });

  it("沒有案件、或他改了寫法 → 原樣送出", () => {
    expect(applySiteCases(js, [])).toBe(js);
    const changed = js.replace("const SITES=[SITE0,", "const SITES=loadSites(SITE0,");
    expect(hasSiteListLines(changed)).toBe(false);
    expect(applySiteCases(changed, ["新案一"])).toBe(changed);
    expect(hasSiteListLines(js)).toBe(true);
    expect(hasSiteListLines(js.replace(/\r\n/g, "\n"))).toBe(true);
  });
});
