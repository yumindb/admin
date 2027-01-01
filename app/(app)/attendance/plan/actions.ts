"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { personIMayConfirm, requireChecker } from "@/lib/day-check/checker";
import { loadEmployeeNames } from "@/lib/employees";
import { links } from "@/lib/links";
import { noteActivity } from "@/lib/monitor/server";
import { isIsoDate, shortDateLabel } from "@/lib/payroll/schedule";
import { CHANGE_REASON_MAX, checkChange, checkPlan, type OpenChange } from "@/lib/payroll/shift-plan";
import { isMonthKey } from "@/lib/payroll/work-hours-data";
import { requirePerm } from "@/lib/perms/server";
import { loadPlanDetail, plansOwnShifts, type PlanDetail } from "@/lib/shift-plan/data";
import { CHANGE_COLUMNS, isMissingShiftPlan, type ChangeRow } from "@/lib/shift-plan/rows";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 日薪人員每個月自己排班(migration-2.70)。
 *   本人:送出班表、提出改班、回覆公司提的改班。
 *   主管(出工核對裡可以確認這個人的):確認 / 退回班表、提出改班、回覆員工提的改班。
 * 規則在這裡重算一次,不信任畫面;決定與改班表在資料庫同一筆交易。
 */
export type ShiftPlanResult = { ok: true } | { ok: false; error: string };

const fail = (error: string) => ({ ok: false as const, error });
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "權限不足");

function dbMessage(e: { code?: string; message: string }, what: string): string {
  if (isMissingShiftPlan(e)) return "自己排班的資料表還沒建立，請先跟系統管理員說";
  if (e.code === "YM010") return e.message;
  if (e.code === "23505") return "剛剛已經送出過了，請重新整理";
  console.error(`[shift-plan] ${what}失敗:`, e.message);
  return `${what}失敗，請再試一次`;
}

function done(target: string) {
  void noteActivity({ target });
  revalidatePath("/", "layout");
}

const month = z.string().refine(isMonthKey, "月份不對");
const date = z.string().refine(isIsoDate, "日期不對");
const id = z.string().uuid();
const holidaySet = (p: PlanDetail) => new Set(p.holidays.map((h) => h.date));

/* ---------------- 每個月的班表 ---------------- */

const Send = z.object({
  month,
  days: z.array(date).max(31),
  /** 勾過「國定假日我同意上班」 */
  holidayOk: z.boolean(),
  /** 勾過「這是我自己排的」 */
  own: z.literal(true, { message: "請先勾「這是我自己排的」" }),
});

