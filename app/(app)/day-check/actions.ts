"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { loadMyPunches } from "@/lib/attendance/my-punches";
import { taipeiClock, taipeiDay } from "@/lib/attendance/punch";
import { todayLocalDate } from "@/lib/daily-log";
import { personIMayConfirm, requireChecker } from "@/lib/day-check/checker";
import { isMissingDayCheck, loadCheckPeople, loadFactsFor } from "@/lib/day-check/data";
import { canConfirm, confirmDay, dayChoices, isStale, punchFits } from "@/lib/day-check/rules";
import { links } from "@/lib/links";
import { noteActivity } from "@/lib/monitor/server";
import { isIsoDate, shortDateLabel, tooLongRun, addDays, MAX_RUN_DAYS, weekDates, weekStartOf } from "@/lib/payroll/schedule";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 出工核對(migration-2.68):主管確認出工、判回報、核准補打卡、處理沒排班來上班。
 * 每一個動作都重新確認「我可不可以確認這個人」;天數與加班由伺服器照打卡重算,不收畫面傳來的數字。
 */
export type DayCheckResult = { ok: true; saved?: number; skipped?: string[] } | { ok: false; error: string };

const fail = (error: string) => ({ ok: false as const, error });
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "權限不足");

function dbMessage(e: { code?: string; message: string }, what: string): string {
  if (isMissingDayCheck(e)) return "出工核對的資料表還沒建立，請先跟系統管理員說";
  if (e.code === "YM001") return "這個月的薪資已經結算鎖定，出勤不能再改";
  if (e.code === "YM010") return e.message;
  console.error(`[day-check] ${what}失敗:`, e.message);
  return `${what}失敗，請再試一次`;
}

function done(target: string) {
  void noteActivity({ target });
  revalidatePath("/", "layout");
}

const date = z.string().refine(isIsoDate, "日期格式錯誤");

/* ---------------- 確認出工 ---------------- */

