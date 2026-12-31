"use server";

import { getActor } from "@/lib/auth/require-role";
import { canReviseLog } from "@/lib/logs/access";
import { getPerms } from "@/lib/perms/server";
import { createServiceClient } from "@/lib/supabase/server";
import { loadEmployeeDirectory } from "@/lib/employees";
import { loadMyDelegations } from "@/lib/logs/proxy";
import { crewOf } from "@/lib/logs/crew";
import { isIsoDate, addDays } from "@/lib/payroll/schedule";

export type CrewData = {
  /** 可以勾的人:在職的工地主任與現場人員(沒有登入帳號的員工也在) */
  people: { id: string; name: string; role: string }[];
  /** 這一天在這個案件打過上班卡的人 → 第一張上班卡的時間(台北 HH:MM) */
  clocked: Record<string, string>;
  /** 這個案件上一份有名單的日誌(日期在這天之前)的名單 —「同上次」用 */
  lastCrew: string[];
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 施工日誌「今日上工」要的資料。
 *
 * 用 service role:主任 / 代理人讀不到員工名冊(RLS),打卡紀錄也只讀得到自己的。
 * 所以先驗角色 — 會寫日誌的人才能叫:工地主任、辦公室助理、核定人,以及正在當請假代理人的現場人員。
 * 只回姓名、角色、打卡時間,不回位置與裝置。
 */
export async function loadCrewDataAction(
  caseId: string,
  logDate: string,
): Promise<{ ok: true; data: CrewData } | { ok: false; error: string }> {
  let actor;
  try {
    actor = await getActor();
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const role = actor.role;
  const allowed =
    role === "field_assistant"
      ? (await loadMyDelegations(actor.id)).length > 0
      : canReviseLog(role, await getPerms(actor), true);
  if (!allowed) return { ok: false, error: "沒有權限" };
  if (!UUID_RE.test(caseId) || !isIsoDate(logDate)) return { ok: false, error: "案件或日期不對" };

  let admin;
  try {
    admin = createServiceClient();
  } catch {
    return { ok: false, error: "暫時讀不到人員名單，請稍後再試" };
  }

  const [people, clocksRes, logsRes] = await Promise.all([
    loadEmployeeDirectory({ roles: ["site_supervisor", "field_assistant"], activeOnly: true }),
    admin
      .from("attendance_events")
      .select("user_id, created_at")
      .eq("case_id", caseId)
      .eq("event_type", "clock_in")
      .gte("created_at", `${logDate}T00:00:00+08:00`)
      .lt("created_at", `${addDays(logDate, 1)}T00:00:00+08:00`)
      .order("created_at")
      .limit(500),
    admin
      .from("daily_logs")
      .select("log_date, manpower")
      .eq("case_id", caseId)
      .lt("log_date", logDate)
      .neq("status", "draft")
      .order("log_date", { ascending: false })
      .limit(10),
  ]);

  const activeIds = new Set(people.map((p) => p.id));
  const clocked: Record<string, string> = {};
  for (const c of clocksRes.data ?? []) {
    const uid = c.user_id as string | null;
    if (!uid || clocked[uid] || !activeIds.has(uid)) continue;
    clocked[uid] = new Date(c.created_at as string).toLocaleTimeString("en-GB", {
      timeZone: "Asia/Taipei",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  let lastCrew: string[] = [];
  for (const l of logsRes.data ?? []) {
    const crew = crewOf(l.manpower).filter((id) => activeIds.has(id));
    if (crew.length > 0) {
      lastCrew = crew;
      break;
    }
  }

  return {
    ok: true,
    data: {
      people: people.map((p) => ({ id: p.id, name: p.name, role: p.role })),
      clocked,
      lastCrew,
    },
  };
}
