import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { tryGetActor } from "@/lib/auth/require-role";
import { startOfTodayTaipei } from "@/lib/datetime";
import { AttendanceClient, type CaseOption, type AttendanceItem } from "./attendance-client";
import { WeekScheduleCard } from "@/components/week-schedule-card";
import { DayOffSection } from "@/components/day-off-section";
import { ProxyDutyCard } from "@/components/proxy-duty-card";
import { todayLocalDate } from "@/lib/daily-log";
import { splitDelegations } from "@/lib/leave-proxy";
import { loadMyDelegations } from "@/lib/logs/proxy";
import { loadPunchEnabled } from "@/lib/attendance/settings";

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

  // 撈 active + paused 案件給打卡選擇(closed 案件不該再打卡)
  const { data: caseRows } = await supabase
    .from("cases")
    .select("id, code, name, location, lat, lng, geofence_radius_m, status")
    .in("status", ["active", "paused"])
    .order("status", { ascending: true })  // active 先
    .order("created_at", { ascending: false })
    .limit(200);

  const cases: CaseOption[] = (caseRows ?? []).map((c) => ({
    id: c.id as string,
    code: (c.code as string | null) ?? null,
    name: c.name as string,
    location: (c.location as string | null) ?? null,
    lat: c.lat as number | null,
    lng: c.lng as number | null,
    geofence_radius_m: (c.geofence_radius_m as number | null) ?? 200,
    status: c.status as "active" | "paused",
  }));

  // 撈本人今日打卡紀錄(以 Asia/Taipei 日界 — setHours(0,0,0,0) 在 Vercel 上是台灣早上 8 點,
  // 8 點前打的卡會從「今天」消失,工人以為沒打到又打一次)
  const startOfToday = startOfTodayTaipei();

  const { data: eventRows } = await supabase
    .from("attendance_events")
    .select("id, case_id, event_type, lat, lng, accuracy_m, distance_m, within_geofence, note, created_at")
    .eq("user_id", actor.id)
    .gte("created_at", startOfToday.toISOString())
    .order("created_at", { ascending: false });

  const caseNameById = new Map<string, string>();
  for (const c of cases) caseNameById.set(c.id, c.code ? `${c.code}｜${c.name}` : c.name);

  const todayEvents: AttendanceItem[] = (eventRows ?? []).map((r) => ({
    id: r.id as string,
    case_id: r.case_id as string | null,
    case_label: r.case_id ? caseNameById.get(r.case_id as string) ?? null : null,
    event_type: r.event_type as "clock_in" | "clock_out",
    lat: r.lat as number,
    lng: r.lng as number,
    accuracy_m: r.accuracy_m as number | null,
    distance_m: r.distance_m as number | null,
    within_geofence: r.within_geofence as boolean | null,
    note: r.note as string | null,
    created_at: r.created_at as string,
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
      <nav className="mb-3 text-sm text-muted-foreground">
        <span>現場</span>
        <span className="mx-1.5">／</span>
        <span>打卡</span>
      </nav>
      <h1 className="mb-2 text-2xl font-semibold text-primary md:text-3xl">
        上下班打卡
      </h1>
      <p className="mb-6 text-sm text-muted-foreground">
        系統會記錄你的位置與離工地距離。允許瀏覽器使用定位後，會自動推薦最近案件。
      </p>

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
      <AttendanceClient
        cases={cases}
        initialToday={todayEvents}
        role={actor.role}
        initialCaseId={sp.case}
        accountId={actor.id}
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

/** 打卡功能關掉時(管理員後台 → 設定),這一頁只剩班表、排休與請假代理的任務 */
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
      <div className="-mt-6 max-w-xl">
        <WeekScheduleCard userId={userId} />
        <DayOffSection userId={userId} />
      </div>
    </div>
  );
}
