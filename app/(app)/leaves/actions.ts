"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { leaveDayOf } from "@/lib/leave";
import { canBeProxy, canDesignateProxy, isLeaveOver } from "@/lib/leave-proxy";
import { leaveCuts } from "@/lib/leaves/close";
import {
  isMissingLeaves,
  loadClosedMonths,
  loadLeaveContext,
  loadLeaveDetail,
  loadSameDay,
  type LeaveForm,
} from "@/lib/leaves/data";
import {
  KINDS,
  NOTE_MAX,
  OTHER_MAX,
  REASON_MAX,
  attendanceRows,
  checkLeave,
  leaveTitle,
  num,
  overLimit,
  type LeaveInput,
  type LeaveKind,
} from "@/lib/leaves/rules";
import { links } from "@/lib/links";
import { isProxyFeatureReady } from "@/lib/logs/proxy";
import { noteActivity } from "@/lib/monitor/server";
import { addDays } from "@/lib/payroll/schedule";
import { hasPerm, requirePerm } from "@/lib/perms/server";
import { canHandleRequests } from "@/lib/requests/data";
import { HR_BUCKET, readProof, storeProof } from "@/lib/requests/proof";
import { createServiceClient } from "@/lib/supabase/server";
import type { LeaveType, UserRole } from "@/lib/types";

/**
 * 請假(migration-2.65)。寫入都是資料庫的函式,只有 service role 能呼叫;
 * 這裡先驗登入、權限、規則,「輪到誰簽」由資料庫再驗一次。
 *
 * ⚠ 回給員工的訊息不能帶天數上限、給幾成薪(特休、補休還剩多少除外)。
 */

export type LeaveResult = { ok: true; notice?: string } | { ok: false; error: string };
export type SubmitResult = { ok: true; id: string } | { ok: false; error: string };
type Me = Awaited<ReturnType<typeof requirePerm>>;

type DbError = { code?: string; message: string };
function dbMessage(e: DbError, what: string): string {
  if (e.code === "YM010") return e.message;
  if (e.code === "YM001") return "那個月的薪資已經結算鎖定，請重新整理再試";
  if (isMissingLeaves(e)) return "請假的資料表還沒更新，請先跟系統管理員說";
  console.error(`[leaves] ${what}失敗:`, e.message);
  return `${what}失敗，請再試一次`;
}
const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? "有欄位填得不對，請再檢查一次";
const message = (e: unknown) =>
  e instanceof z.ZodError ? firstIssue(e) : e instanceof Error && e.message ? e.message : "權限不足";
const fail = (error: string) => ({ ok: false as const, error });

function done(id: string) {
  void noteActivity({ target: links.leave(id) });
  revalidatePath("/", "layout"); // 導覽列的數字、出勤、月結都會變
}

/* ---------------- 送出、取消 ---------------- */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "要選請假日期").refine((v) => !Number.isNaN(Date.parse(v)), "日期格式不對");
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "時間格式不對");
const SubmitSchema = z.object({
  type: z.string(),
  from: day,
  to: day,
  part: z.enum(["all", "am", "pm", "time"]),
  t1: clock,
  t2: clock,
  otherName: z.string().trim().max(OTHER_MAX, `假別最多 ${OTHER_MAX} 個字`),
  relative: z.enum(["close", "near", "far"]).nullable(),
  stop: z.enum(["parental", "sick", "military", "other"]).nullable(),
  reason: z.string().trim().max(REASON_MAX, `事由最多 ${REASON_MAX} 個字`),
  phone: z.string().trim().max(30, "聯絡電話最多 30 個字"),
  agentId: z.string().uuid("代理人選擇有誤").nullable(),
  agentPhone: z.string().trim().max(30, "代理人電話最多 30 個字"),
  note: z.string().trim().max(NOTE_MAX, `備註最多 ${NOTE_MAX} 個字`),
  proxyId: z.string().uuid("代送日誌的人選擇有誤").nullable(),
});

