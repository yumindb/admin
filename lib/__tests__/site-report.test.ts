import { describe, expect, it } from "vitest";
import type { PunchEvent } from "../attendance/punch";
import { reportStatuses } from "../payroll/attendance-days";
import { draftLogOf, reportedBy, siteDays, type LogRow, type ReportRow } from "../attendance/site-report";

const at = (tpe: string) => new Date(`${tpe.replace(" ", "T")}:00+08:00`).toISOString();
let n = 0;
const p = (type: "in" | "out", tpe: string, case_id: string | null, place_id: string | null = null): PunchEvent => ({
  id: String(++n),
  client_id: null,
  event_type: type === "in" ? "clock_in" : "clock_out",
  at: at(tpe),
  label: case_id ?? place_id ?? "路上",
  case_id,
  place_id,
});
const r = (case_id: string, tpe: string): ReportRow => ({ case_id, at: at(tpe) });
const l = (case_id: string, log_date: string, status = "submitted"): LogRow => ({ id: `${case_id}-${log_date}`, case_id, log_date, status });
const brief = (events: PunchEvent[], reports: ReportRow[] = [], logs: LogRow[] = []) =>
  siteDays(events, { reports, logs }).map((s) => `${s.day.slice(5)} ${s.case_id} ${s.left ? "離開" : "還在"} ${s.reported ?? "沒回報"}`);

describe("逐個工地、逐天看有沒有回報", () => {
  const day = [p("in", "2027-01-04 08:00", "A"), p("in", "2027-01-04 13:00", "B"), p("out", "2027-01-04 17:00", "B")];

  it("一天兩個工地各算各的", () => {
    expect(brief(day, [r("A", "2027-01-04 12:55")])).toEqual(["01-04 A 離開 report", "01-04 B 離開 沒回報"]);
    expect(brief(day.slice(0, 2))).toEqual(["01-04 A 離開 沒回報", "01-04 B 還在 沒回報"]);
  });

  it("昨天的回報不算今天的;別的工地的也不算", () => {
    expect(brief(day, [r("A", "2027-01-03 17:00"), r("C", "2027-01-04 12:00")])).toEqual([
      "01-04 A 離開 沒回報",
      "01-04 B 離開 沒回報",
    ]);
  });

  it("寫了那個工地當天的日誌就算;草稿不算、被退回的算", () => {
    expect(brief(day, [], [l("A", "2027-01-04"), l("B", "2027-01-04", "draft")])).toEqual([
      "01-04 A 離開 log",
      "01-04 B 離開 沒回報",
    ]);
    expect(reportedBy({ reports: [], logs: [l("A", "2027-01-04", "rejected")] }, "A", "2027-01-04")).toBe("log");
    expect(reportedBy({ reports: [], logs: [l("A", "2027-01-03")] }, "A", "2027-01-04")).toBeNull();
    expect(draftLogOf([l("B", "2027-01-04", "draft")], "B", "2027-01-04")?.id).toBe("B-2027-01-04");
    expect(draftLogOf([l("B", "2027-01-04")], "B", "2027-01-04")).toBeNull();
  });

  it("去了又回來同一個工地只算一筆", () => {
    const back = [p("in", "2027-01-04 08:00", "A"), p("in", "2027-01-04 10:00", "B"), p("in", "2027-01-04 14:00", "A")];
    expect(brief(back, [r("A", "2027-01-04 09:59")])).toEqual(["01-04 A 還在 report", "01-04 B 離開 沒回報"]);
  });

  it("固定地點、不在工地不用回報", () => {
    expect(brief([p("in", "2027-01-04 08:00", null, "office"), p("out", "2027-01-04 17:00", null)])).toEqual([]);
  });

  it("夜班:過了午夜才下班的回報算上班那天,不會算成第二天的", () => {
    const night = [p("in", "2027-01-04 20:00", "A"), p("out", "2027-01-05 04:00", "A")];
    expect(brief(night, [r("A", "2027-01-05 04:00")])).toEqual(["01-04 A 離開 report"]);
    // 那一則不會又算成第二天的:第二天再去同一個工地,要另外回報
    expect(brief([...night, p("in", "2027-01-05 13:00", "A")], [r("A", "2027-01-05 04:00")])).toEqual([
      "01-04 A 離開 report",
      "01-05 A 還在 沒回報",
    ]);
    // 第二天下午才送的不算那一班的
    expect(brief(night, [r("A", "2027-01-05 15:00")])).toEqual(["01-04 A 離開 沒回報"]);
  });

  it("夜班跑兩個工地,下班時一起回報:都算上班那天,不會變成第二天去過", () => {
    const night = [p("in", "2027-01-04 18:00", "A"), p("in", "2027-01-04 22:00", "B"), p("out", "2027-01-05 02:00", "B")];
    const both = [r("A", "2027-01-05 02:00"), r("B", "2027-01-05 02:01")];
    expect(brief(night, both)).toEqual(["01-04 A 離開 report", "01-04 B 離開 report"]);
    expect(brief([...night, p("in", "2027-01-05 13:00", "A")], both)[2]).toBe("01-05 A 還在 沒回報");
    const status = reportStatuses(
      {
        punches: night.map((e) => ({ user_id: "u", case_id: e.case_id, event_type: e.event_type, created_at: e.at })),
        reports: both.map((x) => ({ author_id: "u", case_id: x.case_id, note: "做完了", created_at: x.at })),
        logs: [],
      },
      (id) => id,
    );
    expect(status).toEqual({ "u|2027-01-04": { ok: true, missing: [] } });
  });

  it("忘了打上班卡、只打下班:那個工地一樣要回報", () => {
    expect(brief([p("out", "2027-01-04 17:00", "A")])).toEqual(["01-04 A 離開 沒回報"]);
  });

  it("昨天忘了打下班:昨天那個工地算離開了", () => {
    expect(brief([p("in", "2027-01-04 08:00", "A"), p("in", "2027-01-05 08:00", "A")], [r("A", "2027-01-05 17:00")])).toEqual([
      "01-04 A 離開 沒回報",
      "01-05 A 還在 report",
    ]);
  });
});
