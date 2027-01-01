"use server";

import { revalidatePath } from "next/cache";
import { noteActivity } from "@/lib/monitor/server";
import { z } from "zod";
import { requirePerm } from "@/lib/perms/server";
import { createServiceClient } from "@/lib/supabase/server";
import { todayLocalDate } from "@/lib/daily-log";
import { isIsoDate } from "@/lib/payroll/schedule";
import { loadPunchEnabled } from "@/lib/attendance/settings";
import { isMissingDayCheck, loadFactsFor } from "@/lib/day-check/data";
import { changesRecord, oddEntry } from "@/lib/day-check/rules";
import { MAX_SITES, normalizeOtHours, rosterGroupOf } from "@/lib/payroll/attendance-days";
import { loadPayrollSettings } from "@/lib/payroll/settings";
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
  note: z.string().trim().max(120, "備註最多 120 個字").optional().or(z.literal("")),
  /** 回報合格;沒給 = 不動(這個人不適用、或資料庫還沒有這一欄) */
  reported: z.boolean().optional(),
  /** 月薪人員的加班:null 照規則、true 換補休、false 給加班費;沒給 = 不動 */
  otComp: z.boolean().nullable().optional(),
});

const SaveSchema = z.object({
  date: z.string().refine(isIsoDate, "日期格式錯誤"),
  entries: z.array(EntrySchema).min(1).max(300),
  /** 改出勤的原因(這一次存的都用同一個) */
  reason: z.string().trim().min(2, "原因至少 2 個字").max(200, "原因最多 200 個字").optional(),
});

/** 要寫原因才能存的人:哪裡跟打卡、原本登記的不一樣 */
export type NeedReason = { userId: string; name: string; why: string };
type SaveResult = (PayrollActionResult & { saved?: number }) | { ok: false; error: string; needReason: NeedReason[] };

export async function saveDayAttendanceAction(
  input: z.input<typeof SaveSchema>,
): Promise<SaveResult> {
  let actorId: string;
  try {
    actorId = (await requirePerm("mod.payroll-attendance")).id;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }

  const parsed = SaveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.find((i) => /[一-龥]/.test(i.message))?.message ?? "有欄位填得不對，請再檢查一次" };
  const { date, entries, reason } = parsed.data;
  if (date > todayLocalDate()) return { ok: false, error: "還沒到的日子不能先點名" };

  const admin = createServiceClient();

  // 只收員工名冊裡的人(防止寫進不存在的 user_id)
  const ids = Array.from(new Set(entries.map((e) => e.userId)));
  const [{ data: known, error: knownErr }, settings, punchOn] = await Promise.all([
    admin.from("employees").select("id, full_name, role").in("id", ids),
    loadPayrollSettings(admin),
    loadPunchEnabled(),
  ]);
  if (knownErr) return { ok: false, error: "讀取人員失敗：" + knownErr.message };
  const byId = new Map((known ?? []).map((p) => [p.id as string, p]));
  if (ids.some((id) => !byId.has(id))) return { ok: false, error: "名單裡有不存在的員工，請重新整理頁面" };

  if (entries.some((e) => e.otComp === false) && !settings.new_pay.monthly_ot_payable) {
    return { ok: false, error: "月薪人員的加班現在只能換補休，請重新整理頁面" };
  }

  const rows = entries.map((e) => {
    const ot = e.days === null ? 0 : normalizeOtHours(e.otHours);
    return {
      user_id: e.userId,
      date,
      days: e.days,
      ot_hours: ot,
      // 「沒來」可以有加班 = 那天只來加班;連加班都沒有的才不留工地
      sites: !e.days && ot === 0 ? [] : e.sites.map((s) => (s.case_id ? { case_id: s.case_id, label: s.label } : { label: s.label })),
      note: e.note || null,
      ...(e.reported === undefined ? {} : { reported: e.days !== 0 && e.reported }),
      ...(e.otComp === undefined ? {} : { ot_comp: ot > 0 ? e.otComp : null }),
    };
  });

  // 打卡上線之後:改已經登記的、或跟打卡對不起來的,要寫原因(留在更正紀錄)
  const strict = punchOn && date.slice(0, 7) >= settings.new_pay.start_month;
  const odd = new Set<string>();
  if (strict) {
    const needReason: NeedReason[] = [];
    try {
      const facts = await loadFactsFor(ids, date);
      for (const r of rows) {
        const p = byId.get(r.user_id)!;
        const old = facts.savedDays.get(`${r.user_id}|${date}`);
        const why = old
          ? changesRecord(old, r)
            ? old.source === "punch"
              ? "主管確認過了"
              : "已經登記過"
            : null
          : oddEntry(r, facts.factsOf({ id: r.user_id, group: rosterGroupOf(p.role as string) }, date));
        if (!why) continue;
        if (!old) odd.add(r.user_id);
        needReason.push({ userId: r.user_id, name: p.full_name as string, why });
      }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "讀取打卡資料失敗，請再試一次" };
    }
    if (needReason.length > 0 && !reason) return { ok: false, error: "這幾筆要寫原因", needReason };
  }

  const { error } = await admin.rpc("save_attendance", {
    p_rows: rows.map((r) => (odd.has(r.user_id) ? { ...r, odd: true } : r)),
    p_actor: actorId,
    p_source: "manual",
    p_reason: reason || null,
    p_strict: strict,
  });
  if (error) {
    if (isMissingDayCheck(error)) return { ok: false, error: "出勤登記的資料表還沒建立，請先跟系統管理員說" };
    if (error.code === "YM001") return { ok: false, error: LOCKED_MESSAGE };
    if (error.code === "YM010") return { ok: false, error: error.message };
    return { ok: false, error: "儲存失敗：" + error.message };
  }

  void noteActivity({ detail: `${date} 的點名，${entries.length} 人` });
  revalidatePath("/payroll/attendance");
  revalidatePath("/payroll/close");
  revalidatePath("/day-check");
  return { ok: true, saved: entries.length };
}
