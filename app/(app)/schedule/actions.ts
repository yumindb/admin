"use server";

import { revalidatePath } from "next/cache";
import { links } from "@/lib/links";
import { noteActivity } from "@/lib/monitor/server";
import { z } from "zod";
import { requirePerm } from "@/lib/perms/server";
import { loadEmployeeNames } from "@/lib/employees";
import { loadConfirmedPlans } from "@/lib/shift-plan/rows";
import { createServiceClient } from "@/lib/supabase/server";
import {
  MAX_RUN_DAYS,
  addDays,
  isIsoDate,
  isValidTime,
  normalizeTime,
  shortDateLabel,
  tooLongRun,
  weekDates,
} from "@/lib/payroll/schedule";
import type { PayrollActionResult } from "../payroll/types";

/**
 * 排班(Phase B)的 server actions。寫入一律 office_staff / owner + service-role
 * (shift_templates / schedule_entries 都沒開 INSERT / UPDATE / DELETE policy)。
 */

function fail(error: string, fieldErrors?: Record<string, string[]>): PayrollActionResult {
  return { ok: false, error, fieldErrors };
}

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

async function requireScheduler(): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const actor = await requirePerm("schedule.edit");
    return { ok: true, id: actor.id };
  } catch (e) {
    return { ok: false, error: errorMessage(e, "只有辦公室助理或核定人可以排班") };
  }
}

function revalidateSchedule() {
  revalidatePath("/schedule");
  revalidatePath("/schedule/templates");
  revalidatePath("/attendance");
}

/**
 * 排下去會不會有人連續超過 6 天。added = 這次要排的「人 → 日子」;
 * replaced = 這次會整天重寫的(舊的班不算)。有的話回一句說明,沒有就 null
 */
async function longRunMessage(
  added: ReadonlyMap<string, readonly string[]>,
  replaced: (userId: string, date: string) => boolean = () => false,
): Promise<string | null> {
  const dates = [...added.values()].flat().sort();
  if (dates.length === 0) return null;
  const { data, error } = await createServiceClient()
    .from("schedule_entries")
    .select("user_id, work_date")
    .in("user_id", [...added.keys()])
    .gte("work_date", addDays(dates[0], -MAX_RUN_DAYS))
    .lte("work_date", addDays(dates[dates.length - 1], MAX_RUN_DAYS));
  if (error) return "讀取班表失敗：" + error.message;
  const hits: { userId: string; run: NonNullable<ReturnType<typeof tooLongRun>> }[] = [];
  for (const [userId, days] of added) {
    const existing = (data ?? []).filter((e) => e.user_id === userId && !replaced(userId, e.work_date as string)).map((e) => e.work_date as string);
    const run = tooLongRun(existing, days);
    if (run) hits.push({ userId, run });
  }
  if (hits.length === 0) return null;
  const shown = hits.slice(0, 3);
  const names = await loadEmployeeNames(shown.map((h) => h.userId));
  const list = shown.map((h) => `${names.get(h.userId) ?? "有人"}（${shortDateLabel(h.run.from)}–${shortDateLabel(h.run.to)}）`).join("、");
  const more = hits.length > shown.length ? `等 ${hits.length} 人` : "";
  return `這樣排會連續上班超過 ${MAX_RUN_DAYS} 天：${list}${more}。先空出休息日再排`;
}

const timeSchema = z
  .string()
  .transform((s) => normalizeTime(s))
  .refine((s) => isValidTime(s), "時間格式要是 HH:MM");

/* ------------------------------------------------------------------ */
/* 班別範本                                                            */
/* ------------------------------------------------------------------ */

const TemplateSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, "名稱必填").max(30),
  shortName: z.string().trim().min(1, "短名必填").max(2, "短名最多 2 個字"),
  startTime: timeSchema,
  endTime: timeSchema,
  breakMinutes: z.number().int().min(0).max(240),
});

