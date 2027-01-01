import { describe, expect, it } from "vitest";
import {
  NOTE_REPORT_MISSING,
  absentRun,
  canConfirm,
  changesRecord,
  confirmDay,
  dayChoices,
  isStale,
  oddEntry,
  overtimePatch,
  punchFits,
  reportedPatch,
  rowTips,
  siteMinutes,
  splitToSites,
  stayHours,
  type DayFacts,
  type PunchLite,
} from "@/lib/day-check/rules";
import { cleanSubVendors, subVendorError, subVendorsError } from "@/lib/logs/sub-vendors";
import type { ClockDay } from "@/lib/payroll/attendance-days";
import { offHolidaysOf } from "@/lib/payroll/new-pay";
import { checkBeforeClose } from "@/lib/payroll/month-close";

const full: ClockDay = { in: "08:00", out: "17:05", otHours: 0, days: 1, hours: 8, unsure: false };
const siteA = { case_id: "a", label: "甲工地", kinds: ["clock" as const] };
const facts = (over: Partial<DayFacts> = {}): DayFacts => ({ group: "site", clock: full, evidence: [siteA], reported: true, ...over });

describe("出工核對:誰可以確認誰", () => {
  const worker = { id: "w", group: "site" as const, supervisorId: null };
  const office = { id: "o", group: "office" as const, supervisorId: null };
  it("自己不能確認自己,就算是核定人", () => {
    expect(canConfirm({ id: "w", role: "owner", rollCall: true }, { ...worker, supervisorId: "w" })).toBe(false);
  });
  it("現場的人:工地主任都可以;登記的直屬主管(領班)也可以;別的現場人員不行", () => {
    expect(canConfirm({ id: "s", role: "site_supervisor", rollCall: false }, worker)).toBe(true);
    expect(canConfirm({ id: "l", role: "field_assistant", rollCall: false }, { ...worker, supervisorId: "l" })).toBe(true);
    expect(canConfirm({ id: "x", role: "field_assistant", rollCall: false }, worker)).toBe(false);
  });
  it("辦公室的人:工地主任不行;有登記主管就由主管,助理不能代簽;沒登記才由能點名的人", () => {
    expect(canConfirm({ id: "s", role: "site_supervisor", rollCall: false }, office)).toBe(false);
    expect(canConfirm({ id: "h", role: "office_staff", rollCall: true }, office)).toBe(true);
    expect(canConfirm({ id: "h", role: "office_staff", rollCall: true }, { ...office, supervisorId: "b" })).toBe(false);
    expect(canConfirm({ id: "b", role: "reviewer", rollCall: false }, { ...office, supervisorId: "b" })).toBe(true);
    expect(canConfirm({ id: "k", role: "owner", rollCall: true }, { ...office, supervisorId: "b" })).toBe(true);
  });
});

