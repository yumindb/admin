import { describe, expect, it } from "vitest";
import { TRIAL, VERSIONS } from "@/lib/changelog/notes";
import { CURRENT_VERSION, changelogFor, changelogMark } from "@/lib/changelog/view";
import { ALL_ROLES } from "@/lib/modules";

describe("版次紀錄的內容", () => {
  it("版號跟日期對得上、同一天的第二版加 .2、最新的在最上面", () => {
    const seen = new Map<string, number>();
    for (const v of [...VERSIONS].reverse()) {
      const [y, m, d] = v.date.split("-");
      const n = (seen.get(v.date) ?? 0) + 1;
      seen.set(v.date, n);
      expect(v.version).toBe(`vA.${y.slice(2)}.${m}${d}${n > 1 ? `.${n}` : ""}`);
    }
    const dates = VERSIONS.map((v) => v.date);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(CURRENT_VERSION).toBe(VERSIONS[0].version);
  });

  it("每一段都有給誰看、有內容,每條不超過 60 字", () => {
    for (const s of [...TRIAL, ...VERSIONS.flatMap((v) => v.sections)]) {
      expect(s.who.length, s.title).toBeGreaterThan(0);
      expect(s.items.length, s.title).toBeGreaterThan(0);
      for (const item of s.items) expect(item.length, item).toBeLessThanOrEqual(60);
    }
  });

  it("用字照全站規則(不用「您」、寫「核定人」)", () => {
    const text = JSON.stringify([TRIAL, VERSIONS]);
    expect(text).not.toMatch(/您|老闆/);
  });
});

describe("誰看得到什麼", () => {
  const titles = (role: (typeof ALL_ROLES)[number], trial = true) => {
    const v = changelogFor(role, { trial });
    return [...v.trial, ...v.versions.flatMap((x) => x.sections)].map((s) => s.title);
  };

  it("正式站不會出現還在試用的", () => {
    for (const role of ALL_ROLES) expect(changelogFor(role, { trial: false }).trial).toEqual([]);
  });

  it("只開給核定人的功能,其他角色的紀錄裡沒有", () => {
    expect(titles("owner")).toEqual(expect.arrayContaining(["AI 問答", "財務系統"]));
    for (const role of ALL_ROLES.filter((r) => r !== "owner")) {
      expect(titles(role)).not.toContain("AI 問答");
      expect(titles(role)).not.toContain("財務系統");
    }
  });

  it("現場人員看不到薪資後台的調整", () => {
    expect(titles("field_assistant").filter((t) => t.startsWith("薪資："))).toEqual([]);
  });

  it("最新的版號每個角色都找得到(頁尾寫的就是它)", () => {
    for (const role of ALL_ROLES) {
      expect(changelogFor(role, { trial: false }).versions[0].version).toBe(CURRENT_VERSION);
    }
  });

  it("「有更新」只看自己看得到的內容", () => {
    const S = (title: string, who: (typeof ALL_ROLES)[number][]) => ({ title, who, items: ["x"] });
    const base = [{ version: "vA.26.0101", date: "2026-01-01", sections: [S("a", ["owner", "field_assistant"])] }];
    const next = [{ version: "vA.26.0102", date: "2026-01-02", sections: [S("b", ["owner"])] }, ...base];
    const mark = (role: "owner" | "field_assistant", versions: typeof base) =>
      changelogMark(changelogFor(role, { trial: false }, { trial: [], versions }));
    expect(mark("owner", next)).not.toBe(mark("owner", base));
    expect(mark("field_assistant", next)).toBe(mark("field_assistant", base));
  });
});
