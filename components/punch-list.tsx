import { formatDistance } from "@/lib/geo";
import { isLateSync, taipeiClock, type PunchEvent } from "@/lib/attendance/punch";

/** 一張卡旁邊要標的事:補登、補送、超出範圍、沒有定位 */
export function punchMarks(e: PunchEvent): string[] {
  if (e.pending) return ["還沒送出"];
  // 本人申請、主管核准的補打卡,備註本身就寫了「申請補打卡：原因」
  if (e.source === "manual") return e.note?.startsWith("申請補打卡") ? [] : ["辦公室補登"];
  const marks: string[] = [];
  if (isLateSync({ created_at: e.at, received_at: e.received_at, source: e.source })) {
    marks.push(`離線補送，${taipeiClock(e.received_at!)} 收到`);
  }
  if (e.within_geofence === false && e.distance_m != null) marks.push(`離工地 ${formatDistance(e.distance_m)}`);
  if (e.located === false) marks.push("沒有定位");
  return marks;
}

/** 本人的打卡清單(打卡頁今天的紀錄、我的資料的每一天) */
export function PunchList({ events }: { events: readonly PunchEvent[] }) {
  return (
    <ul className="divide-y divide-divider">
      {events.map((e) => {
        const marks = punchMarks(e);
        const note = e.note && e.note !== e.label ? e.note : null;
        return (
          <li key={e.id} className="flex items-start gap-3 px-4 py-2.5">
            <span className="w-12 shrink-0 text-base font-medium tabular-nums text-foreground">{taipeiClock(e.at)}</span>
            <span
              className={`shrink-0 rounded-md px-2 py-0.5 text-sm ${
                e.event_type === "clock_in"
                  ? "bg-primary text-primary-foreground"
                  : "border border-primary text-primary"
              }`}
            >
              {e.event_type === "clock_in" ? "上班" : "下班"}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block break-words text-base text-foreground">{e.label}</span>
              {(marks.length > 0 || note) && (
                <span className="block break-words text-sm text-muted-foreground">
                  {[...marks, ...(note ? [note] : [])].join("・")}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
