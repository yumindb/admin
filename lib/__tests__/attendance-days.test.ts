import { describe, expect, it } from "vitest";
import {
  buildEvidence,
  rollHeadcountAt,
  formatDays,
  indexAttendance,
  isOnRoster,
  monthTotals,
  normalizeOtHours,
  parseSites,
  rosterGroupOf,
  sameDraft,
  toDraft,
  type AttendanceDay,
} from "../payroll/attendance-days";

function row(p: Partial<AttendanceDay> & { work_date: string }): AttendanceDay {
  return { user_id: "u1", days: 1, ot_hours: 0, sites: [], note: null, source: "manual", ...p };
}

describe("出勤登記", () => {
  it("月合計:半天算 0.5、記沒來的不算天數但算已點名(對照老闆娘 10 月的 D:17.5 天)", () => {
    const rows = [
      ...Array.from({ length: 17 }, (_, i) => row({ work_date: `2026-10-${String(i + 1).padStart(2, "0")}` })),
      row({ work_date: "2026-10-27", days: 0.5, note: "補休" }),
      row({ work_date: "2026-10-16", days: 0, note: "特休" }),
      row({ work_date: "2026-10-23", days: 0, note: "颱風" }),
    ];
    const t = monthTotals(rows);
    expect(t.days).toBe(17.5);
    expect(t.recorded).toBe(20);
    expect(t.absent).toBe(2);
    expect(formatDays(t.days)).toBe("17.5");
    expect(formatDays(29)).toBe("29");
  });

  it("加班小時加總(B:2+2+5+4+4+4+4 = 25)", () => {
    const hours = [2, 2, 5, 4, 4, 4, 4];
    const t = monthTotals(hours.map((h, i) => row({ work_date: `2026-10-0${i + 1}`, ot_hours: h })));
    expect(t.otHours).toBe(25);
  });

  it("加班以 0.5 小時為單位、不可為負、上限 24", () => {
    expect(normalizeOtHours(2.3)).toBe(2.5);
    expect(normalizeOtHours(-1)).toBe(0);
    expect(normalizeOtHours(99)).toBe(24);
    expect(normalizeOtHours(Number.NaN)).toBe(0);
  });

  it("工地:有案件帶 id、不是案件的地方只有名稱;壞資料丟掉", () => {
    expect(
      parseSites([{ case_id: "c1", label: "許公館" }, { label: " 20號倉庫 " }, { label: "" }, null, "x", { case_id: 5, label: "大園" }]),
    ).toEqual([{ case_id: "c1", label: "許公館" }, { label: "20號倉庫" }, { label: "大園" }]);
    expect(parseSites("大園.北投")).toEqual([]);
  });

  it("名單:核定人、審閱人預設不列;明確列入 / 排除優先", () => {
    const rules = { included: ["boss2"], excluded: ["test1"] };
    expect(isOnRoster({ id: "a", role: "field_assistant" }, rules)).toBe(true);
    expect(isOnRoster({ id: "boss", role: "owner" }, rules)).toBe(false);
    expect(isOnRoster({ id: "boss2", role: "owner" }, rules)).toBe(true);
    expect(isOnRoster({ id: "test1", role: "office_staff" }, rules)).toBe(false);
    expect(isOnRoster({ id: "r", role: "reviewer" }, rules)).toBe(false);
  });

  it("分組:主任與現場人員是工地,其餘辦公室", () => {
    expect(rosterGroupOf("site_supervisor")).toBe("site");
    expect(rosterGroupOf("field_assistant")).toBe("site");
    expect(rosterGroupOf("office_staff")).toBe("office");
    expect(rosterGroupOf("owner")).toBe("office");
  });

  it("沒有列 = 還沒點名(days null);days 0 = 明確沒來 — 兩者不相等", () => {
    const empty = toDraft(undefined);
    const absent = toDraft(row({ work_date: "2026-10-16", days: 0, note: "特休" }));
    expect(empty.days).toBeNull();
    expect(absent.days).toBe(0);
    expect(sameDraft(empty, absent)).toBe(false);
    expect(sameDraft(absent, { days: 0, otHours: 0, sites: [], note: " 特休 " })).toBe(true);
  });

  it("線索:同一人同一天同一案件的多種來源合併;缺人、缺案件、找不到案件名的丟掉", () => {
    const label = (id: string) => ({ c1: "許公館", c2: "月涵堂" } as Record<string, string>)[id];
    const ev = buildEvidence(
      [
        { user_id: "s1", case_id: "c1", date: "2026-10-05", kind: "log" },
        { user_id: "s1", case_id: "c1", date: "2026-10-05", kind: "clock" },
        { user_id: "s1", case_id: "c2", date: "2026-10-05", kind: "log" },
        { user_id: "f1", case_id: "c1", date: "2026-10-05", kind: "report" },
        { user_id: null, case_id: "c1", date: "2026-10-05", kind: "log" },
        { user_id: "f1", case_id: null, date: "2026-10-05", kind: "clock" },
        { user_id: "f1", case_id: "gone", date: "2026-10-06", kind: "report" },
      ],
      label,
    );
    expect(ev["s1|2026-10-05"]).toEqual([
      { case_id: "c1", label: "許公館", kinds: ["log", "clock"] },
      { case_id: "c2", label: "月涵堂", kinds: ["log"] },
    ]);
    expect(ev["f1|2026-10-05"]).toEqual([{ case_id: "c1", label: "許公館", kinds: ["report"] }]);
    expect(ev["f1|2026-10-06"]).toBeUndefined();
  });

  it("對照日誌出工人數:只算有出勤且工地對得到那個案件的人,半天也算一個人", () => {
    const site = (id: string) => [{ case_id: id, label: id }];
    expect(
      rollHeadcountAt("c1", [
        { days: 1, otHours: 0, sites: site("c1"), note: "" },
        { days: 0.5, otHours: 0, sites: [...site("c2"), ...site("c1")], note: "" },
        { days: 0, otHours: 0, sites: [], note: "特休" },
        { days: null, otHours: 0, sites: [], note: "" },
        { days: 1, otHours: 0, sites: [{ label: "c1" }], note: "" },
      ]),
    ).toBe(2);
  });

  it("索引:人 → 日期", () => {
    const m = indexAttendance([row({ work_date: "2026-10-01" }), row({ user_id: "u2", work_date: "2026-10-01", days: 0.5 })]);
    expect(m.get("u1")?.get("2026-10-01")?.days).toBe(1);
    expect(m.get("u2")?.get("2026-10-01")?.days).toBe(0.5);
    expect(m.get("u2")?.get("2026-10-02")).toBeUndefined();
  });
});
