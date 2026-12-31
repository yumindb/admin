import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { STAGE_FOR_ROLE } from "@/lib/approvals/stages";
import { requirePage } from "@/lib/perms/page";
import { loadStaffDirectory } from "@/lib/staff-directory";
import { formatDateTW, startOfMonthTaipei, startOfTodayTaipei } from "@/lib/datetime";
import {
  COUNTED_LOG_STATUS_LIST,
  computeCaseProgress,
  daysSince,
  isCaseBehind,
  plannedDaysBetween,
  primaryProgressPct,
  type CaseStats,
} from "@/lib/case-progress";
import { normalizeLogPhotos } from "@/lib/daily-log";
import { loadAlertThresholds } from "@/lib/alerts/settings";
import { loadOnLeave, missingToday } from "@/lib/alerts/on-leave";
import { groupRejectedBySupervisor } from "@/lib/alerts/rejected-groups";
import { MAX_DISMISS_AT_ONCE } from "@/lib/dashboard-dismiss";
import { loadPunchEnabled } from "@/lib/attendance/settings";
import { AlertsSection, type AlertItem } from "./alerts-section";
import type {
  Case,
  CaseWorkItem,
  DailyLog,
  DailyLogUnsignedItem,
  DailyLogWorkItem,
} from "@/lib/types";
import { links } from "@/lib/links";

export const dynamic = "force-dynamic";

/**
 * 儀表板 — 核定人與辦公室助理的首頁。
 *
 * Phil 早上車上滑手機要看「全公司紅綠燈」,不是又一份待辦清單。
 * 四張卡:
 *   1. 待核定:數量 + 等最久 N 天 + CTA
 *   2. 進度落後:N 個案場 (< 30% 且開工 > 60 天) + 列名
 *   3. 今日未打卡:有 active 案件的主任今天沒打卡 (anti-join attendance)
 *   4. 合約外 + 未簽約金額:全公司累計
 */
