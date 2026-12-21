import { describe, expect, it } from "vitest";
import { crewHalfOf, crewOf, normalizeCrew, orderCrewPeople } from "@/lib/logs/crew";
import { buildEvidence, evidenceDays, suggestOtHours, summarizeClocks } from "@/lib/payroll/attendance-days";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

const RULES = { daily_hours: 8, auto_break_after_hours: 6, auto_break_minutes: 60 };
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
  it("建議加班：扣休息、超過 8 小時的部分，以 0.5 小時無條件捨去", () => {
    const at = (hm: string) => new Date(`2026-12-01T${hm}:00+08:00`).getTime();
    expect(suggestOtHours(at("08:00"), at("17:00"), RULES)).toBe(0); // 9h − 1h 休息 = 8h
    expect(suggestOtHours(at("08:00"), at("19:20"), RULES)).toBe(2); // 10h20m → 2.33 → 2
    expect(suggestOtHours(at("08:00"), at("19:45"), RULES)).toBe(2.5);
    expect(suggestOtHours(at("08:00"), at("12:00"), RULES)).toBe(0); // 半天
    expect(suggestOtHours(at("17:00"), at("08:00"), RULES)).toBe(0); // 時間顛倒不算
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
      ],
      RULES,
    );
    expect(s[`${A}|2026-12-01`]).toEqual({ in: "07:58", out: "19:00", otHours: 2 });
    expect(s[`${B}|2026-12-01`]).toEqual({ in: "08:00", out: undefined, otHours: null });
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