export async function saveShiftTemplateAction(
  input: z.input<typeof TemplateSchema>,
): Promise<PayrollActionResult> {
  const auth = await requireScheduler();
  if (!auth.ok) return fail(auth.error);

  const parsed = TemplateSchema.safeParse(input);
  if (!parsed.success) {
    return fail("有欄位填得不對", parsed.error.flatten().fieldErrors as Record<string, string[]>);
  }
  const d = parsed.data;
  if (d.startTime === d.endTime) {
    return fail("起訖時間不能一樣", { endTime: ["起訖時間不能一樣"] });
  }

  const admin = createServiceClient();
  const row = {
    name: d.name,
    short_name: d.shortName,
    start_time: d.startTime,
    end_time: d.endTime,
    break_minutes: d.breakMinutes,
  };
  const res = d.id
    ? await admin.from("shift_templates").update(row).eq("id", d.id)
    : await admin.from("shift_templates").insert({ ...row, created_by: auth.id });
  if (res.error) {
    if (res.error.code === "42P01" || res.error.code === "PGRST205") {
      return fail("排班資料表還沒建立，請先跟系統管理員說");
    }
    return fail("儲存失敗：" + res.error.message);
  }
  revalidateSchedule();
  return { ok: true };
}

export async function setShiftTemplateActiveAction(input: {
  id: string;
  isActive: boolean;
}): Promise<PayrollActionResult> {
  const auth = await requireScheduler();
  if (!auth.ok) return fail(auth.error);
  const parsed = z.object({ id: z.string().uuid(), isActive: z.boolean() }).safeParse(input);
  if (!parsed.success) return fail("輸入格式錯誤");

  const admin = createServiceClient();
  const { error } = await admin
    .from("shift_templates")
    .update({ is_active: parsed.data.isActive })
    .eq("id", parsed.data.id);
  if (error) return fail("儲存失敗：" + error.message);
  revalidateSchedule();
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* 某人某天的班(整天覆寫)                                                */
/* ------------------------------------------------------------------ */

const DayEntrySchema = z
  .object({
    shiftTemplateId: z.string().uuid().nullable().optional(),
    startTime: z.string().optional(),
    endTime: z.string().optional(),
    caseId: z.string().uuid().nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.shiftTemplateId) return;
    if (!v.startTime || !isValidTime(v.startTime) || !v.endTime || !isValidTime(v.endTime)) {
      ctx.addIssue({ code: "custom", message: "自訂班要填起訖時間（HH:MM）", path: ["startTime"] });
    }
  });

const DaySchema = z.object({
  userId: z.string().uuid(),
  workDate: z.string().refine(isIsoDate, "日期格式錯誤"),
  entries: z.array(DayEntrySchema).max(4, "一天最多 4 段"),
  note: z.string().trim().max(120).optional().or(z.literal("")),
});

/**
 * 設定某人某天的班:整天覆寫(先刪再寫)。entries 空陣列 = 清掉那天。
 * 一天多筆 = 兩頭班;同一班別 / 同一起始時間重複的會自動去掉。
 */