describe("出工核對:按確認會記成什麼", () => {
  it("上下班都打、回報了 → 全天、沒有備註", () => {
    expect(confirmDay(facts())).toEqual({ days: 1, ot_hours: 0, sites: [{ case_id: "a", label: "甲工地" }], note: null, reported: true });
  });
  it("沒有下班卡、沒有打卡都不能確認", () => {
    expect(confirmDay(facts({ clock: { in: "08:00", otHours: null, days: null, hours: null, unsure: false } }))).toBeNull();
    expect(confirmDay(facts({ clock: undefined }))).toBeNull();
  });
  it("現場人員沒回報 → 照記出勤,但回報不合格、備註提醒;辦公室的人不用回報", () => {
    expect(confirmDay(facts({ reported: false }))).toMatchObject({ days: 1, reported: false, note: NOTE_REPORT_MISSING });
    expect(confirmDay(facts({ group: "office", reported: false }))!.note).toBeNull();
  });
  it("多待的時間:主管選了才算加班;有核准的加班單就照單子,不問", () => {
    const late = facts({ clock: { ...full, out: "17:45" } });
    expect(stayHours(late)).toBe(0.5);
    expect(confirmDay(late)!.ot_hours).toBe(0);
    expect(confirmDay(late, { stay: true })!.ot_hours).toBe(0.5);
    expect(stayHours({ ...late, form: { pending: false } })).toBe(0);
    expect(stayHours({ ...late, form: { pending: true } })).toBe(0.5);
  });
  it("早到也算上班時間以外,跟晚走加在一起;辦公室只認加班單", () => {
    expect(stayHours(facts({ clock: { ...full, in: "07:00" } }))).toBe(1);
    expect(stayHours(facts({ clock: { ...full, in: "07:40", out: "17:15" } }))).toBe(0.5);
    expect(stayHours(facts({ clock: { ...full, in: "07:45" } }))).toBe(0);
    // 夜班:整段都在上班時間以外
    expect(stayHours(facts({ clock: { ...full, in: "19:00", out: "21:00" } }))).toBe(2);
    expect(stayHours(facts({ group: "office", clock: { ...full, out: "19:00" } }))).toBe(0);
  });
  it("確認後加班單才核准:照單子補加班,只加不減;補休結清過的留一句核對", () => {
    const f = facts({ clock: { ...full, out: "19:05", otHours: 2 }, form: { pending: false } });
    expect(overtimePatch({ days: 1, ot_hours: 0, note: null }, f)).toEqual({ ot_hours: 2, note: null });
    expect(overtimePatch({ days: 1, ot_hours: 2, note: null }, f)).toBeNull();
    expect(overtimePatch({ days: 1, ot_hours: 3, note: null }, f)).toBeNull();
    expect(overtimePatch({ days: 0.5, ot_hours: 0, note: null }, f)).toEqual(null);
    expect(overtimePatch({ days: 1, ot_hours: 0, note: "下雨" }, { ...f, settled: 1 })!.note).toMatch(/^下雨；補休結清後/);
  });
  it("時數不上不下:要選;選了不在選項裡的不算數", () => {
    const f = facts({ clock: { ...full, out: "15:00", hours: 6, unsure: true } });
    expect(dayChoices(f)).toEqual([1, 0.5]);
    expect(confirmDay(f, { days: 0.5 })!.days).toBe(0.5);
    expect(confirmDay(f, { days: 0 })!.days).toBe(1);
    expect(dayChoices(facts({ clock: { ...full, hours: 2, unsure: true } }))).toEqual([0.5, 0]);
    expect(dayChoices(facts())).toEqual([]);
  });
  it("請整天假卻有打卡、補休已經結清的加班時數變了:寫進備註", () => {
    expect(confirmDay(facts({ leave: { name: "特休", all: true } }))!.note).toBe("特休（有打卡，請核對）");
    expect(confirmDay(facts({ settled: 2 }))!.note).toContain("補休結清後");
  });
  it("確認之後打卡又變了才要重看;多待沒算加班不算變", () => {
    expect(isStale({ days: 1, ot_hours: 0 }, facts())).toBe(false);
    expect(isStale({ days: 0.5, ot_hours: 0 }, facts())).toBe(true);
    expect(isStale({ days: 1, ot_hours: 0.5 }, facts({ clock: { ...full, out: "17:45" } }))).toBe(false);
    expect(isStale({ days: 1, ot_hours: 0 }, facts({ clock: { ...full, otHours: 2, out: "19:00" } }))).toBe(true);
  });
  it("補了回報 → 確認過的那天跟著打勾、拿掉提醒,其他備註留著;沒變就不動", () => {
    expect(reportedPatch({ days: 1, note: `下雨；${NOTE_REPORT_MISSING}`, reported: false }, true)).toEqual({ reported: true, note: "下雨" });
    expect(reportedPatch({ days: 1, note: null, reported: true }, false)).toEqual({ reported: false, note: NOTE_REPORT_MISSING });
    expect(reportedPatch({ days: 1, note: null, reported: true }, true)).toBeNull();
    expect(reportedPatch({ days: 0, note: "病假", reported: false }, true)).toBeNull();
  });
  it("提醒:沒打下班卡、沒排班、太早到、加班沒單子", () => {
    const day = { working: false, unscheduled: false, late: 0 };
    const open = facts({ clock: { in: "08:00", otHours: null, days: null, hours: null, unsure: false } });
    expect(rowTips(open, day)).toEqual(["還沒打下班卡"]);
    expect(rowTips(open, { ...day, working: true })).toEqual([]);
    expect(rowTips(facts({ clock: { ...full, in: "06:30", otHours: 2 } }), { ...day, unscheduled: true, late: 0 })).toEqual([
      "那天沒有排班",
      "7 點前就打卡",
      "沒有加班單，請問原因並請本人補單",
    ]);
  });
});

