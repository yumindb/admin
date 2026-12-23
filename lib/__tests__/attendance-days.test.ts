import { describe, expect, it } from "vitest";
import {
  buildEvidence,
  buildSiteOptions,
  findMismatches,
  prefillDraft,
  rollHeadcountAt,
  formatDays,
  indexAttendance,
  isOnRoster,
  monthTotals,
  normalizeOtHours,
  parseSites,
  payGroupOf,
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
    // 薪資頁照薪制分,沒設的另外一組
    expect(payGroupOf("daily")).toBe("daily");
    expect(payGroupOf("monthly")).toBe("monthly");
    expect(payGroupOf(undefined)).toBe("unset");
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

describe("點名列的案場選單", () => {
  const s = (label: string, case_id?: string) => (case_id ? { case_id, label } : { label });

  it("有線索的、上次去的、今天有日誌的排最上面並寫原因;其餘在下面,不重複", () => {
    const got = buildSiteOptions({
      evidence: [{ case_id: "c1", label: "許公館", kinds: ["log", "clock"] }],
      last: [s("大園", "c2"), s("許公館", "c1")],
      todayLogs: [s("天母", "c3")],
      cases: [s("新案", "c5"), s("北投", "c4"), s("天母", "c3")],
      used: [s("20號倉庫"), s("北投", "c4"), s("20號倉庫")],
    });
    expect(got.likely.map((x) => [x.label, x.tag])).toEqual([
      ["許公館", "日誌・打卡"],
      ["大園", "上次"],
      ["天母", "今天有日誌"],
    ]);
    expect(got.likely[0].case_id).toBe("c1");
    expect(got.others).toEqual([s("新案", "c5"), s("北投", "c4"), s("20號倉庫")]);
  });

  it("沒有線索時就是案件清單", () => {
    const cases = [s("A", "1"), s("B", "2")];
    expect(buildSiteOptions({ evidence: [], last: [], todayLogs: [], cases, used: [] })).toEqual({ likely: [], others: cases });
  });
});

describe("出勤登記先帶好", () => {
  it("固定地點(沒有案件)也是線索,同名的併在一起", () => {
    const ev = buildEvidence(
      [
        { user_id: "u1", case_id: null, place: "倉庫", date: "2027-01-04", kind: "clock" },
        { user_id: "u1", case_id: null, place: "倉庫", date: "2027-01-04", kind: "clock" },
        { user_id: "u1", case_id: "c1", date: "2027-01-04", kind: "crew" },
      ],
      () => "許公館",
    );
    expect(ev["u1|2027-01-04"]).toEqual([
      { label: "倉庫", kinds: ["clock"] },
      { case_id: "c1", label: "許公館", kinds: ["crew"] },
    ]);
    expect(prefillDraft(ev["u1|2027-01-04"], undefined)?.sites).toEqual([
      { label: "倉庫" },
      { case_id: "c1", label: "許公館" },
    ]);
  });

  it("沒有線索 = 不帶,留給會計點;只打上班卡、沒選地點的算有來、案場留空", () => {
    expect(prefillDraft(undefined, undefined)).toBeNull();
    expect(prefillDraft([], undefined)).toBeNull();
    const clock = { in: "08:00", otHours: null };
    expect(prefillDraft(undefined, clock)).toMatchObject({ days: 1, otHours: 0, sites: [], note: "" });
  });
});

describe("打卡跟上工名單對不起來", () => {
  const crews = [{ date: "2027-01-04", case_id: "c1", label: "許公館", author: "sup", crew: ["a", "b", "noacct"] }];
  const accounts = new Set(["a", "b", "c", "sup"]);

  it("名單有、沒打卡;打了卡、不在名單;寫日誌的主任與沒有帳號的人不標", () => {
    const out = findMismatches({
      crews,
      accounts,
      punches: [
        { user_id: "a", case_id: "c1", date: "2027-01-04" },
        { user_id: "b", case_id: "c2", date: "2027-01-04" },
        { user_id: "c", case_id: "c1", date: "2027-01-04" },
        { user_id: "sup", case_id: "c1", date: "2027-01-04" },
      ],
    });
    expect(out).toEqual({
      "b|2027-01-04": ["在「許公館」的上工名單，沒有在那裡打卡"],
      "c|2027-01-04": ["在「許公館」打卡，不在上工名單"],
    });
  });

  it("那天沒有人打卡、或工地沒有名單 → 沒得比,不標", () => {
    expect(findMismatches({ crews, accounts, punches: [] })).toEqual({});
    expect(
      findMismatches({
        crews: [{ ...crews[0], crew: [] }],
        accounts,
        punches: [{ user_id: "c", case_id: "c1", date: "2027-01-04" }],
      }),
    ).toEqual({});
  });
});
