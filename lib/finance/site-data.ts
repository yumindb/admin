import { fetchAllRows } from "@/lib/db/fetch-all";
import { parseSites, rosterGroupOf } from "@/lib/payroll/attendance-days";
import { createServiceClient } from "@/lib/supabase/server";
import type { SiteAttendance, SiteData, SiteEmployee } from "@/lib/finance/site-link";

/**
 * 財務系統要用的站內資料(員工名冊、出勤登記、案件),service role 讀。規則見 lib/finance/site-link.ts。
 *
 * **呼叫前要先過 financeGate()**(mod.finance)。回的只有姓名、在不在職、辦公室或現場、
 * 哪一天去哪裡幾天加班幾小時、案件名稱 — 沒有金額、電話。
 *
 * 讀不到(表還沒建、資料庫一時連不上)回 null:財務系統照常開,只是暫時看不到站內的名單。
 */

/** 出勤最多往回帶幾個月(他的個案損益是累計的;出勤登記 2026-10 才開始有資料,三年內不會碰到這條線) */
const ATTENDANCE_MONTHS = 36;

function monthsAgoFirstDay(months: number): string {
  // 台北時間的今天
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit" })
    .format(new Date())
    .split("-")
    .map(Number);
  const d = new Date(Date.UTC(y, m - 1 - months, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export async function loadFinanceSiteData(opts: { attendance: boolean }): Promise<SiteData | null> {
  try {
    const db = createServiceClient();
    const [emp, cases, att] = await Promise.all([
      db.from("employees").select("id, full_name, role, is_active"),
      opts.attendance
        ? fetchAllRows<{ id: string; name: string | null }>((from, to) =>
            db.from("cases").select("id, name").order("id", { ascending: true }).range(from, to),
          )
        : null,
      opts.attendance
        ? fetchAllRows<{ user_id: string; work_date: string; days: number | string; ot_hours: number | string; sites: unknown }>(
            (from, to) =>
              db
                .from("attendance_days")
                .select("user_id, work_date, days, ot_hours, sites")
                .gte("work_date", monthsAgoFirstDay(ATTENDANCE_MONTHS))
                .order("work_date", { ascending: true })
                .order("user_id", { ascending: true })
                .range(from, to),
          )
        : null,
    ]);
    if (emp.error) throw new Error(emp.error.message);
    if (cases?.error) throw new Error(cases.error.message);
    if (att?.error) throw new Error(att.error.message);

    const nameOf = new Map<string, string>();
    const employees: SiteEmployee[] = [];
    for (const e of emp.data ?? []) {
      const name = String(e.full_name ?? "").trim();
      if (!name) continue;
      nameOf.set(e.id as string, name);
      employees.push({ name, active: e.is_active === true, office: rosterGroupOf(String(e.role)) === "office" });
    }

    const caseName = new Map((cases?.data ?? []).map((c) => [c.id, String(c.name ?? "").trim()]));
    const attendance: SiteAttendance[] = [];
    for (const r of att?.data ?? []) {
      const name = nameOf.get(r.user_id);
      if (!name) continue;
      attendance.push({
        date: r.work_date,
        name,
        days: Number(r.days) || 0,
        otHours: Number(r.ot_hours) || 0,
        // 對得到案件的用案件現在的名稱(跟案場清單同一個字),其餘用會計當時打的字
        sites: parseSites(r.sites).map((s) => (s.case_id && caseName.get(s.case_id)) || s.label),
      });
    }
    return { employees, attendance };
  } catch (e) {
    console.error("[finance] 讀站內資料(員工／出勤)失敗:", (e as Error).message);
    return null;
  }
}

const STATUS_ORDER: Record<string, number> = { active: 0, paused: 1, closed: 2 };

/**
 * 案件總覽的案件名稱:進行中 → 暫停 → 結案,各自照開工日新到舊(跟案件總覽同一個排法)。
 * 第一個是財務畫面一打開預設選的案場。讀不到回空的(畫面照他原本的清單)。
 */
export async function loadFinanceCaseNames(): Promise<string[]> {
  try {
    const db = createServiceClient();
    const { data, error } = await fetchAllRows<{ name: string | null; status: string | null }>((from, to) =>
      db
        .from("cases")
        .select("name, status")
        .order("started_at", { ascending: false, nullsFirst: false })
        .order("id", { ascending: true })
        .range(from, to),
    );
    if (error) throw new Error(error.message);
    return data
      .map((c, i) => ({ name: String(c.name ?? "").trim(), rank: STATUS_ORDER[String(c.status)] ?? 3, i }))
      .filter((c) => c.name)
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .map((c) => c.name);
  } catch (e) {
    console.error("[finance] 讀案件清單失敗:", (e as Error).message);
    return [];
  }
}
