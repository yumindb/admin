import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { arriveCerts } from "@/lib/onboarding/certs";
import { diffLines } from "@/lib/onboarding/diff";
import {
  EDIT_KEYS,
  changedFields,
  checkEdit,
  checkStep,
  cleanField,
  docsFor,
  fillDoc,
  idnoOk,
  insuranceRows,
  joinMessage,
  linkUntil,
  maskTail,
  tidy,
  type Fields,
} from "@/lib/onboarding/rules";
import { sealWith, unsealWith } from "@/lib/onboarding/seal";

const TODAY = "2027-01-04";
/** 編的資料 */
const FULL: Fields = {
  idno: "A123456789",
  birth: "1990-05-06",
  phone: "0912345678",
  tel: "",
  addr: "彰化市測試路 1 號",
  edu: "高工電機科畢業",
  work: "",
  blood: "O",
  ill: "無",
  ill_note: "",
  injury: "",
  injury_note: "",
  health_ok: "2027-01-04",
  c1_name: "測試家人",
  c1_phone: "0922333444",
  c1_rel: "太太",
  c2_name: "",
  c2_phone: "",
  c2_rel: "",
  bank: "測試銀行 彰化分行",
  account: "123456789012",
  osh: "沒有",
};
const FILES = { photo: "a", id1: "b", id2: "c", id3: "d", book: "e" };

describe("身分證號碼", () => {
  it("檢查碼對的才收;新式、舊式居留證也收", () => {
    expect(idnoOk("A123456789")).toBe(true);
    expect(idnoOk("A123456788")).toBe(false);
    expect(idnoOk("A800000014")).toBe(true);
    expect(idnoOk("AB12345678")).toBe(true);
    for (const v of ["", "A12345678", "1234567890", "A323456789"]) expect(idnoOk(v), v).toBe(false);
  });
  it("全形、小寫、空白先整理過", () => {
    expect(cleanField("idno", " ａ１２３ 456789 ")).toBe("A123456789");
    expect(cleanField("phone", "0912-345-678")).toBe("0912345678");
    expect(cleanField("ill_note", "高血壓，每天吃藥 ")).toBe("高血壓，每天吃藥");
  });
});

describe("報到分步檢查", () => {
  it("都填好 → 每一步都過", () => {
    for (const step of [0, 1, 2]) expect(checkStep(step, FULL, [], FILES, TODAY)).toBeNull();
  });
  it("必填的少了會說是哪一個", () => {
    expect(checkStep(0, { ...FULL, birth: "2020-01-01" }, [], FILES, TODAY)).toMatch("生日");
    expect(checkStep(0, { ...FULL, phone: "12345678" }, [], FILES, TODAY)).toMatch("手機");
    expect(checkStep(1, { ...FULL, blood: "" }, [], FILES, TODAY)).toMatch("血型");
    expect(checkStep(1, { ...FULL, ill: "有", ill_note: "" }, [], FILES, TODAY)).toMatch("病名");
    expect(checkStep(1, { ...FULL, health_ok: "" }, [], FILES, TODAY)).toMatch("同意");
    expect(checkStep(1, { ...FULL, c1_phone: "" }, [], FILES, TODAY)).toMatch("緊急聯絡人 1");
    expect(checkStep(1, { ...FULL, c2_name: "只有名字" }, [], FILES, TODAY)).toMatch("緊急聯絡人 2");
    expect(checkStep(2, FULL, [], { ...FILES, id3: undefined }, TODAY)).toMatch("第二證件");
  });
  it("勞工傷害是自願的,不填也過", () => {
    expect(checkStep(1, { ...FULL, injury: "" }, [], FILES, TODAY)).toBeNull();
    expect(checkStep(1, { ...FULL, injury: "有" }, [], FILES, TODAY)).toMatch("說明");
  });
  it("有職安卡、證照就要附照片;附了照片也要寫名稱", () => {
    expect(checkStep(2, { ...FULL, osh: "台北職安卡" }, [], FILES, TODAY)).toMatch("台北職安卡的照片");
    expect(checkStep(2, FULL, [{ name: "乙級技術士", exp: "" }], FILES, TODAY)).toMatch("還沒附照片");
    expect(checkStep(2, FULL, [], { ...FILES, cert1: "x" }, TODAY)).toMatch("要寫名稱");
  });
  it("疾病改成「無」,原本寫的病名就不留", () => {
    expect(tidy({ ill: "無", ill_note: "高血壓" }).ill_note).toBe("");
    expect(tidy({ ill: "有", ill_note: "高血壓" }).ill_note).toBe("高血壓");
  });
});