export async function sendPlanAction(input: { month: string; days: string[]; holidayOk: boolean; own: boolean }): Promise<ShiftPlanResult> {
  try {
    const actor = await requirePerm("mod.attendance");
    const parsed = Send.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "有欄位填得不對");
    const d = parsed.data;
    if (!(await plansOwnShifts(actor.id, d.month))) return fail("你不用自己排班。月薪人員照公司行事曆，其他人由辦公室排");
    const plan = await loadPlanDetail(actor.id, d.month);
    if (!plan.inRange) return fail("這個月份現在不能排");
    if (plan.status !== "open") return fail(plan.status === "sent" ? "已經送出了，要改請主管先退回" : "班表已經確認，要改請用「改班」");
    const holidays = holidaySet(plan);
    const problem = checkPlan(d.days, { ...plan, holidays });
    if (problem) return fail(problem);
    const onHoliday = d.days.filter((x) => holidays.has(x));
    if (onHoliday.length > 0 && !d.holidayOk) return fail("國定假日要上班，請先勾同意");

    const db = createServiceClient();
    const row = {
      from_date: plan.from,
      days: [...d.days].sort(),
      holiday_ok: onHoliday.sort(),
      status: "sent",
      sent_at: new Date().toISOString(),
      decided_by: null,
      decided_at: null,
      note: null,
    };
    const res = plan.id
      ? await db.from("shift_plans").update(row).eq("id", plan.id).eq("status", "draft").select("id").maybeSingle()
      : await db.from("shift_plans").insert({ ...row, user_id: actor.id, month: d.month }).select("id").single();
    if (res.error) return fail(dbMessage(res.error, "送出"));
    if (!res.data) return fail("剛剛已經送出過了，請重新整理");
    done(links.myPlan(d.month));
    const planId = res.data.id as string;
    after(async () => {
      const { notifyShiftPlanSent } = await import("@/lib/notifications/events");
      await notifyShiftPlanSent({ planId, userId: actor.id, name: await nameOf(actor.id), month: d.month, days: d.days.length });
    });
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const Decide = z.object({ id, ok: z.boolean(), note: z.string().trim().max(200).optional() });

/** 主管確認 / 退回 */
export async function decidePlanAction(input: z.input<typeof Decide>): Promise<ShiftPlanResult> {
  try {
    const me = await requireChecker();
    const parsed = Decide.safeParse(input);
    if (!parsed.success) return fail("原因最多 200 個字");
    const { ok, note } = parsed.data;
    const db = createServiceClient();
    const { data, error } = await db.from("shift_plans").select("user_id, month, days").eq("id", parsed.data.id).maybeSingle();
    if (error) return fail(dbMessage(error, "讀取班表"));
    if (!data) return fail("找不到這張班表，請重新整理");
    const person = await personIMayConfirm(me, data.user_id as string);
    const m = data.month as string;
    if (ok) {
      // 送出之後前後月份可能又變了,再算一次
      const plan = await loadPlanDetail(person.id, m);
      const problem = plan.status === "sent" ? checkPlan(plan.days, { ...plan, from: `${m}-01`, holidays: holidaySet(plan) }) : null;
      if (problem) return fail(`${problem}。請退回讓本人改`);
    }
    const res = await db.rpc("decide_shift_plan", { p_id: parsed.data.id, p_actor: me.id, p_ok: ok, p_note: note ?? null });
    if (res.error) return fail(dbMessage(res.error, ok ? "確認" : "退回"));
    done(links.shiftPlan(person.id, m));
    after(async () => {
      const { notifyShiftPlanDecided } = await import("@/lib/notifications/events");
      await notifyShiftPlanDecided({ planId: parsed.data.id, userId: person.id, month: m, ok, note: ok ? null : (note ?? null), actorId: me.id });
    });
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/* ---------------- 改班 ---------------- */

const Ask = z.object({
  /** 主管提出的才帶;沒帶 = 改自己的 */
  userId: id.optional(),
  date,
  toWork: z.boolean(),
  reason: z.string().trim().min(2, "請寫原因").max(CHANGE_REASON_MAX, `原因最多 ${CHANGE_REASON_MAX} 個字`),
});

const pendingOf = (plan: PlanDetail): OpenChange[] =>
  plan.changes.filter((c) => c.status === "pending").map((c) => ({ work_date: c.date, to_work: c.toWork }));

export async function askChangeAction(input: z.input<typeof Ask>): Promise<ShiftPlanResult> {
  try {
    const parsed = Ask.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "有欄位填得不對");
    const d = parsed.data;
    let userId: string;
    let actorId: string;
    if (d.userId) {
      const me = await requireChecker();
      userId = (await personIMayConfirm(me, d.userId)).id;
      actorId = me.id;
    } else {
      actorId = userId = (await requirePerm("mod.attendance")).id;
    }
    const m = d.date.slice(0, 7);
    const plan = await loadPlanDetail(userId, m);
    if (plan.status !== "confirmed") return fail("這個月的班表還沒確認，不用走改班");
    if (plan.changes.some((c) => c.status === "pending" && c.date === d.date)) return fail("那天已經有改班在等同意");
    const problem = checkChange(d.date, d.toWork, { ...plan, holidays: holidaySet(plan) }, pendingOf(plan));
    if (problem) return fail(problem);
    const side = d.userId ? "company" : "employee";
    const res = await createServiceClient()
      .from("shift_changes")
      .insert({ user_id: userId, work_date: d.date, to_work: d.toWork, side, reason: d.reason, asked_by: actorId })
      .select("id")
      .single();
    if (res.error) return fail(res.error.code === "23505" ? "那天已經有改班在等同意" : dbMessage(res.error, "送出改班"));
    done(d.userId ? links.shiftPlan(userId, m) : links.myPlan(m));
    const changeId = res.data.id as string;
    after(async () => {
      const { notifyShiftChangeAsked } = await import("@/lib/notifications/events");
      await notifyShiftChangeAsked({ changeId, userId, name: await nameOf(userId), text: changeText(d.date, d.toWork), month: m, reason: d.reason, side, actorId });
    });
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 讀出這個改班,並確認來的人是那一邊的:mine = 提出的那一邊、other = 要回覆的那一邊 */
async function openChange(changeId: string, want: "mine" | "other"): Promise<{ row: ChangeRow; actorId: string } | string> {
  const { data: row, error } = await createServiceClient().from("shift_changes").select(CHANGE_COLUMNS).eq("id", changeId).maybeSingle<ChangeRow>();
  if (error) return dbMessage(error, "讀取改班");
  if (!row) return "找不到這個改班，請重新整理";
  if (row.status !== "pending") return "這個改班已經處理過了，請重新整理";
  if ((row.side === "employee") === (want === "mine")) {
    const actor = await requirePerm("mod.attendance");
    return actor.id === row.user_id ? { row, actorId: actor.id } : want === "mine" ? "只有提出的人可以收回" : "要本人同意才能改";
  }
  const me = await requireChecker();
  await personIMayConfirm(me, row.user_id);
  return { row, actorId: me.id };
}

/** 對方同意 / 不同意 */
export async function decideChangeAction(input: z.input<typeof Decide>): Promise<ShiftPlanResult> {
  try {
    const parsed = Decide.safeParse(input);
    if (!parsed.success) return fail("原因最多 200 個字");
    const { ok, note } = parsed.data;
    const found = await openChange(parsed.data.id, "other");
    if (typeof found === "string") return fail(found);
    const { row, actorId } = found;
    const m = row.work_date.slice(0, 7);
    if (ok) {
      const plan = await loadPlanDetail(row.user_id, m);
      const problem = plan.days.includes(row.work_date) === row.to_work ? null : checkChange(row.work_date, row.to_work, { ...plan, holidays: holidaySet(plan) }, []);
      if (problem) return fail(`${problem}。請按不同意`);
    }
    const res = await createServiceClient().rpc("decide_shift_change", { p_id: row.id, p_actor: actorId, p_ok: ok, p_note: note ?? null });
    if (res.error) return fail(dbMessage(res.error, "回覆改班"));
    done(actorId === row.user_id ? links.myPlan(m) : links.shiftPlan(row.user_id, m));
    after(async () => {
      const { data } = await createServiceClient().from("shift_changes").select("asked_by").eq("id", row.id).maybeSingle();
      const to = (data?.asked_by as string | null) ?? null;
      if (!to) return;
      const { notifyShiftChangeDecided } = await import("@/lib/notifications/events");
      await notifyShiftChangeDecided({
        changeId: row.id,
        to,
        text: changeText(row.work_date, row.to_work),
        name: row.side === "company" ? await nameOf(row.user_id) : null,
        path: row.side === "company" ? links.shiftPlan(row.user_id, m) : links.myPlan(m),
        ok,
        note: note || null,
        actorId,
      });
    });
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 提出的那一邊收回還沒回覆的改班 */
export async function cancelChangeAction(input: { id: string }): Promise<ShiftPlanResult> {
  try {
    const parsed = z.object({ id }).safeParse(input);
    if (!parsed.success) return fail("找不到這個改班，請重新整理");
    const found = await openChange(parsed.data.id, "mine");
    if (typeof found === "string") return fail(found);
    const { row, actorId } = found;
    const res = await createServiceClient()
      .from("shift_changes")
      .update({ status: "cancelled", decided_by: actorId, decided_at: new Date().toISOString() })
      .eq("id", row.id)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();
    if (res.error) return fail(dbMessage(res.error, "收回"));
    if (!res.data) return fail("這個改班已經處理過了，請重新整理");
    const m = row.work_date.slice(0, 7);
    done(actorId === row.user_id ? links.myPlan(m) : links.shiftPlan(row.user_id, m));
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const changeText = (d: string, toWork: boolean) => `${shortDateLabel(d)} 改成${toWork ? "上班" : "不上班"}`;

async function nameOf(userId: string): Promise<string> {
  return (await loadEmployeeNames([userId])).get(userId) ?? "員工";
}
