import { taipeiClock, taipeiDay } from "@/lib/attendance/punch";
import { todayLocalDate } from "@/lib/daily-log";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { loadLeavesBetween, type LeaveForm } from "@/lib/leaves/data";
import { attendanceNote, partText } from "@/lib/leaves/rules";
import { indexDayForms, loadFormsBetween, type OvertimeForm } from "@/lib/overtime/data";
import { formatHm } from "@/lib/overtime/form";
import {
  buildEvidence,
  isDayValue,
  isOnRoster,
  parseSites,
  reportStatuses,
  rosterGroupOf,
  summarizeClocks,
  toAttendanceSource,
  type AttendanceSite,
  type AttendanceSource,
  type ClockDay,
  type DayValue,
  type Evidence,
  type ReportStatus,
} from "@/lib/payroll/attendance-days";
import { evidenceSources, reportInput, type LogSourceRow, type PunchSourceRow, type ReportSourceRow } from "@/lib/payroll/attendance-sources";
import { isoWeekday } from "@/lib/payroll/holidays";
import { lateMinutes } from "@/lib/payroll/late";
import { isMonthClosed } from "@/lib/payroll/month-close-data";
import { weekMark } from "@/lib/payroll/new-pay";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { addDays, weekStartOf } from "@/lib/payroll/schedule";
import { loadPayrollSettings, type PayrollSettings } from "@/lib/payroll/settings";
import { loadPlanBook, loadPlanTodos, type ChangeTodo, type PlanTodo } from "@/lib/shift-plan/rows";
import { createServiceClient } from "@/lib/supabase/server";
import {
  absentRun,
  canConfirm,
  confirmDay,
  dayChoices,
  isStale,
  rowTips,
  siteMinutes,
  splitToSites,
  stayHours,
  type Checker,
  type CheckPerson,
  type DayFacts,
} from "./rules";

/**
 * 出工核對的讀取,全部 service role — 主任讀不到別人的假單、出勤登記、薪制。
 * **呼叫前頁面 / action 要先驗過「出工核對」權限**;回給畫面的只有看得到的人、而且不含假別與薪制。
 */

/** 往回看幾天:還沒確認的日子、該來沒來、例假上班。更早的月結前會列出來 */
export const LOOK_BACK_DAYS = 14;

export function isMissingDayCheck(e: { message: string; code?: string } | null | undefined): boolean {
  return e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "PGRST202" || e?.code === "42703";
}

/** 導覽列的紅色數字:等這個人處理的補打卡、班表、改班+還沒確認的人次。讀不到就當沒有 */
export async function loadDayCheckTodo(userId: string): Promise<number> {
  const { data, error } = await createServiceClient().rpc("day_check_todo", { p_uid: userId });
  if (error) {
    if (!isMissingDayCheck(error)) console.error("[day-check] 讀待辦失敗:", error.message);
    return 0;
  }
  const t = data as { requests?: number; days?: number; plans?: number; changes?: number } | null;
  return (t?.requests ?? 0) + (t?.days ?? 0) + (t?.plans ?? 0) + (t?.changes ?? 0);
}

/** 主任,或有人登記他是直屬主管(領班)→ 回報時要記下包廠商 */
export async function isCrewLead(actor: { id: string; role: string }): Promise<boolean> {
  if (actor.role === "site_supervisor") return true;
  const { data } = await createServiceClient().from("employees").select("id").eq("supervisor_id", actor.id).eq("is_active", true).limit(1);
  return (data ?? []).length > 0;
}