describe("本人更新基本資料", () => {
  const edit = (change: Fields, files: { book?: string; osh?: string } = {}) => {
    const next = tidy({ ...FULL, health_ok: "", ...change });
    return checkEdit(FULL, next, changedFields(FULL, next, EDIT_KEYS), files, false, TODAY);
  };
  it("沒改東西不給送;改電話、地址直接可以送", () => {
    expect(edit({})).toMatch("沒有改到");
    expect(edit({ addr: "台中市測試街 2 號" })).toBeNull();
  });
  it("改薪水帳戶要附新的存摺封面", () => {
    expect(edit({ account: "999988887777" })).toMatch("存摺封面");
    expect(edit({ account: "999988887777" }, { book: "x" })).toBeNull();
  });
  it("改健康資料要再勾一次同意;改職安卡要附照片", () => {
    expect(edit({ blood: "A" })).toMatch("同意");
    expect(edit({ blood: "A", health_ok: "1" })).toBeNull();
    expect(edit({ osh: "台灣職安卡" })).toMatch("照片");
  });
  it("第一次填要整份;身分證、存摺都要", () => {
    const go = (next: Fields, files = {}) => checkEdit({}, next, changedFields({}, next, ["idno", "birth", "edu", ...EDIT_KEYS]), files, true, TODAY);
    expect(go(FULL)).toMatch("存摺封面");
    expect(go(FULL, { book: "x" })).toBeNull();
    expect(go({ ...FULL, idno: "" }, { book: "x" })).toMatch("身分證");
  });
  it("更新前後:帳號只露後 4 碼,健康資料不寫內容", () => {
    const lines = diffLines(
      { next_form: { addr: "新地址", health_ok: "2027-01-04" }, old_form: { addr: "舊地址" }, secret_keys: ["account", "ill", "ill_note"] },
      { account: "999988887777", ill: "有", ill_note: "測試病名" },
      { account: "123456789012", ill: "無" },
    );
    expect(lines).toEqual([
      { key: "addr", label: "地址", from: "舊地址", to: "新地址" },
      { key: "account", label: "薪水帳號", from: "••••9012", to: "••••7777" },
      { key: "ill", label: "重大疾病", from: "", to: "有更新" },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/測試病名|99998888/);
  });
});

describe("個資加密", () => {
  const key = randomBytes(32);
  it("加密再解開一樣;內容看不到明文;空的欄位不存", () => {
    const sealed = sealWith(key, { idno: "A123456789", blood: "O", bank: "" })!;
    expect(sealed).toMatch(/^v1\./);
    expect(Buffer.from(sealed.slice(3), "base64").toString("latin1")).not.toContain("A123456789");
    expect(unsealWith(key, sealed)).toEqual({ idno: "A123456789", blood: "O" });
    expect(sealWith(key, { idno: "" })).toBeNull();
  });
  it("同樣的內容每次加密都不一樣;換金鑰、被改過都解不開", () => {
    const a = sealWith(key, { blood: "O" })!;
    expect(sealWith(key, { blood: "O" })).not.toBe(a);
    expect(() => unsealWith(randomBytes(32), a)).toThrow();
    const raw = Buffer.from(a.slice(3), "base64");
    raw[raw.length - 1] ^= 1;
    expect(() => unsealWith(key, `v1.${raw.toString("base64")}`)).toThrow();
  });
});

describe("連結、文件、到職", () => {
  it("連結至少 7 天;到職日比較晚就到那天", () => {
    expect(linkUntil("2027-01-05", TODAY)).toBe("2027-01-11");
    expect(linkUntil("2027-02-01", TODAY)).toBe("2027-02-01");
  });
  it("訊息帶姓名、公司、期限、連結", () => {
    const m = joinMessage({ name: "王小明", company: "測試公司", until: "2027-01-11", url: "https://x.test/join/ab" });
    expect(m).toContain("王小明 你好，歡迎加入測試公司");
    expect(m).toContain("2027/01/11 前");
    expect(m).toContain("https://x.test/join/ab");
  });
  it("日薪簽日薪契約、月薪簽勞動契約,另外三份一樣", () => {
    expect(docsFor("daily")).toEqual(["contract_daily", "handbook", "job", "privacy"]);
    expect(docsFor("monthly")[0]).toBe("contract_monthly");
  });
  it("文件的空格換成本人的", () => {
    expect(fillDoc("{公司}僱用{姓名}，{單位} {職稱}。{公司}", { company: "甲", name: "乙", unit: "丙", title: "丁" })).toBe("甲僱用乙，丙 丁。甲");
  });
  it("勞保當天、健保 3 天內、勞退 7 天內", () => {
    const rows = insuranceRows("2027-01-04", { labor: "2027-01-04" }, "2027-01-08");
    expect(rows.map((r) => [r.key, r.due, r.late])).toEqual([
      ["labor", "2027-01-04", false],
      ["health", "2027-01-07", true],
      ["pension", "2027-01-11", false],
    ]);
  });
  it("報到附的職安卡、證照、體檢歸到證照", () => {
    expect(
      arriveCerts({
        form: { osh: "台灣職安卡", certs: [{ name: "乙級技術士", exp: "2029-01-01" }] },
        files: { osh: "o", cert1: "c", health: "h", photo: "p" },
      }),
    ).toEqual([
      { kind: "cert", name: "台灣職安卡（一般安全衛生訓練 6 小時）", exp_on: null, files: ["o"] },
      { kind: "cert", name: "乙級技術士", exp_on: "2029-01-01", files: ["c"] },
      { kind: "health", name: "體格檢查報告", exp_on: null, files: ["h"] },
    ]);
  });
  it("遮號碼只留後 4 碼", () => {
    expect(maskTail("A123456789")).toBe("••••6789");
    expect(maskTail(undefined)).toBe("");
  });
});
