import { describe, expect, it } from "vitest";
import {
  ABSENT_NOTE_PRESETS,
  awolAlerts,
  buildEvidence,
  buildSiteOptions,
  findMismatches,
  prefillDraft,
  rollHeadcountAt,
  formatDays,
  indexAttendance,
  isOnRoster,
  monthTotals,
  normalizeDraft,
  normalizeOtHours,
  parseSites,
  payGroupOf,
  reportStatuses,
  rosterGroupOf,
  sameDraft,
  toDraft,
  type AttendanceDay,
} from "../payroll/attendance-days";

const EXTRA = { reported: false, otComp: null };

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
    expect(sameDraft(absent, { days: 0, otHours: 0, sites: [], note: " 特休 ", reported: false, otComp: null })).toBe(true);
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
        { days: 1, otHours: 0, sites: site("c1"), note: "", ...EXTRA },
        { days: 0.5, otHours: 0, sites: [...site("c2"), ...site("c1")], note: "", ...EXTRA },
        { days: 0, otHours: 0, sites: [], note: "特休", ...EXTRA },
        { days: null, otHours: 0, sites: [], note: "", ...EXTRA },
        { days: 1, otHours: 0, sites: [{ label: "c1" }], note: "", ...EXTRA },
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
    const clock = { in: "08:00", otHours: null, days: null, hours: null, unsure: false };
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

  it("請整天假、那天又有打卡 → 標出來", () => {
    const out = findMismatches({
      crews: [],
      accounts,
      punches: [{ user_id: "a", case_id: null, date: "2027-01-04" }],
      fullDayLeaves: new Set(["a|2027-01-04", "b|2027-01-04"]),
    });
    expect(out).toEqual({ "a|2027-01-04": ["請整天假，但是有打卡"] });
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

describe("曠職提醒", () => {
  const r = (work_date: string, note: string | null = "曠職", days = 0) => ({ user_id: "u", work_date, days, note });

  it("連續 3 個工作日(跨月也算,中間沒登記的假日不中斷);中間來過就重算", () => {
    const run = [r("2026-12-31"), r("2027-01-04"), r("2027-01-05")];
    expect(awolAlerts(run, "2027-01")).toEqual([
      { user_id: "u", reason: "streak", dates: ["2026-12-31", "2027-01-04", "2027-01-05"] },
    ]);
    expect(awolAlerts([r("2027-01-04"), r("2027-01-05"), r("2027-01-06", null, 1), r("2027-01-07")], "2027-01")).toEqual([]);
    expect(awolAlerts([r("2027-01-04"), r("2027-01-05"), r("2027-01-06", "病假")], "2027-01")).toEqual([]);
    // 中間登記了沒排班、假日:本來就不用來,不中斷
    expect(awolAlerts([r("2027-01-04"), r("2027-01-05"), r("2027-01-06", "沒排班"), r("2027-01-07")], "2027-01")[0]?.dates).toEqual([
      "2027-01-04",
      "2027-01-05",
      "2027-01-07",
    ]);
    // 上個月就滿的,這個月不再提醒
    expect(awolAlerts([r("2026-12-29"), r("2026-12-30"), r("2026-12-31")], "2027-01")).toEqual([]);
  });

  it("沒有連續,但一個月滿 6 天", () => {
    const days = ["04", "06", "08", "12", "14", "18"].flatMap((d) => [
      r(`2027-01-${d}`),
      r(`2027-01-${String(Number(d) + 1).padStart(2, "0")}`, null, 1),
    ]);
    expect(awolAlerts(days, "2027-01")).toMatchObject([{ reason: "month", dates: { length: 6 } }]);
    expect(awolAlerts(days.slice(0, 10), "2027-01")).toEqual([]);
  });
});

describe("回報合格(2027-01 新制,日薪人員)", () => {
  const label = (id: string) => ({ A: "甲工地", B: "乙工地" })[id];
  const punch = (case_id: string | null, at: string, event_type = "clock_in") => ({
    user_id: "u1",
    case_id,
    event_type,
    created_at: `${at}:00+08:00`,
  });
  const report = (case_id: string, at: string, note: string | null = "二樓配管做完") => ({
    author_id: "u1",
    case_id,
    note,
    created_at: `${at}:00+08:00`,
  });
  const log = (case_id: string, p: Partial<{ supervisor_id: string; crew: string[]; status: string; log_date: string }> = {}) => ({
    id: `${case_id}-log`,
    case_id,
    supervisor_id: "boss",
    log_date: "2027-01-04",
    status: "submitted",
    crew: [] as string[],
    ...p,
  });
  const run = (p: Partial<Parameters<typeof reportStatuses>[0]>, who = "u1", day = "2027-01-04") =>
    reportStatuses({ punches: [], reports: [], logs: [], ...p }, label)[`${who}|${day}`];

  it("去過的每一個工地都要有回報,少一個就不合格", () => {
    const punches = [punch("A", "2027-01-04T08:00"), punch("B", "2027-01-04T13:00"), punch("B", "2027-01-04T17:00", "clock_out")];
    expect(run({ punches, reports: [report("A", "2027-01-04T12:00")] })).toEqual({ ok: false, missing: ["乙工地"] });
    expect(run({ punches, reports: [report("A", "2027-01-04T12:00"), report("B", "2027-01-04T17:00")] })).toEqual({ ok: true, missing: [] });
  });

  it("主任寫了哪個工地的日誌,就算那個工地有回報;別的工地不算", () => {
    const punches = [punch("A", "2027-01-04T08:00"), punch("B", "2027-01-04T13:00")].map((p) => ({ ...p, user_id: "boss" }));
    expect(run({ punches, logs: [log("A")] }, "boss")).toEqual({ ok: false, missing: ["乙工地"] });
    expect(run({ punches, logs: [log("A"), log("B")] }, "boss")?.ok).toBe(true);
    expect(run({ punches, logs: [log("A"), log("B", { status: "draft" })] }, "boss")?.ok).toBe(false);
  });

  it("沒打卡但在上工名單上 = 去過;要本人回報,主任的日誌不能替他算", () => {
    expect(run({ logs: [log("A", { crew: ["u1"] })] })).toEqual({ ok: false, missing: ["甲工地"] });
    expect(run({ logs: [log("A", { crew: ["u1"] })], reports: [report("A", "2027-01-04T17:00")] })?.ok).toBe(true);
  });

  const fixed = (at: string, event_type = "clock_in") => ({ ...punch(null, at, event_type), place_name: "倉庫" });

  it("固定地點不用回報;整天都在固定地點 = 合格", () => {
    const day = [fixed("2027-01-04T08:00"), fixed("2027-01-04T17:00", "clock_out")];
    expect(run({ punches: day })).toEqual({ ok: true, missing: [] });
    expect(run({ punches: [...day, fixed("2027-01-04T13:00")] })?.ok).toBe(true);
  });

  it("固定地點之外還去過工地 = 照工地算,不會因為去過倉庫就合格", () => {
    const both = [fixed("2027-01-04T08:00"), punch("A", "2027-01-04T10:00")];
    expect(run({ punches: both })).toEqual({ ok: false, missing: ["甲工地"] });
    expect(run({ punches: both, reports: [report("A", "2027-01-04T17:00")] })?.ok).toBe(true);
    // 只打了倉庫的卡,但主任把他列在工地的上工名單
    expect(run({ punches: [fixed("2027-01-04T08:00")], logs: [log("A", { crew: ["u1"] })] })).toEqual({ ok: false, missing: ["甲工地"] });
  });

  it("沒選地點、只有下班卡、沒有紀錄 = 不先勾", () => {
    expect(run({ punches: [punch(null, "2027-01-04T08:00")] })).toBeUndefined();
    expect(run({ punches: [fixed("2027-01-04T08:00"), punch(null, "2027-01-04T13:00")] })).toBeUndefined();
    expect(run({ punches: [fixed("2027-01-04T17:00", "clock_out")] })).toBeUndefined();
    expect(run({})).toBeUndefined();
  });

  it("夜班過了午夜才送的回報算上班那天,第二天不會多一個合格", () => {
    const input = {
      punches: [punch("A", "2027-01-04T20:00"), punch("A", "2027-01-05T02:00", "clock_out")],
      reports: [report("A", "2027-01-05T02:00")],
    };
    expect(run(input)?.ok).toBe(true);
    expect(run(input, "u1", "2027-01-05")).toBeUndefined();
  });

  it("只有照片、沒有說明的不算回報,但那個工地算去過", () => {
    const input = { punches: [], reports: [report("A", "2027-01-04T17:00", null), report("B", "2027-01-04T17:01")] };
    expect(run(input)).toEqual({ ok: false, missing: ["甲工地"] });
  });

  it("帶入時一起帶;沒來就沒有回報合格,沒加班就沒有補休或加班費", () => {
    const d = prefillDraft([{ case_id: "A", label: "甲工地", kinds: ["clock"] }], undefined, true)!;
    expect(d.reported).toBe(true);
    expect(normalizeDraft({ ...d, days: 0 })).toMatchObject({ reported: false, sites: [], otComp: null });
    // 那天只來加班:加班、工地、給加班費還是補休都留著
    expect(normalizeDraft({ ...d, days: 0, otHours: 3, otComp: false })).toMatchObject({
      reported: false,
      otHours: 3,
      otComp: false,
      sites: [{ case_id: "A", label: "甲工地" }],
    });
    expect(normalizeDraft({ ...d, otHours: 2, otComp: false }).otComp).toBe(false);
    expect(normalizeDraft({ ...d, otHours: 0, otComp: false }).otComp).toBeNull();
    expect(sameDraft(d, { ...d, reported: false })).toBe(false);
  });

  it("欄位還沒建立時讀到的列 = 不合格、照規則", () => {
    expect(toDraft(row({ work_date: "2027-01-04" }))).toMatchObject({ reported: false, otComp: null });
  });

  it("沒來的原因有「沒排班」「曠職」(算薪水會比對,字不能改)", () => {
    expect(ABSENT_NOTE_PRESETS).toContain("沒排班");
    expect(ABSENT_NOTE_PRESETS).toContain("曠職");
  });
});