export default async function DashboardPage() {
  const { actor, perms, opens } = await requirePage("/dashboard");
  // 自己有關卡的(核定人、辦公室助理)看自己那一關;單獨開通的其他角色看全部還在簽的
  const stage = perms.has("mod.approvals") ? STAGE_FOR_ROLE[actor.role] : undefined;

  const supabase = await createClient();
  const now = Date.now();
  // 台灣時間今天 0 點(setHours(0,0,0,0) 在 Vercel 上是台灣早上 8 點 —
  // 8 點前打卡的主任會被列成「今天還沒打卡」)
  const todayStart = startOfTodayTaipei();
  const tomorrowStart = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000);

  // 打卡功能關掉時,「今日未打卡主任」那張卡與它的查詢都不要(跟 layout 共用同一次查詢)
  const punchOn = await loadPunchEnabled();

  // 互不相依的 query 並行
  const [
    pendingApprovals,
    activeCases,
    todaysAttendance,
    activeSupervisors,
    onLeave,
    limits,
  ] = await Promise.all([
    // 1) 待核定 (owner 才有意義;office_staff 看自己的待審 audit stage)
    (() => {
      const q = supabase
        .from("daily_logs")
        .select("id, submitted_at, case_id, cases(code, name)")
        .eq("status", "submitted");
      return (stage ? q.eq("current_stage", stage) : q).order("submitted_at", { ascending: true });
    })(),
    // 2) 進度落後 + 到期提醒計算需要 cases + 工項 + 日誌
    supabase
      .from("cases")
      .select("id, code, name, started_at, expected_end, status")
      .in("status", ["active", "paused"])
      .order("created_at", { ascending: false })
      .limit(200),
    // 3) 今日所有打卡事件(只看 site_supervisor 跟 field_assistant 的)
    punchOn
      ? supabase
          .from("attendance_events")
          .select("user_id, created_at")
          .gte("created_at", todayStart.toISOString())
      : Promise.resolve({ data: [] }),
    // 4) 所有 active site_supervisor 給 anti-join 用
    punchOn ? loadStaffDirectory({ roles: ["site_supervisor"], activeOnly: true }) : Promise.resolve([]),
    // 今天請假(已核准)的人不算「未打卡」
    punchOn
      ? loadOnLeave(supabase, todayStart.toISOString(), tomorrowStart.toISOString())
      : Promise.resolve(new Map() as Awaited<ReturnType<typeof loadOnLeave>>),
    loadAlertThresholds(supabase),
  ]);

  // 1. 待核定統計
  const pendingList = (pendingApprovals.data ?? []) as unknown as Array<{
    id: string;
    submitted_at: string | null;
    case_id: string | null;
    cases: { code: string | null; name: string } | null;
  }>;
  const pendingCount = pendingList.length;
  const oldestPendingDays = (() => {
    const oldest = pendingList[0];
    if (!oldest?.submitted_at) return null;
    const ms = now - new Date(oldest.submitted_at).getTime();
    return Math.floor(ms / (24 * 60 * 60 * 1000));
  })();

  // 2. 進度落後 — 需要算每個 case 的 progressPct + startedDaysAgo
  // 為了不撈 200 個案件的所有日誌(會慢),只撈 active 案件 + 已過 60 天的
  const cases = (activeCases.data ?? []) as Pick<
    Case,
    "id" | "code" | "name" | "started_at" | "expected_end" | "status"
  >[];

  // 到期提醒:預計完工日(expected_end)已過 = 逾期;N 天內到 = 即將到期。天數在提醒設定。
  // 用台北時區的日期字串比對(expected_end 是 date 欄位,避免 UTC 差 8 小時的邊界)
  const todayKey = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
  const dueSoonKey = new Date(now + limits.due_soon_days * 24 * 60 * 60 * 1000).toLocaleDateString("en-CA", {
    timeZone: "Asia/Taipei",
  });
  const overdueCases = cases.filter((c) => c.expected_end && c.expected_end < todayKey);
  const dueSoonCases = cases.filter(
    (c) => c.expected_end && c.expected_end >= todayKey && c.expected_end <= dueSoonKey,
  );
  // 落後判斷要比對「照工期該有的進度」,所以開工日 + 預定完工日都要有。
  // 工期還沒走過落後門檻的案件不可能落後那麼多,先用日期篩掉,
  // 免得為了算進度去撈一堆案件的工項與日誌。
  const candidateCases = cases.filter((c) => {
    const planned = plannedDaysBetween(c.started_at, c.expected_end);
    const elapsed = daysSince(c.started_at);
    if (planned === null || elapsed === null) return false;
    return elapsed / planned > limits.behind_gap_pp / 100;
  });

  const behindCases: { id: string; code: string | null; name: string; pct: number }[] = [];
  if (candidateCases.length > 0) {
    const oldCaseIds = candidateCases.map((c) => c.id);
    // fetchAllRows:真實標單案 1200+ 工項會超 PostgREST 1000 筆上限
    const [{ data: workItems }, { data: logs }] = await Promise.all([
      fetchAllRows((from, to) =>
        supabase
          .from("case_work_items")
          .select("id, case_id, item_type, quantity, total_price, skipped")
          .in("case_id", oldCaseIds)
          .order("id", { ascending: true })
          .range(from, to),
      ),
      fetchAllRows((from, to) =>
        supabase
          .from("daily_logs")
          .select("id, case_id, status, work_items, log_date")
          .in("case_id", oldCaseIds)
          .in("status", COUNTED_LOG_STATUS_LIST)
          .order("id", { ascending: true })
          .range(from, to),
      ),
    ]);
    const items = (workItems ?? []) as Pick<
      CaseWorkItem,
      "id" | "case_id" | "item_type" | "quantity" | "total_price" | "skipped"
    >[];
    const allLogs = (logs ?? []) as Pick<
      DailyLog,
      "case_id" | "status" | "work_items" | "log_date"
    >[];
    const progressByCase = computeCaseProgress(items, allLogs);

    for (const c of candidateCases) {
      const p = progressByCase.get(c.id);
      const progressPct = primaryProgressPct(p);
      const stats: CaseStats = {
        itemCount: 0,
        logCount: 0,
        progressPct,
        itemProgressPct: p?.itemPct ?? null,
        extraCount: 0,
        unsignedCount: 0,
        photos: [],
        photoTotal: 0,
        startedDaysAgo: daysSince(c.started_at),
        plannedDays: plannedDaysBetween(c.started_at, c.expected_end),
      };
      if (isCaseBehind(stats, limits.behind_gap_pp) && progressPct !== null) {
        behindCases.push({
          id: c.id,
          code: c.code,
          name: c.name,
          pct: progressPct,
        });
      }
    }
  }
  behindCases.sort((a, b) => a.pct - b.pct);

  // 3. 今日未打卡主任 = active supervisors − today 打卡過的 − 今天請假的
  const supervisors = activeSupervisors.map((p) => ({ id: p.id, full_name: p.name, role: p.role as string }));
  const clockedInToday = new Set(
    (todaysAttendance.data ?? []).map((e) => e.user_id as string),
  );
  const missingClockIn = missingToday(supervisors, clockedInToday, onLeave);
  const supervisorsOnLeave = supervisors.filter(
    (s) => onLeave.has(s.id) && !clockedInToday.has(s.id),
  );

  // 4. 本月新增合約外 + 未簽約金額(更 actionable — 累計沒辦法看出趨勢)
  const monthStartIso = startOfMonthTaipei().toISOString();

  const [{ data: contracts }, { data: unsignedItems }] = await Promise.all([
    supabase
      .from("extra_contracts")
      .select("bundle_price, id, case_id, created_at")
      .gte("created_at", monthStartIso),
    supabase
      .from("case_work_items")
      .select("id, case_id, item_type, quantity, unit_price, created_at")
      .eq("item_type", "unsigned")
      .gte("created_at", monthStartIso),
  ]);

  let contractSum = 0;
  for (const c of contracts ?? []) {
    if (c.bundle_price !== null && c.bundle_price !== undefined) {
      contractSum += Number(c.bundle_price);
    }
  }
  let unsignedSum = 0;
  for (const u of unsignedItems ?? []) {
    const qty = (u.quantity as number | null) ?? 0;
    const price = (u.unit_price as number | null) ?? 0;
    unsignedSum += qty * price;
  }
  const monthExtraSum = contractSum + unsignedSum;

  // 5.「需要你出手」異常偵測 — Phil 視角:不是每件都要簽,是要看「卡住的」
  //   - 退回後超過 N 天還沒重送的日誌(supervisor 卡住沒處理)
  //   - active 案件超過 N 天沒新日誌(可能停工 / 沒人管)
  const rejectedBefore = new Date(now - limits.rejected_days * 24 * 60 * 60 * 1000);

  const [{ data: stuckRejected }, { data: recentLogsByCase }] = await Promise.all([
    supabase
      .from("daily_logs")
      .select(
        "id, case_id, supervisor_id, log_date, updated_at, cases(name, code), profiles!daily_logs_supervisor_id_fkey(full_name)",
      )
      .eq("status", "rejected")
      .lte("updated_at", rejectedBefore.toISOString())
      .order("updated_at", { ascending: true })
      .limit(MAX_DISMISS_AT_ONCE),
    // 抓所有 active 案件最近的日誌 — 之後用 client-side 算「最後一筆距今幾天」
    cases.length > 0
      ? fetchAllRows((from, to) =>
          supabase
            .from("daily_logs")
            .select("id, case_id, log_date")
            .in(
              "case_id",
              cases.filter((c) => c.status === "active").map((c) => c.id),
            )
            .order("log_date", { ascending: false })
            .order("id", { ascending: true })
            .range(from, to),
        )
      : Promise.resolve({ data: [] }),
  ]);

  const lastLogDateByCase = new Map<string, string>();
  for (const r of (recentLogsByCase ?? []) as Array<{
    case_id: string;
    log_date: string;
  }>) {
    if (!lastLogDateByCase.has(r.case_id)) {
      lastLogDateByCase.set(r.case_id, r.log_date);
    }
  }
  const staleCases: Array<{
    id: string;
    code: string | null;
    name: string;
    daysSinceLog: number;
  }> = [];
  for (const c of cases) {
    if (c.status !== "active") continue;
    const last = lastLogDateByCase.get(c.id);
    let daysSinceLog: number;
    if (!last) {
      // 從未填過日誌:從開工日起算
      if (!c.started_at) continue;
      daysSinceLog = Math.floor(
        (now - new Date(c.started_at).getTime()) / (24 * 60 * 60 * 1000),
      );
    } else {
      daysSinceLog = Math.floor(
        (now - new Date(last).getTime()) / (24 * 60 * 60 * 1000),
      );
    }
    if (daysSinceLog >= limits.stale_case_days) {
      staleCases.push({
        id: c.id,
        code: c.code,
        name: c.name,
        daysSinceLog,
      });
    }
  }
  staleCases.sort((a, b) => b.daysSinceLog - a.daysSinceLog);

  // 「先不理」中的警示(migration-2.30)。migration 未跑 → 查詢出錯就當作沒有,
  // 儀表板照常顯示全部,不因此壞掉。
  const { data: dismissRows } = await supabase
    .from("dashboard_dismissals")
    .select("alert_kind, target_id, dismissed_until")
    .eq("profile_id", actor.id)
    .gt("dismissed_until", new Date().toISOString());
  const dismissedKeys = new Set(
    ((dismissRows ?? []) as Array<{ alert_kind: string; target_id: string }>).map(
      (d) => `${d.alert_kind}:${d.target_id}`,
    ),
  );

  const stuckLogs = (
    (stuckRejected ?? []) as unknown as Array<{
      id: string;
      supervisor_id: string;
      log_date: string;
      updated_at: string;
      cases: { name: string; code: string | null } | null;
      profiles: { full_name: string } | null;
    }>
  ).map((r) => ({
    id: r.id,
    supervisorId: r.supervisor_id,
    supervisorName: r.profiles?.full_name ?? "主任",
    caseTitle: `${r.cases?.code ? `${r.cases.code}｜` : ""}${r.cases?.name ?? "（已刪除）"}`,
    logDate: r.log_date,
    days: Math.floor((now - new Date(r.updated_at).getTime()) / (24 * 60 * 60 * 1000)),
  }));
  const shownRejected = stuckLogs.filter((l) => !dismissedKeys.has(`rejected:${l.id}`));
  const staleList = staleCases.slice(0, 10);
  const shownStale = staleList.filter((c) => !dismissedKeys.has(`stale:${c.id}`));

  const visibleAlerts: AlertItem[] = [];
  for (const g of groupRejectedBySupervisor(shownRejected)) {
    const [first] = g.logs;
    if (g.logs.length === 1) {
      visibleAlerts.push({
        kind: "rejected",
        targetIds: [first.id],
        title: first.caseTitle,
        detail: `${g.supervisorName} 的 ${formatDateTW(first.logDate)} 日誌已退回 ${first.days} 天，尚未重送`,
        href: links.log(first.id),
      });
      continue;
    }
    visibleAlerts.push({
      kind: "rejected",
      targetIds: g.logs.map((l) => l.id),
      title: `${g.supervisorName}：${g.logs.length} 份日誌退回後還沒重送`,
      detail: `最久的已經退回 ${g.maxDays} 天`,
      items: g.logs.map((l) => ({
        id: l.id,
        title: l.caseTitle,
        detail: `${formatDateTW(l.logDate)}・退回 ${l.days} 天`,
        href: links.log(l.id),
      })),
    });
  }
  for (const c of shownStale) {
    visibleAlerts.push({
      kind: "stale",
      targetIds: [c.id],
      title: `${c.code ?? ""}${c.code ? "｜" : ""}${c.name}`,
      detail: `已 ${c.daysSinceLog} 天沒有新日誌`,
      href: links.case(c.id),
    });
  }
  // 只算「還在清單裡但被收起來」的,避免顯示早已解決的殘留筆數。退件照合起來的列數算
  const dismissedCount =
    groupRejectedBySupervisor(stuckLogs.filter((l) => dismissedKeys.has(`rejected:${l.id}`))).length +
    (staleList.length - shownStale.length);

  const title = stage === "approve" ? "待核定" : stage === "audit" ? "待審核" : "簽核中";
  /** 那一頁沒有開給這個人的話,卡片只看數字、不放連結 */
  const cta = (href: string, label: string) =>
    opens(href.split("?")[0]) ? { href, label } : undefined;
  const pendingOverdue =
    oldestPendingDays !== null && oldestPendingDays >= limits.pending_days;

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">
          {actor.role === "office_staff" ? "辦公室儀表板" : "儀表板"}
        </h1>
        <p className="mt-1.5 text-base text-muted-foreground">
          全公司今天的紅綠燈，有紅燈再點進去處理
        </p>
      </div>

      {/* 「需要你出手」異常 banner — Phil 視角:不是每件都要簽,而是要看
          「真正卡住的」。退回後沒重送 + 案件太久沒日誌 兩種訊號合併。
          每項可「先不理」(per-user、過幾天自動再提醒,見 alerts-section.tsx)。 */}
      <AlertsSection alerts={visibleAlerts} dismissedCount={dismissedCount} snoozeDays={limits.snooze_days} />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* 卡 1：待核定 / 待審 */}
        <DashCard
          tone={pendingCount > 0 ? (pendingOverdue ? "red" : "amber") : "green"}
          title={title}
          value={pendingCount.toString()}
          unit="份"
          hint={
            pendingCount === 0
              ? "全部簽完，辛苦了"
              : pendingOverdue
                ? `最久等了 ${oldestPendingDays} 天，該處理了`
                : oldestPendingDays !== null && oldestPendingDays >= 1
                  ? `最久等了 ${oldestPendingDays} 天`
                  : "今天剛送出的"
          }
          cta={pendingCount > 0 && stage ? cta("/approvals", "跳去簽") : undefined}
        />

        {/* 卡 2：進度落後 */}
        <DashCard
          tone={behindCases.length > 0 ? "red" : "green"}
          title="進度落後案場"
          value={behindCases.length.toString()}
          unit="個"
          hint={
            behindCases.length === 0
              ? "沒有進度落後的案場"
              : `比工期該有的進度落後 ${limits.behind_gap_pp} 個百分點以上：${behindCases
                  .slice(0, 3)
                  .map((c) => `${c.code ?? ""}${c.code ? "｜" : ""}${c.name}（${c.pct}%）`)
                  .join("、")}${behindCases.length > 3 ? "…" : ""}`
          }
          cta={
            behindCases.length > 0
              ? cta("/cases?filter=behind", "查看案件")
              : undefined
          }
        />

        {/* 卡 2.5：到期提醒 — expected_end 已過或快到了 */}
        <DashCard
          tone={overdueCases.length > 0 ? "red" : dueSoonCases.length > 0 ? "amber" : "green"}
          title="到期案件"
          value={String(overdueCases.length + dueSoonCases.length)}
          unit="個"
          hint={
            overdueCases.length === 0 && dueSoonCases.length === 0
              ? `沒有逾期或 ${limits.due_soon_days} 天內到期的案件`
              : [
                  ...overdueCases
                    .slice(0, 3)
                    .map(
                      (c) =>
                        `${c.code ?? ""}${c.code ? "｜" : ""}${c.name}（逾期，原定 ${formatDateTW(c.expected_end)}）`,
                    ),
                  ...dueSoonCases
                    .slice(0, Math.max(0, 3 - overdueCases.length))
                    .map(
                      (c) =>
                        `${c.code ?? ""}${c.code ? "｜" : ""}${c.name}（${formatDateTW(c.expected_end)} 到期）`,
                    ),
                ].join("、") +
                (overdueCases.length + dueSoonCases.length > 3 ? "…" : "")
          }
          cta={
            overdueCases.length + dueSoonCases.length > 0
              ? cta("/reports/cases-overview", "看案件總覽")
              : undefined
          }
        />

        {/* 卡 3：今日未打卡主任 */}
        {punchOn && (
          <DashCard
            tone={missingClockIn.length > 0 ? "amber" : "green"}
            title="今日未打卡主任"
            value={missingClockIn.length.toString()}
            unit={`/ ${supervisors.length}`}
            hint={
              (missingClockIn.length === 0
                ? supervisorsOnLeave.length > 0
                  ? "沒請假的主任都打卡了"
                  : "所有主任都打卡了"
                : missingClockIn
                    .slice(0, 5)
                    .map((s) => s.full_name)
                    .join("、") + (missingClockIn.length > 5 ? "…" : "")) +
              (supervisorsOnLeave.length > 0
                ? `（請假：${supervisorsOnLeave.map((s) => s.full_name).join("、")}）`
                : "")
            }
            cta={
              supervisors.length > 0
                ? cta("/reports/today-attendance", "看紅綠燈")
                : undefined
            }
          />
        )}

        {/* 卡 4：本月新增合約外 + 未簽約金額（actionable signal — 累計沒意義） */}
        <DashCard
          tone={monthExtraSum > 0 ? "amber" : "green"}
          title="本月新增合約外金額"
          value={monthExtraSum > 0 ? monthExtraSum.toLocaleString("zh-TW") : "0"}
          unit="元"
          hint={
            monthExtraSum === 0
              ? "本月還沒有新增的合約外項目"
              : `追加合約 ${contractSum.toLocaleString("zh-TW")} + 未簽約 ${unsignedSum.toLocaleString("zh-TW")}`
          }
          cta={
            monthExtraSum > 0
              ? cta("/reports/unsigned", "看明細")
              : undefined
          }
        />
      </div>

      {opens("/dashboard/reminders") && (
        <p className="mt-5 text-right text-sm">
          <Link
            href="/dashboard/reminders"
            className="inline-flex min-h-11 items-center text-accent underline-offset-2 hover:underline"
          >
            調整提醒天數
          </Link>
        </p>
      )}
    </div>
  );
}