describe("出工核對:該來沒來、沒排班來上班", () => {
  // 2027-01-04 是週一
  const base = { today: "2027-01-06", nowMinutes: 10 * 60, group: "site" as const, since: "2027-01-01" };
  const weekday = (d: string) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
  it("連續幾個上班日沒來;放假日不算中斷;今天過了上班時間一小時才算", () => {
    const input = { ...base, planned: weekday, accounted: (d: string) => d === "2027-01-01" };
    expect(absentRun(input, "2027-01-06")).toBe(3);
    expect(absentRun({ ...input, nowMinutes: 8 * 60 + 30 }, "2027-01-06")).toBe(0);
    expect(absentRun(input, "2027-01-02")).toBe(0);
  });
  it("不知道那天該不該來(沒有班表的日薪人員)不算", () => {
    expect(absentRun({ ...base, planned: () => null, accounted: () => false }, "2027-01-05")).toBe(0);
  });
});

describe("補打卡放不放得進去", () => {
  const at = (hm: string, d = "2027-01-05") => `${d}T${hm}:00+08:00`;
  const ev = (event_type: string, hm: string): PunchLite => ({ event_type, at: at(hm), case_id: "a", place_id: null, label: "甲工地" });
  const now = Date.parse(at("09:00", "2027-01-06"));
  it("只漏下班:接在那張上班卡後面,地點跟著它", () => {
    expect(punchFits([ev("clock_in", "08:00")], { out: at("17:00") }, now)).toMatchObject({ ok: true, site: { case_id: "a" } });
    expect(punchFits([], { out: at("17:00") }, now)).toMatchObject({ ok: false });
    expect(punchFits([ev("clock_in", "08:00"), ev("clock_out", "17:30")], { out: at("17:00") }, now)).toMatchObject({ ok: false });
  });
  it("只漏上班:後面要有下班卡", () => {
    expect(punchFits([ev("clock_out", "17:00")], { in: at("08:00") }, now)).toMatchObject({ ok: true, site: { case_id: "a" } });
    expect(punchFits([], { in: at("08:00") }, now)).toMatchObject({ ok: false });
  });
  it("兩張都漏:時間要對、中間不能已經有卡、不能是未來", () => {
    expect(punchFits([], { in: at("08:00"), out: at("17:00") }, now)).toEqual({ ok: true, site: null });
    expect(punchFits([], { in: at("17:00"), out: at("08:00") }, now)).toMatchObject({ ok: false });
    expect(punchFits([ev("clock_in", "10:00")], { in: at("08:00"), out: at("17:00") }, now)).toMatchObject({ ok: false });
    expect(punchFits([], { in: at("08:00", "2027-01-06"), out: at("17:00", "2027-01-06") }, now)).toMatchObject({ ok: false, error: "時間還沒到" });
  });
});

describe("各案場工數", () => {
  const ev = (event_type: string, hm: string, case_id: string) => ({ event_type, at: `2027-01-05T${hm}:00+08:00`, case_id, label: case_id });
  it("照打卡時間分給每個工地,中午不算", () => {
    const m = siteMinutes([ev("clock_in", "08:00", "a"), ev("clock_in", "14:00", "b"), ev("clock_out", "17:00", "b")]);
    expect([...m]).toEqual([
      ["a", 300],
      ["b", 180],
    ]);
  });
  it("出勤照比例分;沒有打卡的平均分;合計不變", () => {
    const sites = [{ case_id: "a", label: "甲" }, { case_id: "b", label: "乙" }];
    const out = splitToSites(
      [
        { user_id: "u", work_date: "2027-01-05", days: 1, ot_hours: 0, sites },
        { user_id: "v", work_date: "2027-01-05", days: 1, ot_hours: 2, sites },
      ],
      new Map([["u|2027-01-05", new Map([["a", 360], ["b", 120]])]]),
    );
    expect(out.map((s) => [s.label, s.days, s.ot])).toEqual([
      ["甲", 1.25, 1],
      ["乙", 0.75, 1],
    ]);
  });
});

