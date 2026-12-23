import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { tryGetActor } from "@/lib/auth/require-role";
import { startOfTodayTaipei } from "@/lib/datetime";
import { loadRecentPunches, requestNow } from "@/lib/attendance/my-punches";
import { PunchPanel, type CaseOption } from "./punch-panel";
import { WeekScheduleCard } from "@/components/week-schedule-card";
import { DayOffSection } from "@/components/day-off-section";
import { ProxyDutyCard } from "@/components/proxy-duty-card";
import { todayLocalDate } from "@/lib/daily-log";
import { splitDelegations } from "@/lib/leave-proxy";
import { loadMyDelegations } from "@/lib/logs/proxy";
import { loadPunchEnabled, loadPunchPlaces } from "@/lib/attendance/settings";

export const dynamic = "force-dynamic";

export default async function AttendancePage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  if (!(await loadPunchEnabled())) return <ScheduleOnly userId={actor.id} role={actor.role} />;
  const sp = await searchParams;

  const supabase = await createClient();
  const canReport = ["site_supervisor", "field_assistant", "owner"].includes(actor.role);

  const [{ data: caseRows }, places, events, reportRows] = await Promise.all([
    // active + paused 案件給打卡選擇(closed 案件不該再打卡)
    supabase
      .from("cases")
      .select("id, code, name, lat, lng, geofence_radius_m, status")
      .in("status", ["active", "paused"])
      .order("status", { ascending: true }) // active 先
      .order("created_at", { ascending: false })
      .limit(200),
    loadPunchPlaces(),
    loadRecentPunches(supabase, actor.id),
    canReport
      ? supabase
          .from("field_reports")
          .select("case_id")
          .eq("author_id", actor.id)
          .gte("created_at", startOfTodayTaipei().toISOString())
          .limit(50)
      : Promise.resolve({ data: [] as { case_id: string }[] }),
  ]);

  const cases: CaseOption[] = (caseRows ?? []).map((c) => ({
    id: c.id as string,
    code: (c.code as string | null) ?? null,
    name: c.name as string,
    lat: c.lat as number | null,
    lng: c.lng as number | null,
    geofence_radius_m: (c.geofence_radius_m as number | null) ?? 200,
    status: c.status as "active" | "paused",
  }));
  const reportedToday: Record<string, number> = {};
  for (const r of reportRows.data ?? []) {
    const id = r.case_id as string;
    reportedToday[id] = (reportedToday[id] ?? 0) + 1;
  }

  // 請假代理人(現場人員):打卡是每天一定會開的頁,代理任務放最上面
  // (layout 已查過,cache 命中不再多打)
  const today = todayLocalDate();
  const proxyDuty =
    actor.role === "field_assistant"
      ? splitDelegations(await loadMyDelegations(actor.id), today)
      : null;

  return (
    <div className="mx-auto max-w-7xl">
      <h1 className="mb-4 text-2xl font-semibold text-primary md:text-3xl">打卡</h1>

      {proxyDuty && (
        <ProxyDutyCard
          active={proxyDuty.active}
          upcoming={proxyDuty.upcoming}
          today={today}
          className="mb-6"
        />
      )}

      <div className="lg:flex lg:items-start lg:gap-10">
      <div className="min-w-0 lg:flex-1">
      <PunchPanel
        accountId={actor.id}
        cases={cases}
        places={places}
        initialEvents={events}
        serverNow={requestNow()}
        initialCaseId={sp.case}
        canReport={canReport}
        canWriteLog={actor.role === "site_supervisor" || actor.role === "owner"}
        reportedToday={reportedToday}
      />
      </div>
      <div className="lg:-mt-6 lg:w-[26rem] lg:shrink-0 lg:empty:hidden">

      {/* 本週班表(排班 Phase B):工人 / 主任手機沒有第六個 tab,班表放在打卡頁。
          沒排班或表不存在時整張卡不顯示。 */}
      <WeekScheduleCard userId={actor.id} />
      {/* 排休:在班表排出來前標「這天不能上」(不簽核,給排班的人看) */}
      <DayOffSection userId={actor.id} />
      </div>
      </div>
    </div>
  );
}

/** 打卡功能關掉時(系統 → 設定),這一頁只剩班表、排休與請假代理的任務 */
async function ScheduleOnly({ userId, role }: { userId: string; role: string }) {
  const today = todayLocalDate();
  const proxyDuty =
    role === "field_assistant" ? splitDelegations(await loadMyDelegations(userId), today) : null;
  return (
    <div className="mx-auto max-w-7xl">
      <h1 className="mb-2 text-2xl font-semibold text-primary md:text-3xl">我的班表</h1>
      <p className="mb-6 text-sm text-muted-foreground">排好的班會出現在這裡；還沒排班的日子可以先標排休。</p>
      {proxyDuty && (
        <ProxyDutyCard
          active={proxyDuty.active}
          upcoming={proxyDuty.upcoming}
          today={today}
          className="mb-6"
        />
      )}
      <div className="max-w-xl">
        <WeekScheduleCard userId={userId} />
        <DayOffSection userId={userId} />
      </div>
    </div>
  );
}
