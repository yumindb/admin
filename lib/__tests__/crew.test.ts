import { describe, expect, it } from "vitest";
import { crewHalfOf, crewOf, normalizeCrew, orderCrewPeople } from "@/lib/logs/crew";
import { buildEvidence, convertClockDay, evidenceDays, prefillDraft, summarizeClocks } from "@/lib/payroll/attendance-days";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

const site = () => "site" as const;
const tpe = (date: string, hm: string) => new Date(`${date}T${hm}:00+08:00`).toISOString();

describe("今日上工名單", () => {
  it("只留 uuid、去重、大小寫一致；壞資料不炸", () => {
    expect(normalizeCrew([A, A.toUpperCase(), "x", 3, null, B])).toEqual([A, B]);
    expect(normalizeCrew("nope")).toEqual([]);
    expect(crewOf({ today_total: 3, crew: [B] })).toEqual([B]);
    expect(crewOf(null)).toEqual([]);
    expect(crewOf({})).toEqual([]);
  });

  it("排序：有打卡 → 已勾 → 上次名單 → 其他人（其他人另一組）", () => {
    const people = [
      { id: "d", name: "丁" },
      { id: "c", name: "丙" },
      { id: "b", name: "乙" },
      { id: "a", name: "甲" },
    ];
    const { main, others } = orderCrewPeople(people, { clocked: { c: "08:00" }, selected: ["b"], lastCrew: ["a"] });
    expect(main.map((p) => p.id)).toEqual(["c", "b", "a"]);
    expect(others.map((p) => p.id)).toEqual(["d"]);
  });
});