/** 員工名冊 → 誰歸誰確認 */
export async function loadCheckPeople(ids?: readonly string[]): Promise<CheckPerson[]> {
  const db = createServiceClient();
  let q = db.from("employees").select("id, full_name, role, supervisor_id").eq("is_active", true).order("full_name");
  if (ids) q = q.in("id", [...ids]);
  const { data, error } = await q;
  if (error) throw new Error("讀取員工名冊失敗：" + error.message);
  const supIds = [...new Set((data ?? []).map((e) => e.supervisor_id as string | null).filter((x): x is string => !!x))];
  const sups = new Map<string, string>();
  if (supIds.length > 0) {
    const res = await db.from("profiles").select("id, full_name").in("id", supIds).eq("is_active", true);
    if (res.error) throw new Error("讀取主管失敗：" + res.error.message);
    for (const s of res.data ?? []) sups.set(s.id as string, (s.full_name as string | null) ?? "—");
  }
  return (data ?? []).map((e) => {
    const sup = e.supervisor_id as string | null;
    const on = sup !== null && sup !== e.id && sups.has(sup);
    return {
      id: e.id as string,
      name: e.full_name as string,
      role: e.role as string,
      group: rosterGroupOf(e.role as string),
      supervisorId: on ? sup : null,
      supervisor: on ? sups.get(sup)! : null,
    };
  });
}

export type SavedDay = {
  days: DayValue;
  ot_hours: number;
  sites: AttendanceSite[];
  note: string | null;
  source: AttendanceSource;
  reported: boolean;
  ot_comp: boolean | null;
  updated_by: string | null;
};
/** fixed = 判不合格之後,本人改過了 */
export type DayReport = { id: string; case_id: string | null; note: string | null; passed: boolean | null; fixed: boolean };
export type PunchRequest = {
  id: string;
  user_id: string;
  work_date: string;
  place: string;
  in_at: string | null;
  out_at: string | null;
  reason: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  decided_note: string | null;
  created_at: string;
};
const key = (id: string, d: string) => `${id}|${d}`;
/** 判不合格那次寫入本身也會動 updated_at,隔幾秒以上的才是本人改的 */
const wasFixed = (r: { passed?: boolean | null; status: string; judged_at: string | null; updated_at: string }) =>
  r.passed === false && r.status === "pending" && r.judged_at !== null && Date.parse(r.updated_at) - Date.parse(r.judged_at) > 10_000;

const REQUEST_COLUMNS = "id, user_id, work_date, place_name, in_at, out_at, reason, status, decided_note, created_at, cases(name)";
type RequestRow = Omit<PunchRequest, "place"> & { place_name: string | null; cases: { name: string } | null };
const toRequest = ({ place_name, cases, ...r }: RequestRow): PunchRequest => ({ ...r, place: cases?.name ?? place_name ?? "—" });

