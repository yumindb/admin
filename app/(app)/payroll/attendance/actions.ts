"use server";

import { revalidatePath } from "next/cache";
import { noteActivity } from "@/lib/monitor/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { createServiceClient } from "@/lib/supabase/server";
import { todayLocalDate } from "@/lib/daily-log";
import { isIsoDate } from "@/lib/payroll/schedule";
import { MAX_SITES, normalizeOtHours } from "@/lib/payroll/attendance-days";
import type { PayrollActionResult } from "../types";

/**
 * 每日出勤登記(migration-2.44)。會計點名:office_staff / owner。
 * 只有天數與時數、沒有金額,所以不需要薪資權限。寫入走 service-role(表沒開寫入 policy)。
 */

/** 那個月已經月結鎖定(migration-2.46 的 trigger 擋下來,SQLSTATE YM001) */
const LOCKED_MESSAGE = "這個月的薪資已經結算鎖定，出勤不能再改。要改請先到月結頁重新開啟";

const SiteSchema = z.object({
  case_id: z.string().uuid().optional(),
  label: z.string().trim().min(1).max(120), // 案件名稱有的很長
});

const EntrySchema = z.object({
  userId: z.string().uuid(),
  /** null = 取消點名(把那一列刪掉,回到「還沒點」) */
  days: z.union([z.literal(0), z.literal(0.5), z.literal(1), z.null()]),
  otHours: z.number().min(0).max(24).default(0),
  sites: z.array(SiteSchema).max(MAX_SITES).default([]),
  note: z.string().trim().max(60).optional().or(z.literal("")),
});

const SaveSchema = z.object({
  date: z.string().refine(isIsoDate, "日期格式錯誤"),
  entries: z.array(EntrySchema).min(1).max(300),
});

export async function saveDayAttendanceAction(
  input: z.input<typeof SaveSchema>,
): Promise<PayrollActionResult & { saved?: number }> {
  let actorId: string;
  try {
    actorId = (await requireRole(["office_staff", "owner"])).id;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }

  const parsed = SaveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "有欄位填得不對，請再檢查一次" };
  const { date, entries } = parsed.data;
  if (date > todayLocalDate()) return { ok: false, error: "還沒到的日子不能先點名" };

  const admin = createServiceClient();

  // 只收員工名冊裡的人(防止寫進不存在的 user_id)
  const ids = Array.from(new Set(entries.map((e) => e.userId)));
  const { data: known, error: knownErr } = await admin.from("employees").select("id").in("id", ids);
  if (knownErr) return { ok: false, error: "讀取人員失敗：" + knownErr.message };
  const knownIds = new Set((known ?? []).map((p) => p.id as string));
  if (ids.some((id) => !knownIds.has(id))) return { ok: false, error: "名單裡有不存在的員工，請重新整理頁面" };

  const upserts = entries
    .filter((e) => e.days !== null)
    .map((e) => ({
      user_id: e.userId,
      work_date: date,
      days: e.days as number,
      // 沒來就不會有加班與工地
      ot_hours: e.days === 0 ? 0 : normalizeOtHours(e.otHours),
      sites: e.days === 0 ? [] : e.sites.map((s) => (s.case_id ? { case_id: s.case_id, label: s.label } : { label: s.label })),
      note: e.note ? e.note : null,
      source: "manual",
      updated_by: actorId,
    }));
  const clears = entries.filter((e) => e.days === null).map((e) => e.userId);

  if (upserts.length > 0) {
    const { error } = await admin.from("attendance_days").upsert(upserts, { onConflict: "user_id,work_date" });
    if (error) {
      if (error.code === "42P01" || error.code === "PGRST205") {
        return { ok: false, error: "出勤登記的資料表還沒建立，請先跟系統管理員說" };
      }
      if (error.code === "YM001") return { ok: false, error: LOCKED_MESSAGE };
      return { ok: false, error: "儲存失敗：" + error.message };
    }
  }
  if (clears.length > 0) {
    const { error } = await admin.from("attendance_days").delete().eq("work_date", date).in("user_id", clears);
    if (error) return { ok: false, error: error.code === "YM001" ? LOCKED_MESSAGE : "儲存失敗：" + error.message };
  }

  void noteActivity({ detail: `${date} 的點名，${entries.length} 人` });
  revalidatePath("/payroll/attendance");
  revalidatePath("/payroll/close");
  return { ok: true, saved: entries.length };
}