export async function setDayScheduleAction(
  input: z.input<typeof DaySchema>,
): Promise<PayrollActionResult> {
  const auth = await requireScheduler();
  if (!auth.ok) return fail(auth.error);

  const parsed = DaySchema.safeParse(input);
  if (!parsed.success) {
    return fail("有欄位填得不對", parsed.error.flatten().fieldErrors as Record<string, string[]>);
  }
  const d = parsed.data;
  const admin = createServiceClient();

  // 範本要存在且啟用
  const templateIds = Array.from(
    new Set(d.entries.map((e) => e.shiftTemplateId).filter((x): x is string => !!x)),
  );
  if (templateIds.length > 0) {
    const { data: tpl, error } = await admin
      .from("shift_templates")
      .select("id, is_active")
      .in("id", templateIds);
    if (error) return fail("讀取班別失敗：" + error.message);
    const active = new Set((tpl ?? []).filter((t) => t.is_active).map((t) => t.id as string));
    if (templateIds.some((id) => !active.has(id))) return fail("有班別已停用或不存在，請重新選");
  }

  void noteActivity({ target: links.adminPerson(d.userId), detail: `${d.workDate} 的班` });

  const seen = new Set<string>();
  const rows = d.entries
    .map((e) => ({
      user_id: d.userId,
      work_date: d.workDate,
      shift_template_id: e.shiftTemplateId ?? null,
      start_time: e.shiftTemplateId ? null : normalizeTime(e.startTime),
      end_time: e.shiftTemplateId ? null : normalizeTime(e.endTime),
      case_id: e.caseId ?? null,
      note: d.note ? d.note : null,
      created_by: auth.id,
    }))
    .filter((r) => {
      const key = `${r.shift_template_id ?? "custom"}|${r.start_time ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  const { confirmed, error: planErr } = await loadConfirmedPlans(admin, d.workDate, d.workDate);
  if (planErr) return fail("讀取每月班表失敗：" + planErr.message);
  if (confirmed(d.userId, d.workDate)) {
    const { count, error } = await admin
      .from("schedule_entries")
      .select("id", { count: "exact", head: true })
      .eq("user_id", d.userId)
      .eq("work_date", d.workDate);
    if (error) return fail("讀取班表失敗：" + error.message);
    if ((count ?? 0) > 0 !== rows.length > 0) return fail("這個月的班表雙方確認過了，上班日要改請到「出工核對」的每月班表提出改班");
  }

  if (rows.length > 0) {
    const tooLong = await longRunMessage(new Map([[d.userId, [d.workDate]]]));
    if (tooLong) return fail(tooLong);
  }

  const del = await admin
    .from("schedule_entries")
    .delete()
    .eq("user_id", d.userId)
    .eq("work_date", d.workDate);
  if (del.error) {
    if (del.error.code === "42P01" || del.error.code === "PGRST205") {
      return fail("排班資料表還沒建立，請先跟系統管理員說");
    }
    return fail("儲存失敗：" + del.error.message);
  }
  if (rows.length > 0) {
    const ins = await admin.from("schedule_entries").insert(rows);
    if (ins.error) return fail("儲存失敗：" + ins.error.message);
  }

  revalidateSchedule();
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* 整週操作                                                            */
/* ------------------------------------------------------------------ */

const WeekFillSchema = z.object({
  weekStart: z.string().refine(isIsoDate, "日期格式錯誤"),
  shiftTemplateId: z.string().uuid(),
  /** ISO 星期 1–7 */
  weekdays: z.array(z.number().int().min(1).max(7)).min(1),
  userIds: z.array(z.string().uuid()).min(1).max(200),
});

/**
 * 快速排班:把某個班別填進這些人、這些星期幾 — **只填還沒排的日子**,已排的、本人排休的、班表雙方確認過的都不動。
 * 裕民每週一次「全員週一到週五日班」就靠這個。
 */
export async function fillWeekScheduleAction(
  input: z.input<typeof WeekFillSchema>,
): Promise<PayrollActionResult & { inserted?: number }> {
  const auth = await requireScheduler();
  if (!auth.ok) return fail(auth.error);
  const parsed = WeekFillSchema.safeParse(input);
  if (!parsed.success) return fail("輸入格式錯誤");
  const d = parsed.data;

  const admin = createServiceClient();
  const { data: tpl, error: tplErr } = await admin
    .from("shift_templates")
    .select("id, is_active")
    .eq("id", d.shiftTemplateId)
    .maybeSingle();
  if (tplErr) return fail("讀取班別失敗：" + tplErr.message);
  if (!tpl || !tpl.is_active) return fail("班別已停用或不存在");

  const dates = weekDates(d.weekStart).filter((_, i) => d.weekdays.includes(i + 1));
  const [{ data: existing, error: exErr }, dayOffRes, plans] = await Promise.all([
    admin
      .from("schedule_entries")
      .select("user_id, work_date")
      .in("user_id", d.userIds)
      .in("work_date", dates),
    // 排休的日子也跳過(表不存在時當沒有人排休)
    admin
      .from("day_off_requests")
      .select("user_id, off_date")
      .in("user_id", d.userIds)
      .in("off_date", dates),
    loadConfirmedPlans(admin, dates[0], dates[dates.length - 1]),
  ]);
  if (exErr) return fail("讀取班表失敗：" + exErr.message);
  if (plans.error) return fail("讀取每月班表失敗：" + plans.error.message);
  const taken = new Set((existing ?? []).map((e) => `${e.user_id}|${e.work_date}`));
  for (const r of dayOffRes.data ?? []) taken.add(`${r.user_id}|${r.off_date}`);

  const rows = [];
  for (const userId of d.userIds) {
    for (const date of dates) {
      if (taken.has(`${userId}|${date}`) || plans.confirmed(userId, date)) continue;
      rows.push({
        user_id: userId,
        work_date: date,
        shift_template_id: d.shiftTemplateId,
        created_by: auth.id,
      });
    }
  }
  if (rows.length > 0) {
    const added = new Map<string, string[]>();
    for (const r of rows) added.set(r.user_id, [...(added.get(r.user_id) ?? []), r.work_date]);
    const tooLong = await longRunMessage(added);
    if (tooLong) return fail(tooLong);
    const ins = await admin.from("schedule_entries").insert(rows);
    if (ins.error) return fail("儲存失敗：" + ins.error.message);
  }
  revalidateSchedule();
  return { ok: true, inserted: rows.length };
}

const CopyWeekSchema = z.object({
  fromWeekStart: z.string().refine(isIsoDate, "日期格式錯誤"),
  toWeekStart: z.string().refine(isIsoDate, "日期格式錯誤"),
});

/**
 * 複製整週:來源週有排班的人,目標週**整週覆寫**成一樣的;來源週沒排的人、班表雙方確認過的日子不動。
 */
export async function copyWeekScheduleAction(
  input: z.input<typeof CopyWeekSchema>,
): Promise<PayrollActionResult & { copied?: number; users?: number }> {
  const auth = await requireScheduler();
  if (!auth.ok) return fail(auth.error);
  const parsed = CopyWeekSchema.safeParse(input);
  if (!parsed.success) return fail("輸入格式錯誤");
  const { fromWeekStart, toWeekStart } = parsed.data;
  if (fromWeekStart === toWeekStart) return fail("來源週和目標週一樣");

  const admin = createServiceClient();
  const fromDates = weekDates(fromWeekStart);
  const { data: source, error: srcErr } = await admin
    .from("schedule_entries")
    .select("user_id, work_date, shift_template_id, start_time, end_time, case_id, note")
    .in("work_date", fromDates);
  if (srcErr) return fail("讀取來源週失敗：" + srcErr.message);
  if (!source || source.length === 0) return fail("來源週沒有任何排班，沒東西可複製");

  const toDates = weekDates(toWeekStart);
  const { confirmed, error: planErr } = await loadConfirmedPlans(admin, toDates[0], toDates[6]);
  if (planErr) return fail("讀取每月班表失敗：" + planErr.message);
  const offset = Math.round(
    (new Date(`${toWeekStart}T00:00:00Z`).getTime() - new Date(`${fromWeekStart}T00:00:00Z`).getTime()) /
      86_400_000,
  );

  const people = Array.from(new Set(source.map((e) => e.user_id as string)));
  const copied = source.filter((e) => !confirmed(e.user_id as string, addDays(e.work_date as string, offset)));
  if (copied.length === 0) return fail("這一週大家的班表都雙方確認過了，沒有可以複製的");
  const added = new Map<string, string[]>();
  for (const e of copied) {
    const id = e.user_id as string;
    added.set(id, [...(added.get(id) ?? []), addDays(e.work_date as string, offset)]);
  }
  const tooLong = await longRunMessage(added, (id, d) => toDates.includes(d) && !confirmed(id, d));
  if (tooLong) return fail(tooLong);

  const cleared = await Promise.all(
    toDates.map((d) => {
      const ids = people.filter((id) => !confirmed(id, d));
      return ids.length > 0 ? admin.from("schedule_entries").delete().in("user_id", ids).eq("work_date", d) : { error: null };
    }),
  );
  const delErr = cleared.find((r) => r.error)?.error;
  if (delErr) return fail("清目標週失敗：" + delErr.message);

  const rows = copied.map((e) => ({
    user_id: e.user_id as string,
    work_date: addDays(e.work_date as string, offset),
    shift_template_id: (e.shift_template_id as string | null) ?? null,
    start_time: (e.start_time as string | null) ?? null,
    end_time: (e.end_time as string | null) ?? null,
    case_id: (e.case_id as string | null) ?? null,
    note: (e.note as string | null) ?? null,
    created_by: auth.id,
  }));
  const ins = await admin.from("schedule_entries").insert(rows);
  if (ins.error) return fail("寫入目標週失敗：" + ins.error.message);

  revalidateSchedule();
  return { ok: true, copied: rows.length, users: added.size };
}