/** 一段日期的打卡、回報、假單、加班單、出勤…,整理成一個人一天一份 */
async function loadFacts(from: string, to: string, settings: PayrollSettings, only?: readonly string[]) {
  const db = createServiceClient();
  const lo = `${addDays(from, -1)}T00:00:00+08:00`;
  const hi = `${addDays(to, 2)}T00:00:00+08:00`;
  const weekFrom = weekStartOf(from);
  const weekTo = addDays(weekStartOf(to), 6);
  const [punches, reports, logs, saved, leaves, forms, settled] = await Promise.all([
    fetchAllRows<PunchSourceRow & { id: string }>((a, b) => {
      let q = db
        .from("attendance_events")
        .select("id, user_id, case_id, place_name, event_type, created_at")
        .in("event_type", ["clock_in", "clock_out"])
        .gte("created_at", lo)
        .lt("created_at", hi);
      if (only) q = q.in("user_id", [...only]);
      return q.order("created_at").order("id").range(a, b);
    }),
    fetchAllRows<ReportSourceRow & { id: string; status: string; judged_at: string | null; updated_at: string }>((a, b) => {
      let q = db.from("field_reports").select("id, author_id, case_id, note, created_at, passed, status, judged_at, updated_at").gte("created_at", lo).lt("created_at", hi);
      if (only) q = q.in("author_id", [...only]);
      return q.order("created_at").order("id").range(a, b);
    }),
    fetchAllRows<LogSourceRow>((a, b) =>
      db
        .from("daily_logs")
        .select("id, case_id, supervisor_id, log_date, status, manpower")
        .gte("log_date", from)
        .lte("log_date", to)
        .neq("status", "draft")
        .order("log_date")
        .order("id")
        .range(a, b),
    ),
    fetchAllRows<Record<string, unknown>>((a, b) => {
      let q = db
        .from("attendance_days")
        .select("id, user_id, work_date, days, ot_hours, sites, note, source, reported, ot_comp, updated_by")
        .gte("work_date", weekFrom)
        .lte("work_date", weekTo);
      if (only) q = q.in("user_id", [...only]);
      return q.order("work_date").order("id").range(a, b);
    }),
    loadLeavesBetween(from, to),
    loadFormsBetween(from, to),
    only ? db.from("comp_payouts").select("user_id, lines").in("user_id", [...only]) : db.from("comp_payouts").select("user_id, lines").limit(1000),
  ]);
  const error = punches.error ?? reports.error ?? logs.error ?? saved.error;
  if (error) throw new Error("讀取出勤資料失敗：" + error.message);

  const caseIds = [
    ...new Set([...punches.data, ...reports.data, ...logs.data].map((r) => r.case_id).filter((x): x is string => !!x)),
  ];
  const names = new Map<string, string>();
  for (let i = 0; i < caseIds.length; i += 200) {
    const { data, error: e } = await db.from("cases").select("id, name").in("id", caseIds.slice(i, i + 200));
    if (e) throw new Error("讀取案件失敗：" + e.message);
    for (const c of data ?? []) names.set(c.id as string, c.name as string);
  }

  const src = { logs: logs.data, reports: reports.data, punches: punches.data };
  const evidence = buildEvidence(evidenceSources(src), (id) => names.get(id));
  const status = reportStatuses(reportInput(src), (id) => names.get(id));
  const dayForms = indexDayForms(forms);
  const approvedForms = Object.fromEntries(Object.entries(dayForms).filter(([, f]) => !f.pending));
  const settledHours = new Map<string, number>();
  for (const p of settled.data ?? []) {
    for (const l of (p.lines ?? []) as { date: string; hours: number }[]) settledHours.set(key(p.user_id as string, l.date), Number(l.hours) || 0);
  }
  const savedDays = new Map<string, SavedDay>();
  for (const r of saved.data) {
    const days = Number(r.days);
    if (!isDayValue(days)) continue;
    savedDays.set(key(r.user_id as string, r.work_date as string), {
      days,
      ot_hours: Number(r.ot_hours) || 0,
      sites: parseSites(r.sites),
      note: (r.note as string | null) ?? null,
      source: toAttendanceSource(r.source),
      reported: r.reported === true,
      ot_comp: (r.ot_comp as boolean | null) ?? null,
      updated_by: (r.updated_by as string | null) ?? null,
    });
  }
  const reportsByDay = new Map<string, DayReport[]>();
  for (const r of reports.data) {
    if (!r.author_id) continue;
    const k = key(r.author_id, taipeiDay(r.created_at));
    (reportsByDay.get(k) ?? reportsByDay.set(k, []).get(k)!).push({ id: r.id, case_id: r.case_id, note: r.note, passed: r.passed ?? null, fixed: wasFixed(r) });
  }
  const punchesByDay = new Map<string, PunchSourceRow[]>();
  for (const e of punches.data) {
    if (!e.user_id) continue;
    const k = key(e.user_id, taipeiDay(e.created_at));
    (punchesByDay.get(k) ?? punchesByDay.set(k, []).get(k)!).push(e);
  }
  const clocks = new Map<RosterKey, Record<string, ClockDay>>([
    ["site", summarizeClocks(punches.data, () => "site", approvedForms)],
    ["office", summarizeClocks(punches.data, () => "office", approvedForms)],
  ]);
  const leavesOn = (id: string, d: string) => leaves.filter((l) => l.applicant_id === id && l.from <= d && d <= l.to && (l.status === "approved" || l.status === "pending"));

  const factsOf = (p: Pick<CheckPerson, "id" | "group">, d: string): DayFacts => {
    const k = key(p.id, d);
    const approved = leavesOn(p.id, d).filter((l) => l.status === "approved");
    return {
      group: p.group,
      clock: clocks.get(p.group)![k],
      evidence: evidence[k] ?? [],
      reported: status[k]?.ok === true,
      form: dayForms[k],
      ...(approved.length > 0
        ? {
            leave: {
              name: [...new Set(approved.map((l) => attendanceNote(l.leave_type)))].join("、"),
              all: approved.some((l) => l.from !== l.to || l.part === "all"),
            },
          }
        : {}),
      ...(settledHours.has(k) ? { settled: settledHours.get(k) } : {}),
    };
  };
  return { from, to, settings, names, evidence, status, dayForms, forms, leaves, leavesOn, savedDays, reportsByDay, punchesByDay, factsOf };
}
type RosterKey = "site" | "office";
export type Facts = Awaited<ReturnType<typeof loadFacts>>;

