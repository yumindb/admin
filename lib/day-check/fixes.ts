import { formatTW } from "@/lib/datetime";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { formatDays } from "@/lib/payroll/attendance-days";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 出勤更正紀錄(attendance_fixes,migration-2.68)。只有 service role 讀得到,
 * 呼叫前要先確認「出勤登記」或薪資權限。
 */
type Brief = { days: number; ot: number; sites: string[]; note: string; reported: boolean; comp: boolean | null };
type Row = {
  id: string;
  user_id: string;
  work_date: string;
  kind: "change" | "todo";
  was: Brief | null;
  became: Brief | null;
  reason: string;
  created_at: string;
  done_at: string | null;
  employees: { full_name: string } | null;
  profiles: { full_name: string | null } | null;
};

const DAYS: Record<string, string> = { "1": "全天", "0.5": "半天", "0": "沒來" };

/** 改了哪幾樣:「全天 → 半天、加班 2 → 0 小時」 */
export function fixText(was: Brief | null, became: Brief | null): string {
  const one = (b: Brief) => [DAYS[String(Number(b.days))] ?? b.days, Number(b.ot) > 0 ? `加班 ${formatDays(Number(b.ot))} 小時` : ""].filter(Boolean).join("、");
  if (!was && !became) return "";
  if (!was) return `登記${one(became!)}（跟打卡不一樣）`;
  if (!became) return `取消登記（原本${one(was)}）`;
  const out: string[] = [];
  const day = (b: Brief) => DAYS[String(Number(b.days))] ?? String(b.days);
  if (Number(was.days) !== Number(became.days)) out.push(`${day(was)} → ${day(became)}`);
  if (Number(was.ot) !== Number(became.ot)) out.push(`加班 ${formatDays(Number(was.ot))} → ${formatDays(Number(became.ot))} 小時`);
  if (was.sites.join("、") !== became.sites.join("、")) out.push(`地點 ${was.sites.join("、") || "沒寫"} → ${became.sites.join("、") || "沒寫"}`);
  if (was.reported !== became.reported) out.push(became.reported ? "回報改成合格" : "回報改成不合格");
  if (was.comp !== became.comp) out.push(became.comp === false ? "加班改給加班費" : "加班改換補休");
  if (was.note !== became.note) out.push(`備註 ${was.note || "空白"} → ${became.note || "空白"}`);
  return out.join("；");
}

export type Fix = { id: string; userId: string; name: string; date: string; text: string; reason: string; by: string; at: string; todo: boolean };

/** 還沒建表的環境回空的,不擋頁面 */
export async function loadFixes(from: string, to: string): Promise<Fix[]> {
  const { data, error } = await fetchAllRows<Row>((lo, hi) =>
    createServiceClient()
      .from("attendance_fixes")
      .select("id, user_id, work_date, kind, was, became, reason, created_at, done_at, employees(full_name), profiles(full_name)")
      .gte("work_date", from)
      .lte("work_date", to)
      .order("created_at", { ascending: false })
      .order("id")
      .range(lo, hi)
      .returns<Row[]>(),
  );
  if (error) {
    console.error("[attendance] 讀更正紀錄失敗:", error.message);
    return [];
  }
  const list = data
    .filter((r) => r.kind === "change" || r.done_at === null)
    .map((r) => ({
      id: r.id,
      userId: r.user_id,
      name: r.employees?.full_name ?? "—",
      date: `${Number(r.work_date.slice(5, 7))}/${Number(r.work_date.slice(8))}`,
      text: r.kind === "todo" ? "還沒改" : fixText(r.was, r.became),
      reason: r.reason,
      by: r.profiles?.full_name ?? "系統",
      at: formatTW(r.created_at, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }),
      todo: r.kind === "todo",
    }));
  return [...list.filter((f) => f.todo), ...list.filter((f) => !f.todo)];
}
