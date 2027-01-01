import { taipeiDay } from "@/lib/attendance/punch";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { addDays } from "@/lib/payroll/schedule";
import { createServiceClient } from "@/lib/supabase/server";
import { isUnscheduled } from "./rules";

/** 月結前,打卡與出勤登記之間還沒處理完的事(migration-2.68)。呼叫前先確認薪資權限 */
export type DayCloseRows = {
  /** 這個月改過的出勤筆數 */
  fixes: number;
  /** 假單核准時已經鎖定、還沒改的 */
  todo: Map<string, string[]>;
  /** 有打上班卡,但那天沒有出勤登記 */
  unconfirmed: Map<string, string[]>;
  /** 還在等主管的補打卡 */
  requests: Map<string, string[]>;
  /** 沒排班來上班,主管還沒選改班或核准 */
  undecided: Map<string, string[]>;
};

function group(rows: readonly { user_id: string; date: string }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const list = out.get(r.user_id) ?? out.set(r.user_id, []).get(r.user_id)!;
    if (!list.includes(r.date)) list.push(r.date);
  }
  return out;
}

export async function loadDayCloseRows(input: {
  from: string;
  to: string;
  today: string;
  /** 「人|日期」:那天已經登記了 */
  recorded: ReadonlySet<string>;
  /** 有上班的「人|日期」 */
  worked: readonly { user_id: string; work_date: string }[];
  scheduled: ReadonlyMap<string, ReadonlySet<string>>;
}): Promise<DayCloseRows> {
  const { from, to, today, recorded, scheduled } = input;
  const db = createServiceClient();
  const [punches, fixes, requests, duties] = await Promise.all([
    fetchAllRows<{ user_id: string | null; created_at: string }>((a, b) =>
      db
        .from("attendance_events")
        .select("id, user_id, created_at")
        .eq("event_type", "clock_in")
        .gte("created_at", `${from}T00:00:00+08:00`)
        .lt("created_at", `${addDays(to, 1)}T00:00:00+08:00`)
        .order("created_at")
        .order("id")
        .range(a, b),
    ),
    fetchAllRows<{ user_id: string; work_date: string; kind: string; done_at: string | null }>((a, b) =>
      db.from("attendance_fixes").select("id, user_id, work_date, kind, done_at").gte("work_date", from).lte("work_date", to).order("work_date").order("id").range(a, b),
    ),
    db.from("punch_requests").select("user_id, work_date").eq("status", "pending").gte("work_date", from).lte("work_date", to).limit(1000),
    db.from("duty_decisions").select("user_id, work_date").gte("work_date", from).lte("work_date", to).limit(1000),
  ]);
  const error = punches.error ?? fixes.error ?? requests.error ?? duties.error;
  if (error) throw new Error(error.message);
  const decided = new Set((duties.data ?? []).map((d) => `${d.user_id as string}|${d.work_date as string}`));
  return {
    fixes: fixes.data.filter((f) => f.kind === "change").length,
    todo: group(fixes.data.filter((f) => f.kind === "todo" && !f.done_at).map((f) => ({ user_id: f.user_id, date: f.work_date }))),
    unconfirmed: group(
      punches.data
        .flatMap((p) => (p.user_id ? [{ user_id: p.user_id, date: taipeiDay(p.created_at) }] : []))
        .filter((p) => p.date < today && !recorded.has(`${p.user_id}|${p.date}`)),
    ),
    requests: group((requests.data ?? []).map((r) => ({ user_id: r.user_id as string, date: r.work_date as string }))),
    undecided: group(
      input.worked
        .filter((w) => isUnscheduled(w.work_date, scheduled.get(w.user_id) ?? new Set()) && !decided.has(`${w.user_id}|${w.work_date}`))
        .map((w) => ({ user_id: w.user_id, date: w.work_date })),
    ),
  };
}