/** 按確認時用:伺服器自己重算這幾個人那天該記什麼,不信畫面傳來的數字 */
export async function loadFactsFor(ids: readonly string[], date: string): Promise<Facts> {
  return loadFacts(date, date, await loadPayrollSettings(createServiceClient()), ids);
}

/* ---------------- 畫面 ---------------- */

export type RowState = "todo" | "stale" | "done" | "recorded" | "open";
export type RowView = {
  id: string;
  name: string;
  group: RosterKey;
  /** 08:01–17:03;沒有的那一張寫「—」 */
  clock: string;
  sites: { label: string; hint?: string }[];
  calc: { days: DayValue; ot: number } | null;
  choices: DayValue[];
  stay: number;
  tips: string[];
  reports: { id: string; site: string; text: string; passed: boolean | null; fixed: boolean }[];
  logs: string[];
  missing: string[];
  /** open = 還沒下班,不能確認;recorded = 會計已經登記了;stale = 確認後打卡又變了 */
  state: RowState;
  saved?: { days: DayValue; ot: number; by: string | null };
  /** 我可不可以確認這個人;不行的寫誰來確認 */
  mine: boolean;
  who: string;
};
export type AlertView =
  | { kind: "weekly" | "unscheduled"; id: string; name: string; date: string; clock: string }
  | { kind: "absent"; id: string; name: string; date: string; run: number };
export type RequestView = PunchRequest & { name: string };
export type DayCheckView = {
  date: string;
  today: string;
  locked: boolean;
  rows: RowView[];
  away: { id: string; name: string; text: string; pending: boolean }[];
  alerts: AlertView[];
  requests: RequestView[];
  /** 等我確認的班表、員工提出的改班 */
  plans: PlanTodo[];
  changes: ChangeTodo[];
  /** 往回 14 天裡還有人沒確認的日子 */
  waiting: { date: string; count: number }[];
};

const clockText = (c: ClockDay) => `${c.in ?? "—"} – ${c.out ?? "—"}`;
const shorten = (s: string) => (s.length > 60 ? `${s.slice(0, 60)}…` : s);

function checkerText(p: CheckPerson): string {
  if (p.supervisor) return `${p.supervisor}確認`;
  return p.group === "site" ? "工地主任確認" : "核定人或會計確認（還沒設定主管）";
}

