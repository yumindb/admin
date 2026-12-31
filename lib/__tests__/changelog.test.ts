import { describe, expect, it } from "vitest";
import { TEST_DAYS, VERSIONS } from "@/lib/changelog/notes";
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

  it("測試站一天一格、新的在最上面;標了已上正式站的,找得到那一版而且不會比測試站早", () => {
    const days = TEST_DAYS.map((d) => d.date);
    expect(days).toEqual([...new Set(days)].sort().reverse());
    const released = new Map(VERSIONS.map((v) => [v.version, v.date]));
    for (const d of TEST_DAYS) {
      for (const s of d.sections) {
        if (s.live) expect((released.get(s.live) ?? "") >= d.date, `${d.date} ${s.title}`).toBe(true);
      }
    }
  });

  it("每一段都有給誰看、有內容,每條不超過 60 字", () => {
    for (const s of [...TEST_DAYS, ...VERSIONS].flatMap((v) => v.sections)) {
      expect(s.who.length, s.title).toBeGreaterThan(0);
      expect(s.items.length, s.title).toBeGreaterThan(0);
      for (const item of s.items) expect(item.length, item).toBeLessThanOrEqual(60);
    }
  });

  it("用字照全站規則(不用「您」、寫「核定人」)", () => {
    const text = JSON.stringify([TEST_DAYS, VERSIONS]);
    expect(text).not.toMatch(/您|老闆/);
  });
});

describe("誰看得到什麼", () => {
  const titles = (role: (typeof ALL_ROLES)[number]) => {
    const v = changelogFor(role, { testSite: true });
    return [...v.testDays, ...v.versions].flatMap((x) => x.sections).map((s) => s.title);
  };

  it("正式站不會出現測試站的", () => {
    for (const role of ALL_ROLES) {
      expect(changelogFor(role, { testSite: false }).testDays).toEqual([]);
    }
  });

  it("核定人看得到每一段,包含後端的更新;其他角色看不到後端", () => {
    const all = [...TEST_DAYS, ...VERSIONS].flatMap((v) => v.sections).map((s) => s.title);
    expect(all.some((t) => t.startsWith("後端："))).toBe(true);
    expect(titles("owner")).toEqual(all);
    for (const role of ALL_ROLES.filter((r) => r !== "owner")) {
      expect(titles(role).filter((t) => t.startsWith("後端："))).toEqual([]);
    }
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
      expect(changelogFor(role, { testSite: false }).versions[0].version).toBe(CURRENT_VERSION);
    }
  });

  it("「有更新」只看自己看得到的內容", () => {
    const S = (title: string, who: (typeof ALL_ROLES)[number][]) => ({ title, who, items: ["x"] });
    const base = [{ version: "vA.26.0101", date: "2026-01-01", sections: [S("a", ["owner", "field_assistant"])] }];
    const next = [{ version: "vA.26.0102", date: "2026-01-02", sections: [S("b", ["owner"])] }, ...base];
    const mark = (role: "owner" | "field_assistant", versions: typeof base) =>
      changelogMark(changelogFor(role, { testSite: false }, { testDays: [], versions }));
    expect(mark("owner", next)).not.toBe(mark("owner", base));
    expect(mark("field_assistant", next)).toBe(mark("field_assistant", base));

    const day = (live?: string) => [
      { date: "2026-01-03", sections: [{ ...S("c", ["owner"]), ...(live ? { live } : {}) }] },
    ];
    const testMark = (role: "owner" | "field_assistant", testDays: ReturnType<typeof day>) =>
      changelogMark(changelogFor(role, { testSite: true }, { testDays, versions: base }));
    expect(testMark("owner", day())).not.toBe(testMark("owner", []));
    expect(testMark("owner", day("vA.26.0104"))).toBe(testMark("owner", day()));
    expect(testMark("field_assistant", day())).toBe(testMark("field_assistant", []));
  });
});