describe("打卡 → 點名預填", () => {
  const m = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
  const day = (group: "site" | "office", ...spans: [string, string][]) =>
    convertClockDay(spans.map(([a, b]) => [m(a), m(b)] as const), group);

  it("現場：早到晚走一小時內剛好一天；18 點以後才下班的從 17 點算加班，每滿半小時", () => {
    expect(day("site", ["07:50", "17:45"])).toEqual({ hours: 8, days: 1, otHours: 0, unsure: false });
    expect(day("site", ["07:00", "18:00"])).toMatchObject({ days: 1, otHours: 0 });
    expect(day("site", ["08:00", "18:01"])).toMatchObject({ days: 1, otHours: 1 });
    expect(day("site", ["08:00", "19:29"])).toMatchObject({ days: 1, otHours: 2 });
    expect(day("site", ["08:00", "19:30"])).toMatchObject({ days: 1, otHours: 2.5 });
  });

  it("半天、不上不下的時數：先往上算、請人確認", () => {
    expect(day("site", ["08:00", "12:00"])).toMatchObject({ hours: 4, days: 0.5, unsure: false });
    expect(day("site", ["13:00", "17:00"])).toMatchObject({ hours: 4, days: 0.5, unsure: false });
    expect(day("site", ["08:00", "10:00"])).toMatchObject({ days: 0.5, unsure: true });
    expect(day("site", ["10:00", "17:00"])).toMatchObject({ hours: 6, days: 1, unsure: true });
    expect(day("site", ["08:30", "17:00"])).toMatchObject({ hours: 7.5, days: 1, unsure: false });
  });

  it("換工地連著算、重疊只算一次；晚上才來 = 只有加班", () => {
    expect(day("site", ["08:00", "12:30"], ["12:30", "17:10"])).toMatchObject({ hours: 8, days: 1, otHours: 0 });
    expect(day("site", ["08:00", "17:00"], ["10:00", "17:00"])).toMatchObject({ hours: 8, days: 1 });
    expect(day("site", ["18:30", "21:00"])).toEqual({ hours: 0, days: 0, otHours: 2.5, unsure: false });
  });

  it("辦公室 8:30–17:30，加班不從打卡帶", () => {
    expect(day("office", ["08:30", "17:30"])).toEqual({ hours: 8, days: 1, otHours: 0, unsure: false });
    expect(day("office", ["08:30", "21:00"])).toMatchObject({ days: 1, otHours: 0 });
  });

  it("帶入點名：主任標半天的優先；完整的卡照時數；只來加班帶成「沒來＋加班」、工地留著", () => {
    const ev = [{ case_id: "c", label: "許公館", kinds: ["crew" as const] }];
    const at = (spans: [string, string]) => ({ in: spans[0], out: spans[1], ...day("site", spans) });
    expect(prefillDraft([{ ...ev[0], half: true }], at(["08:00", "17:00"]))?.days).toBe(0.5);
    expect(prefillDraft(ev, at(["08:00", "12:00"]))?.days).toBe(0.5);
    expect(prefillDraft(ev, at(["18:30", "21:00"]))).toMatchObject({ days: 0, otHours: 2.5, sites: [{ case_id: "c", label: "許公館" }] });
    // 上下班卡同時按到:沒有時數,照名單算
    expect(prefillDraft(ev, at(["18:30", "18:31"]))?.days).toBe(1);
  });

  it("一天取第一張上班卡、最後一張下班卡；只有一張卡 = 不猜加班", () => {
    const s = summarizeClocks(
      [
        { user_id: A, event_type: "clock_in", created_at: tpe("2026-12-01", "08:05") },
        { user_id: A, event_type: "clock_in", created_at: tpe("2026-12-01", "07:58") },
        { user_id: A, event_type: "clock_out", created_at: tpe("2026-12-01", "12:00") },
        { user_id: A, event_type: "clock_out", created_at: tpe("2026-12-01", "19:00") },
        { user_id: B, event_type: "clock_in", created_at: tpe("2026-12-01", "08:00") },
        { user_id: null, event_type: "clock_in", created_at: tpe("2026-12-01", "08:00") },
        // 晚上 11 點後的台北時間仍算當天，UTC 已經是隔天
        { user_id: C, event_type: "clock_in", created_at: tpe("2026-12-01", "23:30") },
        { user_id: A, event_type: "clock_in", created_at: tpe("2026-12-01", "13:00") },
      ],
      site,
    );
    expect(s[`${A}|2026-12-01`]).toEqual({ in: "07:58", out: "19:00", otHours: 2, days: 1, hours: 8, unsure: false });
    expect(s[`${B}|2026-12-01`]).toEqual({ in: "08:00", out: undefined, otHours: null, days: null, hours: null, unsure: false });
    expect(s[`${C}|2026-12-01`]?.in).toBe("23:30");
    expect(Object.keys(s)).toHaveLength(3);
  });

  it("上工名單、日誌、打卡同一個案件合併成一個線索", () => {
    const ev = buildEvidence(
      [
        { user_id: A, case_id: "case1", date: "2026-12-01", kind: "crew" },
        { user_id: A, case_id: "case1", date: "2026-12-01", kind: "clock" },
        { user_id: B, case_id: "case1", date: "2026-12-01", kind: "crew" },
      ],
      (id) => (id === "case1" ? "許公館" : undefined),
    );
    expect(ev[`${A}|2026-12-01`]).toEqual([{ case_id: "case1", label: "許公館", kinds: ["crew", "clock"] }]);
    expect(ev[`${B}|2026-12-01`]?.[0].kinds).toEqual(["crew"]);
  });

  it("半天名單:只認名單裡的人,舊日誌沒有這個欄位 = 全天", () => {
    expect(crewHalfOf({ crew: [A, B], crew_half: [B, C, "壞的"] })).toEqual([B]);
    expect(crewHalfOf({ crew: [A] })).toEqual([]);
    expect(crewHalfOf(null)).toEqual([]);
  });

  it("上工名單標半天 → 帶入半天;兩個工地各半天 = 1 天;同工地一份全天一份半天算全天", () => {
    const label = (id: string) => ({ c1: "許公館", c2: "大園" })[id];
    const ev = buildEvidence(
      [
        { user_id: A, case_id: "c1", date: "2026-12-01", kind: "crew", half: true },
        { user_id: A, case_id: "c1", date: "2026-12-01", kind: "clock" },
        { user_id: B, case_id: "c1", date: "2026-12-01", kind: "crew", half: true },
        { user_id: B, case_id: "c2", date: "2026-12-01", kind: "crew", half: true },
        { user_id: C, case_id: "c1", date: "2026-12-01", kind: "crew" },
        { user_id: C, case_id: "c1", date: "2026-12-01", kind: "crew", half: true },
      ],
      label,
    );
    expect(ev[`${A}|2026-12-01`]).toEqual([{ case_id: "c1", label: "許公館", kinds: ["crew", "clock"], half: true }]);
    expect(evidenceDays(ev[`${A}|2026-12-01`])).toBe(0.5);
    expect(evidenceDays(ev[`${B}|2026-12-01`])).toBe(1);
    expect(ev[`${C}|2026-12-01`]?.[0].half).toBeUndefined();
    expect(evidenceDays(ev[`${C}|2026-12-01`])).toBe(1);
  });
});