export async function submitLeaveAction(form: FormData): Promise<SubmitResult> {
  const db = createServiceClient();
  let path: string | null = null;
  try {
    const me = await requirePerm("mod.leaves");
    if (me.role === "owner") return fail("核定人沒有上一層可以簽，不能送假單");
    const text = (k: string) => String(form.get(k) ?? "");
    const or = (k: string) => text(k) || null;
    const parsed = SubmitSchema.safeParse({
      type: text("type"),
      from: text("from"),
      to: text("to"),
      part: text("part"),
      t1: text("t1"),
      t2: text("t2"),
      otherName: text("otherName"),
      relative: or("relative"),
      stop: or("stop"),
      reason: text("reason"),
      phone: text("phone"),
      agentId: or("agentId"),
      agentPhone: text("agentPhone"),
      note: text("note"),
      proxyId: or("proxyId"),
    });
    if (!parsed.success) return fail(firstIssue(parsed.error));
    const d = parsed.data;
    const ctx = await loadLeaveContext(me.id);
    if (!ctx) return fail("你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上");
    const proof = await readProof(form.get("file"));
    const input: LeaveInput = {
      ...d,
      type: d.type as LeaveType,
      part: d.from === d.to ? d.part : "all",
      hasProof: proof !== null,
    };
    const checked = checkLeave(input, ctx.rules);
    if (!checked.ok) return fail(checked.error);
    const { type, span } = checked;
    if (d.proxyId) {
      const problem = await proxyProblem(d.proxyId, me.id, me.role);
      if (problem) return fail(problem);
    }
    const monthly = ctx.rules.payType === "monthly";
    if (monthly && !(await isColleague(db, d.agentId!, me.id))) return fail("代理人要選在職的同事");

    if (proof) path = await storeProof(db, me.id, proof);
    const { data, error } = await db.rpc("submit_leave", {
      p_applicant: me.id,
      p_data: {
        leave_type: type,
        pay_type: ctx.rules.payType,
        date_from: d.from,
        date_to: d.to,
        part: type === "maternity" || type === "unpaid" ? "all" : input.part,
        start_at: span.startAt,
        end_at: span.endAt,
        hours: span.hours,
        other_name: type === "other" ? d.otherName : null,
        relative: type === "bereavement" ? d.relative : null,
        stop_reason: type === "unpaid" ? d.stop : null,
        reason: d.reason,
        phone: d.phone,
        note: d.note,
        agent_id: monthly ? d.agentId : null,
        agent_phone: monthly ? d.agentPhone : null,
        attachment_path: path,
        proxy_id: d.proxyId,
      },
    });
    if (error || !data) {
      if (path) await db.storage.from(HR_BUCKET).remove([path]);
      return fail(error ? dbMessage(error, "送出") : "送出失敗，請再試一次");
    }
    const id = data as string;
    after(async () => {
      const { notifyLeaveWaiting } = await import("@/lib/notifications/events");
      await notifyLeaveWaiting(id, true);
    });
    // 代送日誌從送出就生效(不等核准)— 馬上讓那個人知道
    if (d.proxyId) announceProxyAssigned(id, me.id);
    done(id);
    return { ok: true, id };
  } catch (e) {
    return fail(message(e));
  }
}

async function isColleague(db: ReturnType<typeof createServiceClient>, id: string, me: string): Promise<boolean> {
  if (id === me) return false;
  const { data } = await db.from("employees").select("is_active").eq("id", id).maybeSingle();
  return data?.is_active === true;
}