describe("會計改出勤:什麼時候要寫原因", () => {
  const was = { days: 1, ot_hours: 0, sites: [{ label: "甲" }], note: null, reported: true, ot_comp: null };
  it("改天數、加班、地點、回報、取消登記都要;只補備註不用,標曠職要", () => {
    expect(changesRecord(was, { ...was })).toBe(false);
    expect(changesRecord(was, { ...was, note: "下雨" })).toBe(false);
    expect(changesRecord(was, { ...was, note: "曠職" })).toBe(true);
    expect(changesRecord(was, { ...was, days: 0.5 })).toBe(true);
    expect(changesRecord(was, { ...was, days: null })).toBe(true);
    expect(changesRecord(was, { ...was, sites: [{ label: "乙" }] })).toBe(true);
    expect(changesRecord(was, { ...was, reported: false })).toBe(true);
    expect(changesRecord(was, { days: 1, ot_hours: 0, sites: was.sites, note: null })).toBe(false);
  });
  it("第一次登記:照打卡帶入的不用;跟打卡不一樣、什麼都沒有卻記有來的要;沒來不用", () => {
    expect(oddEntry({ days: 1, ot_hours: 0 }, facts())).toBeNull();
    expect(oddEntry({ days: 0.5, ot_hours: 0 }, facts())).toContain("照打卡是 1 天");
    expect(oddEntry({ days: 1, ot_hours: 0 }, facts({ clock: undefined, evidence: [] }))).toContain("沒有打卡");
    expect(oddEntry({ days: 1, ot_hours: 0 }, facts({ clock: undefined, evidence: [{ ...siteA, kinds: ["crew"] }] }))).toBeNull();
    expect(oddEntry({ days: 0, ot_hours: 0 }, facts({ clock: undefined, evidence: [] }))).toBeNull();
    expect(oddEntry({ days: 0, ot_hours: 0 }, facts())).toBe("有打上班卡，記成沒來");
    expect(oddEntry({ days: 0, ot_hours: 0 }, facts({ leave: { name: "病假", all: false } }))).toBeNull();
  });
});

describe("下包廠商", () => {
  const ok = { vendor: "大成水電", material: "PVC 管 2 吋 30 支", work: "3 樓給水配管" };
  it("哪一家、材料數量、做了什麼,缺一不可;材料要有數字,沒有材料寫「沒有」", () => {
    expect(subVendorError(ok)).toBeNull();
    expect(subVendorError({ ...ok, material: "沒有" })).toBeNull();
    expect(subVendorError({ ...ok, vendor: " " })).toContain("哪一家");
    expect(subVendorError({ ...ok, material: "PVC 管" })).toContain("數量");
    expect(subVendorError({ ...ok, material: "30" })).toContain("品名");
    expect(subVendorError({ ...ok, work: "配管" })).toContain("做了什麼");
    expect(subVendorsError([])).toBeNull();
  });
  it("整理:空白的整筆丟掉、亂傳的不收、最多 10 家", () => {
    expect(cleanSubVendors([{ vendor: " 甲 ", material: 3 }, {}, null, "x"])).toEqual([{ vendor: "甲", material: "", work: "" }]);
    expect(cleanSubVendors("x")).toEqual([]);
    expect(cleanSubVendors(Array.from({ length: 20 }, () => ok))).toHaveLength(10);
  });
});

describe("國定假日班表沒排、月結提醒", () => {
  const pay = [{ id: "1", user_id: "u", employment_type: "daily" as const, amount: 2000, effective_from: "2026-01-01", note: null, created_by: null, created_at: "2026-01-01T00:00:00Z" }];
  it("那一週有排班、假日沒排 → 不給假日工資;沒有班表照原本的給", () => {
    expect(offHolidaysOf(pay, {}, [], ["2027-01-01"])).toEqual(["2027-01-01"]);
    expect(offHolidaysOf(pay, {}, [], ["2027-01-01"], ["2027-01-01"])).toEqual([]);
  });
  it("打卡沒確認、補打卡、沒排班、待更正都列出來;都沒有就不多話", () => {
    const input = { today: "2027-02-05", monthEnd: "2027-01-31", slips: [], unpaid: [] };
    const none = { otLate: [], noShows: [], requests: [], undecided: [], todo: [], fixes: 0, unplanned: [] };
    expect(checkBeforeClose({ ...input, days: none }).warnings).toEqual(checkBeforeClose(input).warnings);
    const one = [{ name: "甲", dates: ["2027-01-04", "2027-01-05"] }];
    const { warnings } = checkBeforeClose({ ...input, days: { ...none, otLate: one, noShows: one, requests: one, undecided: one, todo: one, unplanned: one, fixes: 2 } });
    expect(warnings).toHaveLength(7);
    expect(warnings.filter((w) => w.includes("甲（1/4、1/5）"))).toHaveLength(6);
  });
});