function DashCard({
  tone,
  title,
  value,
  unit,
  hint,
  cta,
}: {
  tone: "green" | "amber" | "red";
  title: string;
  value: string;
  unit: string;
  hint: string;
  cta?: { href: string; label: string };
}) {
  // 品牌版（2026-12-09）：白卡＋細框，紅黃綠只留在頂端色條與標題前的圓點，
  // 數字用深藍；不再整張卡塗滿狀態色。
  const tone_ = {
    green: { bar: "bg-success", dot: "bg-success" },
    amber: { bar: "bg-warning", dot: "bg-warning" },
    red: { bar: "bg-destructive", dot: "bg-destructive" },
  }[tone];

  return (
    <section className="relative overflow-hidden rounded-lg border border-border bg-card p-4 pt-5">
      <span aria-hidden className={`absolute inset-x-0 top-0 h-1 ${tone_.bar}`} />
      <div className="mb-3 flex items-center gap-2">
        <span aria-hidden className={`inline-block size-2.5 rounded-full ${tone_.dot}`} />
        <h2 className="text-base font-semibold text-primary">{title}</h2>
      </div>
      <div className="flex items-baseline gap-1">
        <span className="text-4xl font-bold tabular-nums text-primary">{value}</span>
        <span className="text-sm text-muted-foreground">{unit}</span>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">{hint}</p>
      {cta && (
        <div className="mt-3">
          <Link
            href={cta.href}
            className="inline-flex h-11 items-center rounded-md border border-border bg-card px-4 text-sm font-medium text-primary transition-colors hover:border-copper hover:bg-surface"
          >
            {cta.label} →
          </Link>
        </div>
      )}
    </section>
  );
}