/** 本人取消:還沒有人簽之前 */
export async function cancelLeaveAction(input: { id: string }): Promise<LeaveResult> {
  try {
    const me = await requirePerm("mod.leaves");
    const id = z.string().uuid().parse(input.id);
    const detail = await loadLeaveDetail(id);
    const { error } = await createServiceClient().rpc("cancel_leave", { p_id: id, p_actor: me.id });
    if (error) return fail(dbMessage(error, "取消"));
    if (detail?.form.proxy_id) announceProxyEnded(id, detail.form.proxy_id, "cancelled", me.id);
    done(id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/* ---------------- 判定假別、簽核 ---------------- */

/** 月薪人員寫「其他」的:會計先判定是哪一種,才能往下簽 */
export async function classifyLeaveAction(input: { id: string; kind: LeaveKind }): Promise<LeaveResult> {
  try {
    const me = await requirePerm("mod.leaves");
    const { id, kind } = z.object({ id: z.string().uuid(), kind: z.enum(KINDS, { message: "要選一種假別" }) }).parse(input);
    if (!(await canHandleRequests(me))) return fail("假別由會計判定");
    const form = (await loadLeaveDetail(id))?.form;
    if (!form) return fail("找不到這張假單");
    const ctx = await loadLeaveContext(form.applicant_id, { except: id, payType: form.pay_type });
    if (!ctx) return fail("這個人已經離職，請退回");
    const over = overLimit(kind, form, ctx.rules);
    const { error } = await createServiceClient().rpc("classify_leave", { p_id: id, p_actor: me.id, p_kind: kind, p_over: over });
    if (error) return fail(dbMessage(error, "判定"));
    after(async () => {
      const { notifyLeaveWaiting } = await import("@/lib/notifications/events");
      await notifyLeaveWaiting(id, false);
    });
    done(id);
    return { ok: true, notice: over ? "已判定，但是超過可以請的天數，請退回" : "已判定，可以簽核了" };
  } catch (e) {
    return fail(message(e));
  }
}

const DecideSchema = z.object({
  id: z.string().uuid(),
  /** 畫面上看到的那一關;中間有人先簽了就會擋下來。沒給 = 現在這一關(AI 助理的確認卡) */
  step: z.enum(["lead", "deputy", "owner"]).optional(),
  approve: z.boolean(),
  comment: z.string().trim().max(500, "意見最多 500 個字").optional(),
});

export async function decideLeaveAction(input: z.input<typeof DecideSchema>): Promise<LeaveResult> {
  try {
    const me = await requirePerm("mod.leaves");
    const parsed = DecideSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    const { id, approve, comment } = parsed.data;
    if (!approve && (comment ?? "").length < 2) return fail("退回要寫原因（至少 2 個字）");
    const form = (await loadLeaveDetail(id))?.form;
    if (!form) return fail("找不到這張假單");

    let days: { date: string; note: string }[] = [];
    if (approve) {
      const ctx = await loadLeaveContext(form.applicant_id, { except: id, payType: form.pay_type });
      if (!ctx) return fail("這個人已經離職，請退回");
      days = attendanceRows({ ...form, type: form.leave_type }, ctx.rules, await loadSameDay(form));
    }
    const { data, error } = await createServiceClient().rpc("decide_leave", {
      p_id: id,
      p_actor: me.id,
      p_step: parsed.data.step ?? form.step,
      p_approve: approve,
      p_comment: comment || null,
      p_days: days,
    });
    if (error) return fail(dbMessage(error, "簽核"));

    const next = data as string;
    after(async () => {
      const { messageStopInsurance, notifyLeaveResolved, notifyLeaveWaiting } = await import("@/lib/notifications/events");
      if (next === "approved") await messageStopInsurance(id, me.id);
      if (next === "approved" || next === "rejected") await notifyLeaveResolved(id, next, comment, me.id);
      else await notifyLeaveWaiting(id, false);
    });
    if (next === "rejected" && form.proxy_id) announceProxyEnded(id, form.proxy_id, "rejected", me.id);
    done(id);
    if (next !== "approved") return { ok: true };
    const closed = await loadClosedMonths([...new Set(days.map((d) => d.date.slice(0, 7)))]);
    if (closed.size === 0) return { ok: true };
    // 留一筆待更正:月結重新開啟後,出勤登記會提醒把那幾天補上(同一天已經有待更正的就不重複)
    for (const d of days.filter((x) => closed.has(x.date.slice(0, 7)))) {
      const todo = await createServiceClient()
        .from("attendance_fixes")
        .insert({ user_id: form.applicant_id, work_date: d.date, kind: "todo", reason: `假單核准：${d.note}`, created_by: me.id });
      if (todo.error && todo.error.code !== "23505") console.error("[leave] 記待更正失敗:", todo.error.message);
    }
    return { ok: true, notice: "已核准，但有幾天的月份已鎖定，沒有寫進出勤登記，已列入待更正" };
  } catch (e) {
    return fail(message(e));
  }
}

/* ---------------- 核准之後:會計與可處理薪資的人 ---------------- */

async function handle(id: string): Promise<{ me: Me; form: LeaveForm }> {
  const me = await requirePerm("mod.leaves");
  if (!(await canHandleRequests(me))) throw new Error("這個動作只有會計和可處理薪資的人能做");
  const form = (await loadLeaveDetail(z.string().uuid().parse(id)))?.form;
  if (!form) throw new Error("找不到這張假單");
  if (me.role !== "owner" && form.applicant_id === me.id) throw new Error("這張是你自己的，請核定人處理");
  return { me, form };
}

function changed(id: string, text: string, actorId: string) {
  after(async () => {
    const { notifyLeaveChanged } = await import("@/lib/notifications/events");
    await notifyLeaveChanged(id, text, actorId);
  });
  done(id);
}

/** 撤銷核准:寫進出勤的那幾天、記過的扣項一起拿掉 */
export async function undoLeaveAction(input: { id: string; note: string }): Promise<LeaveResult> {
  try {
    const { me, form } = await handle(input.id);
    const note = z.string().trim().min(2, "撤銷要寫原因（至少 2 個字）").max(200, "原因最多 200 個字").safeParse(input.note);
    if (!note.success) return fail(firstIssue(note.error));
    const { error } = await createServiceClient().rpc("undo_leave", { p_id: form.id, p_actor: me.id, p_note: note.data });
    if (error) return fail(dbMessage(error, "撤銷"));
    await createServiceClient()
      .from("attendance_fixes")
      .update({ done_at: new Date().toISOString() })
      .eq("user_id", form.applicant_id)
      .eq("kind", "todo")
      .is("done_at", null)
      .gte("work_date", form.from)
      .lte("work_date", form.to);
    if (form.proxy_id) announceProxyEnded(form.id, form.proxy_id, "cancelled", me.id);
    changed(form.id, `撤銷核准。${note.data}`, me.id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 留職停薪提前復職 */
export async function returnLeaveAction(input: { id: string; back: string }): Promise<LeaveResult> {
  try {
    const { me, form } = await handle(input.id);
    const back = day.safeParse(input.back);
    if (!back.success) return fail("要選復職日");
    const end = leaveDayOf(form.applicant_role).end;
    const { error } = await createServiceClient().rpc("return_leave", {
      p_id: form.id,
      p_actor: me.id,
      p_back: back.data,
      p_end: `${addDays(back.data, -1)}T${String(Math.floor(end)).padStart(2, "0")}:${end % 1 ? "30" : "00"}:00+08:00`,
    });
    if (error) return fail(dbMessage(error, "存復職日"));
    changed(form.id, `${Number(back.data.slice(5, 7))}/${Number(back.data.slice(8))} 起復職`, me.id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const CutSchema = z
  .array(
    z.object({
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      amount: z.number().int("金額要是整數").min(1, "金額要大於 0"),
    }),
  )
  .min(1, "沒有要記的月份")
  .max(24);

/** 把請假的扣款記進當月的加減項;金額可以比法令上限少,不能多 */
export async function cutLeaveAction(input: { id: string; rows: z.input<typeof CutSchema> }): Promise<LeaveResult> {
  try {
    const { me, form } = await handle(input.id);
    const rows = CutSchema.safeParse(input.rows);
    if (!rows.success) return fail(firstIssue(rows.error));
    const ctx = await loadLeaveContext(form.applicant_id, { except: form.id, payType: form.pay_type });
    if (!ctx) return fail("這個人已經離職，請到「加減項與勞健保」處理");
    const plan = new Map(
      leaveCuts(form, {
        hiredOn: ctx.rules.annual.hiredOn,
        payProfiles: ctx.person.payProfiles,
        holidays: ctx.rules.holidays,
        ratios: ctx.settings.leave_pay_ratios,
        divisor: ctx.settings.work_rules.monthly_divisor_days,
      }).map((c) => [c.month, c]),
    );
    const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
    const payload = [];
    for (const r of rows.data) {
      const max = plan.get(r.month);
      if (!max) return fail("這張假單那個月不用扣");
      if (r.amount > max.amount) return fail(`${Number(r.month.slice(5))} 月照法令最多可扣 ${max.amount.toLocaleString("zh-TW")} 元`);
      const dates = max.from === max.to ? md(max.from) : `${md(max.from)} 到 ${md(max.to)}`;
      payload.push({ ...r, note: `${leaveTitle({ ...form, other_name: null })} ${num(max.days)} 天（${dates}）` });
    }
    const { error } = await createServiceClient().rpc("cut_leave", { p_id: form.id, p_actor: me.id, p_rows: payload });
    if (error) return fail(dbMessage(error, "記扣項"));
    done(form.id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/* ---------------- 代送施工日誌的人(migration-2.43) ---------------- */

/** 要是在職的現場人員、不能是自己。null = 可以 */
async function proxyProblem(proxyId: string, applicantId: string, applicantRole: UserRole): Promise<string | null> {
  if (!canDesignateProxy(applicantRole)) return "只有工地主任請假可以指定代送日誌的人";
  if (!(await isProxyFeatureReady())) return "代送日誌還沒啟用，請先不選";
  if (proxyId === applicantId) return "代送日誌的人不能選自己";
  const { data } = await createServiceClient().from("profiles").select("role, is_active").eq("id", proxyId).maybeSingle();
  return data?.is_active && canBeProxy(data.role as UserRole) ? null : "代送日誌的人要選在職的現場人員";
}

function announceProxyEnded(id: string, proxyId: string, reason: "cancelled" | "rejected" | "changed" | "removed", actorId: string) {
  after(async () => {
    const events = await import("@/lib/notifications/events");
    await Promise.all([
      events.messageLeaveProxyEnded(id, proxyId, reason, actorId),
      events.notifyLeaveProxyEnded(id, proxyId, reason),
    ]);
  });
}

function announceProxyAssigned(id: string, actorId: string) {
  after(async () => {
    const events = await import("@/lib/notifications/events");
    await Promise.all([events.messageLeaveProxyAssigned(id, actorId), events.notifyLeaveProxyAssigned(id)]);
  });
}

/**
 * 換人 / 取消。請假的主任本人,或看得到全部假單的人(主任臨時聯絡不上時幫忙指定);
 * 假單還有效、請假還沒結束才能改。
 */
export async function updateLeaveProxyAction(input: { requestId: string; proxyId: string | null }): Promise<LeaveResult> {
  try {
    const me = await requirePerm("mod.leaves");
    const { requestId, proxyId } = z
      .object({ requestId: z.string().uuid(), proxyId: z.string().uuid().nullable() })
      .parse(input);
    const form = (await loadLeaveDetail(requestId))?.form;
    if (!form) return fail("找不到這張假單");
    if (form.applicant_id !== me.id && !(await hasPerm(me, "leaves.all"))) {
      return fail("只有請假的主任本人或辦公室可以改代送日誌的人");
    }
    if (form.status !== "pending" && form.status !== "approved") return fail("這張假單已退回或取消，不能再改");
    if (isLeaveOver(form.endAt)) return fail("請假已經結束，不能再改");
    if (proxyId === form.proxy_id) return { ok: true };
    if (proxyId) {
      const problem = await proxyProblem(proxyId, form.applicant_id, form.applicant_role);
      if (problem) return fail(problem);
    }
    // 讀完到寫入之間被退回 / 取消就不寫
    const { data, error } = await createServiceClient()
      .from("leave_requests")
      .update({ proxy_id: proxyId })
      .eq("id", requestId)
      .in("status", ["pending", "approved"])
      .select("id");
    if (error) return fail(dbMessage(error, "更新"));
    if (!data || data.length === 0) return fail("假單剛剛有變動，請重新整理後再試");
    if (form.proxy_id) announceProxyEnded(requestId, form.proxy_id, proxyId ? "changed" : "removed", me.id);
    if (proxyId) announceProxyAssigned(requestId, me.id);
    done(requestId);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}
