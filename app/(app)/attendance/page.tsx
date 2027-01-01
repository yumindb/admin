import { createClient } from "@/lib/supabase/server";
import { canWriteLogs } from "@/lib/logs/access";
import { requirePage } from "@/lib/perms/page";
import { loadRecentPunches, loadReportSources, requestNow } from "@/lib/attendance/my-punches";
import { PunchPanel, type CaseOption } from "./punch-panel";
import { WeekScheduleCard } from "@/components/week-schedule-card";
import { DayOffSection } from "@/components/day-off-section";
import { AskedChanges, MyPlanCardView } from "@/components/shift-plan/my-plan-card";
import { ProxyDutyCard } from "@/components/proxy-duty-card";
import { CertNotice } from "@/components/cert-notice";
import { todayLocalDate } from "@/lib/daily-log";
import { splitDelegations } from "@/lib/leave-proxy";
import { loadMyDelegations } from "@/lib/logs/proxy";
import { loadPunchPlaces, loadPunchSetting } from "@/lib/attendance/settings";
import { isCrewLead, loadMyPunchRequests } from "@/lib/day-check/data";
import { loadMyPlanCard } from "@/lib/shift-plan/data";

export const dynamic = "force-dynamic";

export default async function AttendancePage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  const { actor, perms } = await requirePage("/attendance");
  const setting = await loadPunchSetting();
  if (!setting.enabled) return <ScheduleOnly userId={actor.id} role={actor.role} />;
  const sp = await searchParams;

  const supabase = await createClient();
  const canReport = perms.has("field-reports.create");

  const [{ data: caseRows }, places, events, sources, requests, askSubs, planCard] = await Promise.all([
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
    canReport ? loadReportSources(supabase, actor.id) : Promise.resolve({ reports: [], logs: [] }),
    loadMyPunchRequests(actor.id),
    canReport ? isCrewLead(actor) : false,
    loadMyPlanCard(actor.id),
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
      <CertNotice actor={actor} className="mb-6" />
      <AskedChanges card={planCard} />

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
        places={places.filter((p) => p.active)}
        canSetPlaces={perms.has("mod.staff") && !places.some((p) => p.active)}
        initialEvents={events}
        serverNow={requestNow()}
        rangeOnly={setting.range_only}
        initialCaseId={sp.case}
        canReport={canReport}
        canWriteLog={canWriteLogs(actor.role, perms)}
        sources={sources}
        requests={requests}
        askSubs={askSubs}
      />
      </div>
      <div className="lg:-mt-6 lg:w-[26rem] lg:shrink-0 lg:empty:hidden">

      {/* 本週班表(排班 Phase B):工人 / 主任手機沒有第六個 tab,班表放在打卡頁。
          沒排班或表不存在時整張卡不顯示。 */}
      <WeekScheduleCard userId={actor.id} />
      {/* 日薪人員自己排整個月的班;其他人標排休(在班表排出來前標「這天不能上」,不簽核) */}
      {planCard ? <MyPlanCardView card={planCard} /> : <DayOffSection userId={actor.id} />}
      </div>
      </div>
    </div>
  );
}

/** 打卡功能關掉時(系統 → 設定),這一頁只剩班表、排休與請假代理的任務 */
async function ScheduleOnly({ userId, role }: { userId: string; role: string }) {
  const today = todayLocalDate();
  const [delegations, planCard] = await Promise.all([
    role === "field_assistant" ? loadMyDelegations(userId) : null,
    loadMyPlanCard(userId),
  ]);
  const proxyDuty = delegations && splitDelegations(delegations, today);
  return (
    <div className="mx-auto max-w-7xl">
      <h1 className="mb-2 text-2xl font-semibold text-primary md:text-3xl">我的班表</h1>
      {!planCard && <p className="mb-6 text-sm text-muted-foreground">排好的班會出現在這裡；還沒排班的日子可以先標排休。</p>}
      <AskedChanges card={planCard} />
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
        {planCard ? <MyPlanCardView card={planCard} /> : <DayOffSection userId={userId} />}
      </div>
    </div>
  );
}