const Confirm = z.object({
  date,
  entries: z
    .array(
      z.object({
        userId: z.string().uuid(),
        days: z.union([z.literal(0), z.literal(0.5), z.literal(1)]).optional(),
        /** 下班後多待的要算加班 */
        stay: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(200),
});

export async function confirmDaysAction(input: z.input<typeof Confirm>): Promise<DayCheckResult> {
  try {
    const me = await requireChecker();
    const parsed = Confirm.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "有欄位填得不對");
    const { date, entries } = parsed.data;
    if (date > todayLocalDate()) return fail("還沒到的日子不能先確認");
    const ids = entries.map((e) => e.userId);
    const [people, facts] = await Promise.all([loadCheckPeople(ids), loadFactsFor(ids, date)]);
    const byId = new Map(people.map((p) => [p.id, p]));

    const batches = new Map<string, Record<string, unknown>[]>();
    const skipped: string[] = [];
    for (const e of entries) {
      const p = byId.get(e.userId);
      if (!p || !canConfirm(me, p)) return fail("名單裡有不是由你確認的人，請重新整理");
      const f = facts.factsOf(p, date);
      const old = facts.savedDays.get(`${p.id}|${date}`);
      const row = confirmDay(f, { days: e.days, stay: e.stay });
      const again = old?.source === "punch";
      if (
        !row ||
        (dayChoices(f).length > 0 && e.days === undefined) ||
        old?.source === "manual" ||
        old?.source === "log" ||
        (again && !isStale(old, f))
      ) {
        skipped.push(p.name);
        continue;
      }
      const reason = again ? "打卡或加班單後來有變，主管重新確認" : old ? "請假的那天有打卡，主管確認" : "";
      const list = batches.get(reason) ?? [];
      list.push({ user_id: p.id, date, days: row.days, ot_hours: row.ot_hours, sites: row.sites, note: row.note, reported: row.reported });
      batches.set(reason, list);
    }

    let saved = 0;
    for (const [reason, rows] of batches) {
      const { data, error } = await createServiceClient().rpc("save_attendance", {
        p_rows: rows,
        p_actor: me.id,
        p_source: "punch",
        p_reason: reason || null,
        p_strict: true,
      });
      if (error) return fail(dbMessage(error, "確認"));
      saved += Number(data) || 0;
    }
    if (saved > 0) done(links.dayCheck(date));
    return { ok: true, saved, skipped };
  } catch (e) {
    return fail(message(e));
  }
}

/* ---------------- 回報合不合格 ---------------- */

const Judge = z.object({ reportId: z.string().uuid(), passed: z.boolean() });

export async function judgeReportAction(input: z.input<typeof Judge>): Promise<DayCheckResult> {
  try {
    const me = await requireChecker();
    const parsed = Judge.safeParse(input);
    if (!parsed.success) return fail("找不到這份回報，請重新整理");
    const db = createServiceClient();
    const { data: r, error } = await db
      .from("field_reports")
      .select("id, author_id, case_id, note, status, created_at, passed, cases(name)")
      .eq("id", parsed.data.reportId)
      .maybeSingle();
    if (error) return fail(dbMessage(error, "讀取回報"));
    if (!r?.author_id) return fail("找不到這份回報，請重新整理");
    await personIMayConfirm(me, r.author_id as string);
    const passed = parsed.data.passed;
    if (passed && !(r.note as string | null)?.trim()) return fail("這份只有照片、沒有說明，不能算合格");
    const res = await db
      .from("field_reports")
      .update({ passed, judged_by: me.id, judged_at: new Date().toISOString() })
      .eq("id", r.id as string);
    if (res.error) return fail(dbMessage(res.error, "存合不合格"));

    const day = taipeiDay(r.created_at as string);
    const userId = r.author_id as string;
    const site = (r.cases as unknown as { name: string } | null)?.name ?? "工地";
    after(async () => {
      const { refreshReported } = await import("@/lib/day-check/refresh");
      await refreshReported(userId, day);
      if (passed || r.passed === false) return;
      const { notifyReportFailed } = await import("@/lib/notifications/events");
      await notifyReportFailed({
        reportId: r.id as string,
        userId,
        site,
        day: shortDateLabel(day),
        editPath: r.status === "pending" ? links.fieldReportEdit(r.id as string) : links.fieldReportNew(r.case_id as string),
        actorId: me.id,
      });
    });
    done(links.dayCheck(day));
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/* ---------------- 補打卡 ---------------- */

const Decide = z.object({ id: z.string().uuid(), ok: z.boolean(), note: z.string().trim().max(200, "原因最多 200 個字").optional() });

export async function decidePunchRequestAction(input: z.input<typeof Decide>): Promise<DayCheckResult> {
  try {
    const me = await requireChecker();
    const parsed = Decide.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "有欄位填得不對");
    const { id, ok, note } = parsed.data;
    const db = createServiceClient();
    const { data: r, error } = await db.from("punch_requests").select("id, user_id, work_date, in_at, out_at").eq("id", id).maybeSingle();
    if (error) return fail(dbMessage(error, "讀取補打卡"));
    if (!r) return fail("找不到這張申請，請重新整理");
    await personIMayConfirm(me, r.user_id as string);
    if (ok) {
      // 送出之後本人可能又打了卡,放不進去的就不要硬補
      const day = r.work_date as string;
      const events = await loadMyPunches(db, r.user_id as string, `${addDays(day, -1)}T00:00:00+08:00`, `${addDays(day, 2)}T00:00:00+08:00`);
      const fit = punchFits(events, { ...(r.in_at ? { in: r.in_at as string } : {}), ...(r.out_at ? { out: r.out_at as string } : {}) }, Date.now());
      if (!fit.ok) return fail(`補不進去：${fit.error}。請退回，請本人重送`);
    }
    const res = await db.rpc("decide_punch_request", { p_id: id, p_actor: me.id, p_ok: ok, p_note: note || null });
    if (res.error) return fail(dbMessage(res.error, "處理補打卡"));
    after(async () => {
      const { notifyPunchDecided } = await import("@/lib/notifications/events");
      const times = [r.in_at ? `上班 ${taipeiClock(r.in_at as string)}` : "", r.out_at ? `下班 ${taipeiClock(r.out_at as string)}` : ""].filter(Boolean).join("、");
      await notifyPunchDecided({
        requestId: id,
        userId: r.user_id as string,
        text: `${shortDateLabel(r.work_date as string)} ${times}`,
        ok,
        note: note || null,
        actorId: me.id,
      });
    });
    done(links.dayCheck(r.work_date as string));
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/* ---------------- 例假、沒排班來上班 ---------------- */

const Duty = z.object({
  userId: z.string().uuid(),
  date,
  kind: z.enum(["weekly", "unscheduled"]),
  /** swap = 補進班表(改班);ok = 知道了 / 核准那天上班 */
  decision: z.enum(["ok", "swap"]),
});

export async function decideDutyAction(input: z.input<typeof Duty>): Promise<DayCheckResult> {
  try {
    const me = await requireChecker();
    const parsed = Duty.safeParse(input);
    if (!parsed.success) return fail("有欄位填得不對，請重新整理");
    const { userId, date, kind, decision } = parsed.data;
    if (date > todayLocalDate()) return fail("還沒到的日子不能先處理");
    await personIMayConfirm(me, userId);
    const db = createServiceClient();

    if (kind === "unscheduled" && decision === "swap") {
      const week = weekDates(weekStartOf(date));
      const { data: near, error } = await db
        .from("schedule_entries")
        .select("work_date, shift_template_id, start_time, end_time")
        .eq("user_id", userId)
        .gte("work_date", addDays(date, -MAX_RUN_DAYS))
        .lte("work_date", addDays(date, MAX_RUN_DAYS));
      if (error) return fail(dbMessage(error, "讀取班表"));
      if (near?.some((e) => e.work_date === date)) return fail("那天已經排了班，請重新整理");
      const gap = (d: string) => Math.abs(Date.parse(d) - Date.parse(date));
      const like = (near ?? []).filter((e) => week.includes(e.work_date as string)).sort((a, b) => gap(a.work_date as string) - gap(b.work_date as string))[0];
      const run = tooLongRun((near ?? []).map((e) => e.work_date as string), [date]);
      if (run) return fail(`排進班表會連續上班 ${run.days} 天，最多 ${MAX_RUN_DAYS} 天。請選「核准上班」，再到排班表調整其他天`);
      const ins = like
        ? await db.from("schedule_entries").insert({
            user_id: userId,
            work_date: date,
            shift_template_id: like.shift_template_id,
            start_time: like.start_time,
            end_time: like.end_time,
            note: "出工核對改班",
          })
        : await db.rpc("put_on_schedule", { p_user: userId, p_dates: [date], p_actor: me.id });
      if (ins.error) return fail(dbMessage(ins.error, "改班"));
      // 本人來上班了、主管也同意 → 跟其他改班放在同一份紀錄
      const log = await db.from("shift_changes").insert({
        user_id: userId,
        work_date: date,
        to_work: true,
        side: "employee",
        reason: "沒排班那天來上班",
        status: "done",
        asked_by: userId,
        decided_by: me.id,
        decided_at: new Date().toISOString(),
      });
      if (log.error) console.error("[day-check] 留改班紀錄失敗:", log.error.message);
    }
    const { error } = await db
      .from("duty_decisions")
      .upsert({ user_id: userId, work_date: date, kind, decision, decided_by: me.id, decided_at: new Date().toISOString() }, { onConflict: "user_id,work_date" });
    if (error) return fail(dbMessage(error, "存決定"));
    done(links.dayCheck(date));
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}