export async function loadDayCheck(actor: Checker, date: string): Promise<DayCheckView> {
  const db = createServiceClient();
  const today = todayLocalDate();
  const settings = await loadPayrollSettings(db);
  const since = [addDays(today, -LOOK_BACK_DAYS), `${settings.new_pay.start_month}-01`].sort().at(-1)!;
  const from = since <= today ? since : today;
  const inWindow = date >= from && date <= today;
  const weekFrom = weekStartOf(from);
  const weekTo = addDays(weekStartOf(today), 6);

  const [all, win, own, locked, requestsRes, decisionsRes, scheduleRes, payRes, holidaysRes] = await Promise.all([
    loadCheckPeople(),
    loadFacts(from, today, settings),
    inWindow ? null : loadFacts(date, date, settings),
    isMonthClosed(db, date.slice(0, 7)),
    db.from("punch_requests").select(REQUEST_COLUMNS).eq("status", "pending").order("created_at").limit(200).returns<RequestRow[]>(),
    db.from("duty_decisions").select("user_id, work_date").gte("work_date", from).lte("work_date", today).limit(1000),
    loadPlanBook(db, from, today),
    db.from("employee_pay_profiles").select("user_id, employment_type, effective_from, created_at").limit(1000),
    db.from("holidays").select("holiday_date, is_workday").gte("holiday_date", weekFrom).lte("holiday_date", weekTo),
  ]);
  const error = requestsRes.error ?? decisionsRes.error ?? scheduleRes.error ?? payRes.error ?? holidaysRes.error;
  if (error) throw new Error("讀取出工核對失敗：" + error.message);

  const onList = all.filter((p) => isOnRoster(p, settings.roster));
  const people = actor.rollCall ? onList : onList.filter((p) => canConfirm(actor, p));
  const facts = own ?? win;

  const shifts = scheduleRes.book;
  const shownShifts = inWindow ? shifts : (await loadPlanBook(db, date, date)).book;
  const holidays = new Set((holidaysRes.data ?? []).filter((h) => !h.is_workday).map((h) => h.holiday_date as string));
  const makeup = new Set((holidaysRes.data ?? []).filter((h) => h.is_workday).map((h) => h.holiday_date as string));
  const isOff = (d: string) => holidays.has(d) || (isoWeekday(d) >= 6 && !makeup.has(d));
  const pay = (payRes.data ?? []) as Pick<PayProfile, "user_id" | "employment_type" | "effective_from" | "created_at">[];
  const typeOn = (id: string, d: string) => payProfileOn(pay.filter((r) => r.user_id === id), d)?.employment_type ?? null;
  const decided = new Set((decisionsRes.data ?? []).map((d) => key(d.user_id as string, d.work_date as string)));
  const pendingPunch = new Set((requestsRes.data ?? []).map((r) => key(r.user_id, r.work_date)));
  const names = new Map(all.map((p) => [p.id, p.name]));
  const nowMinutes = (() => {
    const [h, m] = taipeiClock(new Date()).split(":").map(Number);
    return h * 60 + m;
  })();

  /* 表格:這天有打卡、或出勤已經記了有來的人 */
  const confirmers = new Map<string, string>();
  const rows: RowView[] = [];
  const rowOf = (p: CheckPerson): RowView | null => {
    const k = key(p.id, date);
    const f = facts.factsOf(p, date);
    const saved = facts.savedDays.get(k);
    const came = saved && (saved.days > 0 || saved.ot_hours > 0);
    if (!f.clock && !came) return null;
    const calc = confirmDay(f);
    const working = date === today && f.clock !== undefined && f.clock.days === null;
    const daily = typeOn(p.id, date) === "daily";
    const unscheduled = shownShifts.off(p.id, date);
    const byChecker = saved?.source === "punch";
    const stale = byChecker && f.clock !== undefined && isStale(saved, f);
    const state: RowState = saved && saved.source !== "leave" && !stale ? (byChecker ? "done" : "recorded") : !calc ? "open" : stale ? "stale" : "todo";
    const caseName = (id: string | null) => (id ? (facts.names.get(id) ?? "已刪除的案件") : "—");
    if (saved?.updated_by) confirmers.set(saved.updated_by, "");
    return {
      id: p.id,
      name: p.name,
      group: p.group,
      clock: f.clock ? clockText(f.clock) : "沒有打卡",
      sites: f.evidence.length > 0 ? f.evidence.map((e: Evidence) => ({ label: e.label, ...(e.kinds.includes("clock") ? {} : { hint: "沒在這裡打卡" }) })) : (saved?.sites ?? []).map((s) => ({ label: s.label })),
      calc: calc ? { days: calc.days, ot: calc.ot_hours } : null,
      choices: dayChoices(f),
      stay: stayHours(f),
      tips: state === "recorded" ? [] : rowTips(f, { working, unscheduled, late: f.leave || (!daily && isOff(date)) ? 0 : lateMinutes(f.clock?.in, p.group) }),
      reports: (facts.reportsByDay.get(k) ?? []).map((r) => ({
        id: r.id,
        site: caseName(r.case_id),
        text: r.note?.trim() ? shorten(r.note.trim()) : "只有照片",
        passed: r.passed,
        fixed: r.fixed,
      })),
      logs: f.evidence.filter((e) => e.kinds.includes("log")).map((e) => e.label),
      missing: p.group === "site" ? (facts.status[k] as ReportStatus | undefined)?.missing ?? [] : [],
      state,
      ...(saved ? { saved: { days: saved.days, ot: saved.ot_hours, by: saved.updated_by } } : {}),
      mine: canConfirm(actor, p),
      who: p.id === actor.id ? "要請別人確認" : checkerText(p),
    };
  };
  for (const p of people) {
    const r = rowOf(p);
    if (r) rows.push(r);
  }
  if (confirmers.size > 0) {
    const { data } = await db.from("profiles").select("id, full_name").in("id", [...confirmers.keys()]);
    const by = new Map((data ?? []).map((x) => [x.id as string, (x.full_name as string | null) ?? "—"]));
    for (const r of rows) if (r.saved) r.saved.by = r.saved.by ? (by.get(r.saved.by) ?? null) : null;
  }

  /* 請假、加班:只寫有沒有,不寫假別與原因 */
  const visible = new Set(people.map((p) => p.id));
  const away: DayCheckView["away"] = [
    ...facts.leaves
      .filter((l) => visible.has(l.applicant_id) && l.from <= date && date <= l.to && (l.status === "approved" || l.status === "pending"))
      .map((l: LeaveForm) => ({
        id: l.id,
        name: names.get(l.applicant_id) ?? l.applicant,
        text: ["請假", partText(l)].filter(Boolean).join(" "),
        pending: l.status === "pending",
      })),
    ...facts.forms
      .filter((f) => visible.has(f.applicant_id) && (f.status === "approved" || f.status === "pending"))
      .flatMap((f: OvertimeForm) =>
        f.items
          .filter((i) => i.date === date)
          .map((i) => ({
            id: i.id,
            name: names.get(f.applicant_id) ?? f.applicant,
            text: `加班 ${formatHm(i.start)}–${formatHm(i.end)}`,
            pending: f.status === "pending",
          })),
      ),
  ];

  /* 要處理的:只列我可以確認的人 */
  const mine = people.filter((p) => canConfirm(actor, p));
  const alerts: AlertView[] = [];
  const waiting = new Map<string, number>();
  for (const p of mine) {
    const punched = (d: string) => win.punchesByDay.has(key(p.id, d));
    const saved = (d: string) => win.savedDays.get(key(p.id, d));
    const everPunched = [...Array(LOOK_BACK_DAYS + 1)].some((_, i) => punched(addDays(today, -i)));
    for (let d = from; d <= today; d = addDays(d, 1)) {
      const k = key(p.id, d);
      const clock = punched(d) ? win.factsOf(p, d).clock : undefined;
      if (clock?.in && !decided.has(k)) {
        const daily = typeOn(p.id, d) === "daily";
        const mark = typeOn(p.id, d)
          ? weekMark({
              date: d,
              daily,
              worked: (x) => punched(x) || (saved(x)?.days ?? 0) > 0,
              unscheduled: (x) => (saved(x)?.note ?? "").includes("沒排班"),
              holidays,
              makeupDays: makeup,
            })
          : null;
        if (mark === "weekly") alerts.push({ kind: "weekly", id: p.id, name: p.name, date: d, clock: clockText(clock) });
        else if (shifts.off(p.id, d)) alerts.push({ kind: "unscheduled", id: p.id, name: p.name, date: d, clock: clockText(clock) });
      }
      const s = saved(d);
      // 還沒確認的,和確認之後打卡或加班單又變了的
      if (clock?.out && (!s || s.source === "leave" || (s.source === "punch" && isStale(s, win.factsOf(p, d))))) waiting.set(d, (waiting.get(d) ?? 0) + 1);
    }
    if (inWindow) {
      const run = absentRun(
        {
          today,
          nowMinutes,
          group: p.group,
          since: from,
          planned: (d) =>
            shifts.has(p.id, d) ? true : shifts.off(p.id, d) ? false : typeOn(p.id, d) === "monthly" && everPunched ? !isOff(d) : null,
          accounted: (d) => {
            const k = key(p.id, d);
            return punched(d) || win.savedDays.has(k) || pendingPunch.has(k) || win.dayForms[k] !== undefined || win.leavesOn(p.id, d).length > 0;
          },
        },
        date,
      );
      if (run > 0) alerts.push({ kind: "absent", id: p.id, name: p.name, date, run });
    }
  }
  const mineIds = new Set(mine.map((p) => p.id));
  const todos = await loadPlanTodos(mine);

  return {
    date,
    today,
    locked,
    rows,
    away,
    alerts: alerts.sort((a, b) => a.date.localeCompare(b.date)),
    requests: (requestsRes.data ?? []).filter((r) => mineIds.has(r.user_id)).map((r) => ({ ...toRequest(r), name: names.get(r.user_id) ?? "—" })),
    ...todos,
    waiting: [...waiting].map(([d, count]) => ({ date: d, count })).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/* ---------------- 各案場工數 ---------------- */

export type SiteWorkView = { key: string; label: string; days: number; ot: number; people: { name: string; days: number; ot: number }[] };

export async function loadSiteWork(from: string, to: string): Promise<{ sites: SiteWorkView[]; days: number; ot: number }> {
  const db = createServiceClient();
  const [rows, punches, names] = await Promise.all([
    fetchAllRows<{ user_id: string; work_date: string; days: number; ot_hours: number; sites: unknown }>((a, b) =>
      db.from("attendance_days").select("id, user_id, work_date, days, ot_hours, sites").gte("work_date", from).lte("work_date", to).order("work_date").order("id").range(a, b),
    ),
    fetchAllRows<PunchSourceRow>((a, b) =>
      db
        .from("attendance_events")
        .select("id, user_id, case_id, place_name, event_type, created_at")
        .in("event_type", ["clock_in", "clock_out"])
        .gte("created_at", `${from}T00:00:00+08:00`)
        .lt("created_at", `${addDays(to, 1)}T00:00:00+08:00`)
        .order("created_at")
        .order("id")
        .range(a, b),
    ),
    db.from("employees").select("id, full_name"),
  ]);
  const error = rows.error ?? punches.error ?? names.error;
  if (error) throw new Error("讀取工數失敗：" + error.message);
  const byDay = new Map<string, { event_type: string; at: string; case_id: string | null; label: string }[]>();
  for (const e of punches.data) {
    if (!e.user_id) continue;
    const k = key(e.user_id, taipeiDay(e.created_at));
    (byDay.get(k) ?? byDay.set(k, []).get(k)!).push({ event_type: e.event_type, at: e.created_at, case_id: e.case_id, label: e.place_name ?? "" });
  }
  const nameOf = new Map((names.data ?? []).map((e) => [e.id as string, e.full_name as string]));
  const clean = rows.data.map((r) => ({ ...r, days: Number(r.days) || 0, ot_hours: Number(r.ot_hours) || 0, sites: parseSites(r.sites) }));
  const sites = splitToSites(clean, new Map([...byDay].map(([k, list]) => [k, siteMinutes(list)])));
  return {
    sites: sites.map((s) => ({
      key: s.key,
      label: s.label,
      days: s.days,
      ot: s.ot,
      people: [...s.people].map(([id, w]) => ({ name: nameOf.get(id) ?? "—", ...w })).sort((a, b) => b.days - a.days || b.ot - a.ot),
    })),
    days: clean.reduce((n, r) => n + r.days, 0),
    ot: clean.reduce((n, r) => n + r.ot_hours, 0),
  };
}

/* ---------------- 補打卡 ---------------- */

/** 本人最近送過的,新的在前 */
export async function loadMyPunchRequests(userId: string, limit = 5): Promise<PunchRequest[]> {
  const { data, error } = await createServiceClient()
    .from("punch_requests")
    .select(REQUEST_COLUMNS)
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit)
    .returns<RequestRow[]>();
  if (error) {
    if (!isMissingDayCheck(error)) console.error("[day-check] 讀補打卡失敗:", error.message);
    return [];
  }
  return (data ?? []).map(toRequest);
}
