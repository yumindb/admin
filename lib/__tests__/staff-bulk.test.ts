import { describe, expect, it } from "vitest";
import { assignUsernames, matchPerson, newPassword, parsePeople } from "../staff/bulk";

describe("一次建多人:看懂貼上的名單", () => {
  const brief = (text: string) => parsePeople(text).map((p) => [p.name, p.role, p.phone, p.username]);

  it("Excel、逗號、空白、編號、表頭都看得懂;沒寫職務當現場人員", () => {
    expect(
      brief(
        [
          "姓名\t職務\t電話",
          "陳甲一\t工地主任\t0900-000-001",
          "1. 林乙二，現場人員",
          "2、王 丙三　師傅",
          "",
          "會計助理 張丁四 dingsi",
          "李戊五",
        ].join("\r\n"),
      ),
    ).toEqual([
      ["陳甲一", "site_supervisor", "0900-000-001", ""],
      ["林乙二", "field_assistant", "", ""],
      ["王丙三", "field_assistant", "", ""],
      ["張丁四", "office_staff", "", "dingsi"],
      ["李戊五", "field_assistant", "", ""],
    ]);
  });

  it("名字裡有職務的字,整行不會不見", () => {
    expect(brief("測試現場C\n王師傅 工地主任\n會計\n測試主任A 0900000003")).toEqual([
      ["測試現場C", "field_assistant", "", ""],
      ["王師傅", "site_supervisor", "", ""],
      ["測試主任A", "field_assistant", "0900000003", ""],
    ]);
  });

  it("英文名字不會被當成帳號", () => {
    expect(brief("Nguyen Van An 現場")).toEqual([["Nguyen Van An", "field_assistant", "", ""]]);
  });
});

describe("一次建多人:認出已經有的人", () => {
  const accounts = [
    { name: "陳甲一", phone: null, username: "chen", active: false },
    { name: "陳甲一", phone: null, username: "chen2", active: true },
    { name: "小林", phone: "0900-000-002", username: "lin", active: true },
  ];
  const employees = [
    { id: "e1", name: "王丙三", phone: null, active: true },
    { id: "e2", name: "張丁四", phone: null, active: false },
    { id: "e3", name: "李戊五", phone: null, active: true },
    { id: "e4", name: "李戊五", phone: null, active: true },
  ];
  const m = (name: string, phone = "", earlier: { name: string; phone: string }[] = []) =>
    matchPerson({ name, phone }, accounts, employees, earlier);

  it("有帳號的、名冊上有的、離職的、同名好幾位的", () => {
    expect(m("陳 甲一")).toEqual({ kind: "account", username: "chen2", active: true });
    expect(m("林乙二", "0900000002")).toMatchObject({ kind: "account", username: "lin" });
    expect(m("王丙三")).toEqual({ kind: "employee", id: "e1" });
    expect(m("張丁四")).toEqual({ kind: "left" });
    expect(m("李戊五")).toEqual({ kind: "many" });
    expect(m("新來的")).toEqual({ kind: "new" });
  });

  it("名單裡寫了兩次的,第二個不建;兩個人都沒填電話不算同一支", () => {
    expect(m("新來的", "", [{ name: "新來的", phone: "" }])).toEqual({ kind: "repeat" });
    expect(m("新來的", "", [{ name: "另一位", phone: "" }])).toEqual({ kind: "new" });
  });
});

describe("一次建多人:帳號與密碼", () => {
  it("有電話用電話,沒有就往下編號;跳過有人用的", () => {
    const p = (username: string, phone = "") => ({ username, phone });
    expect(assignUsernames([p("", "0900-000-001"), p(""), p("Ding"), p(""), p("", "0900000001")], ["ym01"])).toEqual([
      "0900000001",
      "ym02",
      "ding",
      "ym03",
      "ym04",
    ]);
  });
  it("密碼是 8 位數字,每次不同", () => {
    const list = Array.from({ length: 20 }, newPassword);
    expect(list.every((x) => /^\d{8}$/.test(x))).toBe(true);
    expect(new Set(list).size).toBe(20);
  });
});
