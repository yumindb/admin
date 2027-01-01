import Link from "next/link";
import { requirePage } from "@/lib/perms/page";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { todayLocalDate } from "@/lib/daily-log";
import { LEAVE_TYPE_LABEL, fullDayLeaveDates } from "@/lib/leave";
import type { LeaveType } from "@/lib/types";
import { addDays, isIsoDate } from "@/lib/payroll/schedule";
import { isMonthKey, monthRange } from "@/lib/payroll/work-hours-data";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { hasPayrollAccess } from "@/lib/payroll/access";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { isMonthClosed } from "@/lib/payroll/month-close-data";
import {
  awolAlerts,
  buildEvidence,
  findMismatches,
  isDayValue,
  isOnMonthRoster,
  parseSites,
  payGroupOf,
  reportStatuses,
  rosterGroupOf,
  summarizeClocks,
  type AttendanceDay,
  type EvidenceSource,
  type LogCheck,
} from "@/lib/payroll/attendance-days";
import type { Holiday } from "@/lib/payroll/holidays";
import { NextStepHint } from "@/components/next-step-hint";
import { AttendanceBoard, type BoardPerson } from "./attendance-board";
import { links } from "@/lib/links";
import { loadPunchEnabled } from "@/lib/attendance/settings";
import { crewHalfOf, crewOf } from "@/lib/logs/crew";
import { indexDayForms, loadFormsBetween } from "@/lib/overtime/data";

export const dynamic = "force-dynamic";

type PayTypeRow = Pick<PayProfile, "user_id" | "employment_type" | "effective_from" | "created_at">;

type SearchParams = Promise<{ month?: string; date?: string; view?: string }>;

type AttendanceRow = {
  user_id: string;
  work_date: string;
  days: number;
  ot_hours: number;
  sites: unknown;
  note: string | null;
  source: string;
  reported?: boolean;
  ot_comp?: boolean | null;
};
const ROW_COLUMNS = "user_id, work_date, days, ot_hours, sites, note, source";

/**
 * 出勤登記(office_staff / owner):會計每天點名的那張表。
 * 每人每天 全天 / 半天 / 沒來、工地、加班小時、備註;月結的出勤天數與加班只看這裡。
 * 一次把整個月撈回來(~25 人 × 31 天),切日期 / 切總表都在前端,不用再打伺服器。
 */
export default async function AttendanceSheetPage({ searchParams }: { searchParams: SearchParams }) {
  const { actor } = await requirePage("/payroll/attendance");

  const sp = await searchParams;
  const today = todayLocalDate();
  const month = isMonthKey(sp.month) ? sp.month : isIsoDate(sp.date) ? sp.date.slice(0, 7) : today.slice(0, 7);
  const { from, to } = monthRange(month);
  const initialDate =
    isIsoDate(sp.date) && sp.date >= from && sp.date <= to
      ? sp.date
      : today >= from && today <= to
        ? today
        : today < from
          ? from
          : to;

  const supabase = await createClient();
  const fromIso = `${from}T00:00:00+08:00`;
  const toIsoEnd = `${addDays(to, 1)}T00:00:00+08:00`;
  // 打卡、回報多撈前後一天:夜班跨過月初、月底,才知道是哪一天的班
  const punchFrom = `${addDays(from, -1)}T00:00:00+08:00`;
  const punchTo = `${addDays(to, 2)}T00:00:00+08:00`;
  const canSeePay = await hasPayrollAccess(actor);
  const loadRows = (columns: string) =>
    fetchAllRows<AttendanceRow>((lo, hi) =>
      supabase
        .from("attendance_days")
        .select(columns)
        .gte("work_date", from)
        .lte("work_date", to)
        .order("work_date")
        .order("user_id")
        .range(lo, hi)
        .returns<AttendanceRow[]>(),
    );
  /** 回報合格、補休的欄位還沒建立的環境(migration-2.57 沒套):照舊讀,那兩樣不顯示 */
  const loadRowsWithNew = async () => {
    const res = await loadRows(`${ROW_COLUMNS}, reported, ot_comp`);
    return res.error ? { ...(await loadRows(ROW_COLUMNS)), hasNew: false } : { ...res, hasNew: true };
  };
  const [settings, monthLocked, employeesRes, profilesRes, rowsRes, casesRes, holidaysRes, leavesRes, logsRes, reportsRes, clocksRes, payRes, punchOn, prevRes, otForms] = await Promise.all([
    loadPayrollSettings(createServiceClient()),
    isMonthClosed(supabase, month),
    supabase.from("employees").select("id, full_name, role, is_active").order("full_name"),
    // 寫日誌、送回報的人不一定在員工名冊裡(例:核定人),名字另外查。
    // service role(上面已確認有「出勤登記」):單獨開通的主任自己讀不到別人的 profile
    createServiceClient().from("profiles").select("id, full_name"),
    loadRowsWithNew(),
    // 全部狀態都撈:工地下拉只給進行中 / 暫停的,但日誌可能掛在已結案的案件上,名稱要對得到
    supabase.from("cases").select("id, code, name, status").order("created_at", { ascending: false }).limit(500),
    supabase.from("holidays").select("holiday_date, name, is_workday").gte("holiday_date", addDays(from, -6)).lte("holiday_date", addDays(to, 6)),
    // service role(已確認有「出勤登記」):點名要知道誰請假,不用另外開「全部人的假單」
    createServiceClient()
      .from("leave_requests")
      .select("applicant_id, leave_type, start_at, end_at")
      .eq("status", "approved")
      .lt("start_at", toIsoEnd)
      .gt("end_at", fromIso),
    // ↓ 系統裡已經有的出勤線索(先帶好,會計按儲存才算):送出的施工日誌(含上工名單)、現場回報、GPS 打卡
    supabase
      .from("daily_logs")
      .select("id, case_id, supervisor_id, log_date, status, manpower")
      .gte("log_date", from)
      .lte("log_date", to)
      .neq("status", "draft")
      .order("log_date")
      .limit(1000),
    // 每天兩張以上的卡、下班又會回報,一個月會超過單次 1000 筆的上限 → 分頁撈完
    fetchAllRows<{ author_id: string | null; case_id: string | null; note: string | null; created_at: string }>((lo, hi) =>
      supabase
        .from("field_reports")
        .select("id, author_id, case_id, note, created_at")
        .gte("created_at", punchFrom)
        .lt("created_at", punchTo)
        .order("created_at")
        .order("id")
        .range(lo, hi),
    ),
    fetchAllRows<{ user_id: string | null; case_id: string | null; place_name: string | null; event_type: string; created_at: string }>(
      (lo, hi) =>
        supabase
          .from("attendance_events")
          .select("id, user_id, case_id, place_name, event_type, created_at")
          .in("event_type", ["clock_in", "clock_out"])
          .gte("created_at", punchFrom)
          .lt("created_at", punchTo)
          .order("created_at")
          .order("id")
          .range(lo, hi),
    ),
    // 只拿來分組(日薪 / 月薪),不撈金額;沒有薪資權限的人不查
    canSeePay
      ? supabase.from("employee_pay_profiles").select("user_id, employment_type, effective_from, created_at")
      : null,
    loadPunchEnabled(),
    // 上個月底的曠職:連續幾天要跨月看
    supabase
      .from("attendance_days")
      .select("user_id, work_date, days, note")
      .gte("work_date", addDays(from, -10))
      .lt("work_date", from)
      .limit(1000),
    // 加班單(service role;上面已確認有「出勤登記」)。讀不到不擋點名
    loadFormsBetween(from, to).catch((e: Error) => {
      console.error("[attendance] 讀加班單失敗:", e.message);
      return [];
    }),
  ]);

  const caseLabelById = new Map((casesRes.data ?? []).map((c) => [c.id as string, c.name as string]));
  const nameById = new Map(
    [...(profilesRes.data ?? []), ...(employeesRes.data ?? [])].map((p) => [p.id as string, p.full_name as string]),
  );
  const roleById = new Map((employeesRes.data ?? []).map((p) => [p.id as string, p.role as string]));
  const tpeDate = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });

  const inMonth = (r: { created_at: string }) => {
    const d = tpeDate(r.created_at);
    return d >= from && d <= to;
  };
  const monthReports = reportsRes.data.filter(inMonth);
  const monthClocks = clocksRes.data.filter(inMonth);

  const sources: EvidenceSource[] = [
    ...(logsRes.data ?? []).map((l) => ({
      user_id: (l.supervisor_id as string | null) ?? null,
      case_id: (l.case_id as string | null) ?? null,
      date: l.log_date as string,
      kind: "log" as const,
    })),
    ...monthReports.map((r) => ({
      user_id: (r.author_id as string | null) ?? null,
      case_id: (r.case_id as string | null) ?? null,
      date: tpeDate(r.created_at as string),
      kind: "report" as const,
    })),
    // 日誌「今日上工」名單上的每個人(主任本人上面已經算了)
    ...(logsRes.data ?? []).flatMap((l) =>
      crewOf(l.manpower).map((uid) => ({
        user_id: uid,
        case_id: (l.case_id as string | null) ?? null,
        date: l.log_date as string,
        kind: "crew" as const,
        half: crewHalfOf(l.manpower).includes(uid),
      })),
    ),
    ...monthClocks.filter((c) => c.event_type === "clock_in").map((c) => ({
      user_id: (c.user_id as string | null) ?? null,
      case_id: (c.case_id as string | null) ?? null,
      place: c.place_name,
      date: tpeDate(c.created_at as string),
      kind: "clock" as const,
    })),
  ];
  const evidence = buildEvidence(sources, (id) => caseLabelById.get(id));
  const dayForms = indexDayForms(otForms);
  // 打卡時間:上班卡 = 有來、下班卡 = 建議的加班小時(帶入時一起填,會計可改);有核准的加班單照單子上的時段算
  const clockDays = summarizeClocks(
    monthClocks.map((c) => ({
      user_id: (c.user_id as string | null) ?? null,
      event_type: c.event_type as string,
      created_at: c.created_at as string,
    })),
    (id) => rosterGroupOf(roleById.get(id) ?? "field_assistant"),
    Object.fromEntries(Object.entries(dayForms).filter(([, f]) => !f.pending)),
  );

  // 打卡跟主任的上工名單對不起來的人(排最上面);打卡功能關掉就不比
  const mismatches = punchOn
    ? findMismatches({
        crews: (logsRes.data ?? []).flatMap((l) => {
          const label = l.case_id ? caseLabelById.get(l.case_id as string) : undefined;
          if (!label) return [];
          return [
            {
              date: l.log_date as string,
              case_id: l.case_id as string,
              label,
              author: (l.supervisor_id as string | null) ?? null,
              crew: crewOf(l.manpower),
            },
          ];
        }),
        punches: monthClocks
          .filter((c) => c.event_type === "clock_in")
          .map((c) => ({ user_id: c.user_id, case_id: c.case_id, date: tpeDate(c.created_at) })),
        accounts: new Set((profilesRes.data ?? []).map((p) => p.id as string)),
        fullDayLeaves: new Set(
          (leavesRes.data ?? []).flatMap((l) =>
            fullDayLeaveDates(l.start_at as string, l.end_at as string).map((d) => `${l.applicant_id as string}|${d}`),
          ),
        ),
      })
    : {};

  // 每天有哪些施工日誌(日誌上的出工人數 vs 點名在那個工地的人數)
  const logChecks: Record<string, LogCheck[]> = {};
  for (const l of logsRes.data ?? []) {
    const caseId = l.case_id as string | null;
    const label = caseId ? caseLabelById.get(caseId) : undefined;
    if (!caseId || !label) continue;
    const mp = (l.manpower ?? {}) as { today_total?: unknown; no_work?: unknown };
    const head = Number(mp.today_total);
    (logChecks[l.log_date as string] ??= []).push({
      log_id: l.id as string,
      case_id: caseId,
      label,
      supervisor: l.supervisor_id ? (nameById.get(l.supervisor_id as string) ?? null) : null,
      headcount: mp.today_total !== undefined && mp.today_total !== null && Number.isFinite(head) ? head : null,
      noWork: mp.no_work === true,
    });
  }

  // 看得到薪制的人照那個月最後一天生效的薪制分組;其他人(或查不到時)照職務分
  const payRows = payRes && !payRes.error ? (payRes.data as PayTypeRow[]) : null;
  const groupOf = (id: string, role: string) =>
    payRows ? payGroupOf(payProfileOn(payRows.filter((r) => r.user_id === id), to)?.employment_type) : rosterGroupOf(role);

  // 2027-01 新制:日薪人員的回報合格、月薪人員的加班換補休。都看那個薪資月份,以前的月份不顯示
  const newPay = rowsRes.hasNew && month >= settings.new_pay.start_month;
  const reportStatus = newPay
    ? reportStatuses(
        {
          punches: clocksRes.data,
          reports: reportsRes.data,
          logs: (logsRes.data ?? []).map((l) => ({
            id: l.id as string,
            case_id: (l.case_id as string | null) ?? null,
            supervisor_id: (l.supervisor_id as string | null) ?? null,
            log_date: l.log_date as string,
            status: l.status as string,
            crew: crewOf(l.manpower),
          })),
        },
        (id) => caseLabelById.get(id),
      )
    : {};

  const tableMissing = !!(rowsRes.error || employeesRes.error);

  // 離職的員工:這個月點過名才列(月中離職的人,前面的出勤要看得到、改得到)
  const recordedIds = new Set(rowsRes.data.map((r) => r.user_id));
  const people: BoardPerson[] = (employeesRes.data ?? [])
    .filter((p) => p.is_active !== false || recordedIds.has(p.id as string))
    .map((p) => {
      const isActive = p.is_active !== false;
      return {
        id: p.id as string,
        name: p.full_name as string,
        role: p.role as string,
        group: groupOf(p.id as string, p.role as string),
        onRoster: isOnMonthRoster({ id: p.id as string, role: p.role as string, isActive }, settings.roster, recordedIds.has(p.id as string)),
        inactive: !isActive,
      };
    });

  const rows: AttendanceDay[] = rowsRes.data
    .filter((r) => isDayValue(Number(r.days)))
    .map((r) => ({
      user_id: r.user_id,
      work_date: r.work_date,
      days: Number(r.days) as 0 | 0.5 | 1,
      ot_hours: Number(r.ot_hours) || 0,
      sites: parseSites(r.sites),
      note: r.note,
      source: r.source === "log" || r.source === "leave" ? r.source : "manual",
      reported: r.reported === true,
      ot_comp: r.ot_comp ?? null,
    }));

  // 上個月最後幾天:月初那一週算第幾天上班要用
  const before = Object.fromEntries(
    (prevRes.data ?? []).map((r) => [`${r.user_id as string}|${r.work_date as string}`, { days: Number(r.days) || 0, note: (r.note as string | null) ?? null }]),
  );

  const awol = awolAlerts([...((prevRes.data ?? []) as typeof rows), ...rows], month).map((a) => ({
    ...a,
    name: nameById.get(a.user_id) ?? "—",
  }));

  // 核准的假:攤成「人|日期 → 假別」給點名時提示(只是提示,不會自動記)
  const leaveMarks: Record<string, string> = {};
  for (const l of leavesRes.data ?? []) {
    const start = new Date(l.start_at as string).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
    // end_at 是結束時間點(不含),往前一毫秒取最後一天
    const end = new Date(new Date(l.end_at as string).getTime() - 1).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
    for (let d = start < from ? from : start; d <= end && d <= to; d = addDays(d, 1)) {
      leaveMarks[`${l.applicant_id as string}|${d}`] = LEAVE_TYPE_LABEL[l.leave_type as LeaveType] ?? "請假";
    }
  }

  return (
    <div className="mx-auto max-w-7xl">
      {tableMissing && (
        <NextStepHint tone="warning" title="出勤登記的資料表還沒建立" className="mb-5">
          資料庫還沒更新，現在看得到畫面但存不進去。先跟系統管理員說一聲。
        </NextStepHint>
      )}

      {monthLocked && (
        <NextStepHint tone="muted" title={`${Number(month.slice(5))} 月的薪資已經結算鎖定`} className="mb-5">
          這個月的出勤只能看、不能改。發現記錯了，請有薪資權限的人到{" "}
          <Link href={links.payrollClose(month)} className="text-primary underline underline-offset-4 hover:text-accent">月結頁</Link>
          {" "}重新開啟，改完再結一次。
        </NextStepHint>
      )}

      {awol.length > 0 && (
        <NextStepHint tone="warning" title="曠職提醒" className="mb-5">
          {awol.map((a) => (
            <span key={a.user_id} className="block">
              {a.name} {a.reason === "streak" ? "連續" : "這個月"}曠職 {a.dates.length} 天（
              {a.dates.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`).join("、")}）
            </span>
          ))}
        </NextStepHint>
      )}

      <AttendanceBoard
        key={month}
        month={month}
        from={from}
        to={to}
        today={today}
        initialDate={initialDate}
        initialView={sp.view === "month" ? "month" : "day"}
        people={people}
        rows={rows}
        cases={(casesRes.data ?? [])
          .filter((c) => c.status === "active" || c.status === "paused")
          .map((c) => ({ id: c.id as string, label: c.name as string, code: (c.code as string | null) ?? null }))}
        evidence={evidence}
        clockDays={clockDays}
        dayForms={dayForms}
        logChecks={logChecks}
        mismatches={mismatches}
        holidays={(holidaysRes.data ?? []) as Holiday[]}
        leaveMarks={leaveMarks}
        roster={settings.roster}
        newPay={newPay ? { otPayable: settings.new_pay.monthly_ot_payable } : null}
        reportStatus={reportStatus}
        before={before}
        readOnly={tableMissing || monthLocked}
      />
    </div>
  );
}
