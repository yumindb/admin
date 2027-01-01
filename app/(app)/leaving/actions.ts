"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { tryGetActor } from "@/lib/auth/require-role";
import { todayLocalDate } from "@/lib/daily-log";
import { canApplyLeave } from "@/lib/leave";
import { HANDLER_ONLY, canHandleLeaving } from "@/lib/leaving/access";
import { isMissingLeavings, loadAwolPeople, loadLeavingDetail, loadNoShowPeople } from "@/lib/leaving/data";
import { banAccount, closeDueLeavings, respreadAdvances, settlePay } from "@/lib/leaving/settle";
import {
  FIRE_HOW,
  FIRE_REASONS,
  LEAVING_JOB_MAX,
  LEAVING_NOTE_MAX,
  LEAVING_TASKS,
  LEAVING_UNITS,
  fireDays,
  leavingProblem,
  noticeDays,
  totalDebt,
  type Handover,
} from "@/lib/leaving/types";
import { links } from "@/lib/links";
import { noteActivity } from "@/lib/monitor/server";
import { NOTE_AWOL } from "@/lib/payroll/attendance-days";
import { requirePerm } from "@/lib/perms/server";
import { HR_BUCKET } from "@/lib/requests/proof";
import { setAccountActive } from "@/lib/staff/account-active";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 離職申請、簽收、交接、曠職列為離職(migration-2.63)。寫入都是資料庫的函式,只有 service role 能呼叫;
 * 這裡先驗登入與權限,「輪到誰簽收」由資料庫再驗一次。
 */

export type LeavingResult = { ok: true } | { ok: false; error: string };
type Me = Awaited<ReturnType<typeof requirePerm>>;

type DbError = { code?: string; message: string };
function dbMessage(e: DbError, what: string): string {
  if (e.code === "YM010") return e.message;
  if (e.code === "YM001") return "那個月的薪資已經結算鎖定，請重新整理再試";
  if (e.code === "23514") return "離職日不能早於到職日，請先到「人員管理」確認到職日";
  if (isMissingLeavings(e)) return "離職單的資料表還沒建立，請先跟系統管理員說";
  console.error(`[leaving] ${what}失敗:`, e.message);
  return `${what}失敗，請再試一次`;
}
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "權限不足");
const fail = (error: string) => ({ ok: false as const, error });

async function handler(): Promise<Me> {
  const me = await requirePerm("mod.leaving");
  if (!(await canHandleLeaving(me))) throw new Error(HANDLER_ONLY);
  return me;
}

function done(id: string | null) {
  void noteActivity({ target: id ? links.leaving(id) : "/leaving" });
  revalidatePath("/", "layout"); // 導覽列的數字、員工名冊、加減項、月結都會變
}

const Id = z.string().uuid("資料格式不對，請重新整理再試");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式不對").refine((v) => !Number.isNaN(Date.parse(v)), "日期格式不對");
const first = (e: z.ZodError) => e.issues[0]?.message ?? "有欄位填得不對，請再檢查一次";

/* ------------------------------------------------------------------ */
/* 送出                                                                 */
/* ------------------------------------------------------------------ */

const Form = z.object({
  planOn: day,
  job: z.string().trim().max(LEAVING_JOB_MAX, `擔任工作最多 ${LEAVING_JOB_MAX} 個字`),
  reason: z.string(),
  note: z.string().trim().max(LEAVING_NOTE_MAX, `說明最多 ${LEAVING_NOTE_MAX} 個字`),
});

const MySchema = Form.extend({
  signature: z
    .string()
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, "還沒簽名")
    .max(300_000, "簽名圖太大，請清除重簽"),
});

/** 本人送出。簽名就生效,不用公司批准 */
export async function submitMyLeavingAction(input: z.input<typeof MySchema>): Promise<LeavingResult> {
  const db = createServiceClient();
  try {
    const me = await tryGetActor();
    if (!me) return fail("請重新登入");
    if (!canApplyLeave(me.role)) return fail("這個帳號不能送申請");
    const parsed = MySchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const d = parsed.data;
    const today = todayLocalDate();
    const problem = leavingProblem({ appliedOn: today, planOn: d.planOn, reason: d.reason, note: d.note });
    if (problem) return fail(problem);
    const { data: e } = await db.from("employees").select("hired_on, is_active").eq("id", me.id).maybeSingle();
    if (!e?.is_active) return fail("你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上");

    const path = `${me.id}/${crypto.randomUUID()}.png`;
    const up = await db.storage
      .from(HR_BUCKET)
      .upload(path, Buffer.from(d.signature.split(",")[1], "base64"), { contentType: "image/png" });
    if (up.error) return fail("簽名存不進去，請再試一次");
    const { data, error } = await db.rpc("submit_leaving", {
      p_employee: me.id,
      p_data: {
        applied_on: today,
        plan_on: d.planOn,
        job: d.job,
        reason: d.reason,
        note: d.note,
        signature_path: path,
        need_days: noticeDays(e.hired_on as string | null, today),
      },
      p_entered_by: null,
    });
    if (error || !data) {
      await db.storage.from(HR_BUCKET).remove([path]);
      return fail(error ? dbMessage(error, "送出") : "送出失敗，請再試一次");
    }
    notifyWaiting(data as string, "leaving_submitted");
    done(data as string);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

function notifyWaiting(id: string, what: "leaving_submitted" | "leaving_advanced") {
  after(async () => {
    const { notifyLeavingWaiting } = await import("@/lib/notifications/events");
    await notifyLeavingWaiting(id, what);
  });
}

const PaperSchema = Form.extend({ employeeId: z.string().uuid("要選員工"), appliedOn: day });

/** 幫填紙本的人登記(沒有帳號的人也能辦) */
export async function enterLeavingAction(
  input: z.input<typeof PaperSchema>,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const db = createServiceClient();
  try {
    const me = await handler();
    const parsed = PaperSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const d = parsed.data;
    if (d.appliedOn > todayLocalDate()) return fail("提出日期還沒到");
    if (d.employeeId === me.id) return fail("自己的離職單請從「我的資料」送");
    const problem = leavingProblem({ appliedOn: d.appliedOn, planOn: d.planOn, reason: d.reason, note: d.note });
    if (problem) return fail(problem);
    const { data: e } = await db.from("employees").select("hired_on").eq("id", d.employeeId).maybeSingle();
    const { data, error } = await db.rpc("submit_leaving", {
      p_employee: d.employeeId,
      p_data: {
        applied_on: d.appliedOn,
        plan_on: d.planOn,
        job: d.job,
        reason: d.reason,
        note: d.note,
        need_days: noticeDays((e?.hired_on as string | null) ?? null, d.appliedOn),
      },
      p_entered_by: me.id,
    });
    if (error || !data) return fail(error ? dbMessage(error, "送出") : "送出失敗，請再試一次");
    // 最後上班日已經過了的,當場結清
    await closeDueLeavings();
    notifyWaiting(data as string, "leaving_submitted");
    done(data as string);
    return { ok: true, id: data as string };
  } catch (e) {
    return fail(message(e));
  }
}

/* ------------------------------------------------------------------ */
/* 簽收、交接                                                            */
/* ------------------------------------------------------------------ */

const SignSchema = z.object({ id: Id, step: z.enum(["accountant", "deputy", "owner"]) });

export async function signLeavingAction(input: z.input<typeof SignSchema>): Promise<LeavingResult> {
  try {
    const me = await requirePerm("mod.leaving");
    const parsed = SignSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { data, error } = await createServiceClient().rpc("sign_leaving", {
      p_id: parsed.data.id,
      p_actor: me.id,
      p_step: parsed.data.step,
    });
    if (error) return fail(dbMessage(error, "簽收"));
    if (data) notifyWaiting(parsed.data.id, "leaving_advanced");
    done(parsed.data.id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const name = z.string().trim().max(60, "姓名太長");
const HandSchema = z.object({
  id: Id,
  unit: z.enum(LEAVING_UNITS),
  skip: z.boolean(),
  items: z.string().trim().max(300, "移交事項最多 300 個字"),
  note: z.string().trim().max(300, "說明最多 300 個字"),
  debt: z.number().int("金額要是整數").min(0, "金額不能是負的").max(10_000_000, "金額太大了，請再確認"),
  receiver: name,
  boss: name,
});

/** 一個單位的移交 */
export async function saveHandoverAction(input: z.input<typeof HandSchema>): Promise<LeavingResult> {
  try {
    await handler();
    const parsed = HandSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { id, unit, skip, ...h } = parsed.data;
    if (!skip && !h.items && (h.receiver || h.boss || h.debt > 0)) return fail("要寫移交什麼");
    const value: Handover = skip
      ? { skip: true }
      : {
          ...(h.items ? { items: h.items } : {}),
          ...(h.note ? { note: h.note } : {}),
          ...(h.debt > 0 ? { debt: h.debt } : {}),
          ...(h.receiver ? { receiver: h.receiver } : {}),
          ...(h.boss ? { boss: h.boss } : {}),
        };
    return await part(id, "hand", unit, Object.keys(value).length ? value : null);
  } catch (e) {
    return fail(message(e));
  }
}

async function part(id: string, field: "hand" | "tasks", key: string, value: unknown): Promise<LeavingResult> {
  const { error } = await createServiceClient().rpc("set_leaving_part", { p_id: id, p_field: field, p_key: key, p_value: value });
  if (error) return fail(dbMessage(error, "儲存"));
  done(id);
  return { ok: true };
}

const TaskSchema = z.object({ id: Id, task: z.enum(LEAVING_TASKS.map((t) => t.key)), on: z.boolean() });

/** 退保、薪資單、服務證明書辦好了 */
export async function checkLeavingTaskAction(input: z.input<typeof TaskSchema>): Promise<LeavingResult> {
  try {
    await handler();
    const parsed = TaskSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    return await part(parsed.data.id, "tasks", parsed.data.task, parsed.data.on ? todayLocalDate() : null);
  } catch (e) {
    return fail(message(e));
  }
}

const DebtSchema = z.object({ id: Id, agreedOn: day });

/** 未清物:本人書面同意了,記成扣項 */
export async function cutDebtAction(input: z.input<typeof DebtSchema>): Promise<LeavingResult> {
  try {
    const me = await handler();
    const parsed = DebtSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { id, agreedOn } = parsed.data;
    if (agreedOn > todayLocalDate()) return fail("同意的日期還沒到");
    const detail = await loadLeavingDetail(id);
    if (!detail) return fail("找不到這張離職單");
    if (totalDebt(detail.leaving.hand) <= 0) return fail("沒有要扣的未清物");
    const db = createServiceClient();
    const upd = await db.from("leavings").update({ debt_ok_on: agreedOn }).eq("id", id);
    if (upd.error) return fail(dbMessage(upd.error, "儲存"));
    const { error } = await db.rpc("cut_leaving_debt", { p_id: id, p_actor: me.id });
    if (error) return fail(dbMessage(error, "記扣項"));
    done(id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const TrainSchema = z.object({
  id: Id,
  waived: z.boolean(),
  /** 從薪水扣多少;還沒離職 = null */
  cut: z.number().int().min(0).nullable(),
  repaidOn: day.nullable(),
});

/** 公司出錢進修的費用:要不要繳回、從薪水扣多少、其餘的哪天還清 */
export async function setLeavingTrainAction(input: z.input<typeof TrainSchema>): Promise<LeavingResult> {
  try {
    const me = await handler();
    const parsed = TrainSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { id, waived, cut, repaidOn } = parsed.data;
    if (repaidOn && repaidOn > todayLocalDate()) return fail("還清的日期還沒到");
    const { error } = await createServiceClient().rpc("set_leaving_train", {
      p_id: id,
      p_actor: me.id,
      p_waived: waived,
      p_cut: cut,
      p_repaid_on: repaidOn,
    });
    if (error) return fail(dbMessage(error, "儲存"));
    done(id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const DateSchema = z.object({ id: Id, lastOn: day });

/** 雙方講好的最後上班日 */
export async function setLastDayAction(input: z.input<typeof DateSchema>): Promise<LeavingResult> {
  try {
    const me = await handler();
    const parsed = DateSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { id, lastOn } = parsed.data;
    const detail = await loadLeavingDetail(id);
    if (!detail || detail.leaving.status !== "open") return fail("這張單剛剛已經有人處理過了，請重新整理");
    const { leaving, person } = detail;
    if (lastOn === leaving.last_on) return fail("日期沒有改");
    if (lastOn < leaving.applied_on) return fail("最後上班日不能早於提出日期");
    if (person.hiredOn && lastOn < person.hiredOn) return fail("最後上班日不能早於到職日");
    const { error } = await createServiceClient().from("leavings").update({ last_on: lastOn }).eq("id", id).eq("status", "open");
    if (error) return fail(dbMessage(error, "儲存"));
    await closeDueLeavings();
    tellEmployee(id, "date", me.id);
    done(id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

function tellEmployee(id: string, what: "date" | "withdrawn", actorId: string) {
  after(async () => {
    const { messageLeavingChanged } = await import("@/lib/notifications/events");
    await messageLeavingChanged(id, what, actorId);
  });
}

const UndoSchema = z.object({ id: Id, note: z.string().trim().min(2, "要寫原因（至少 2 個字）").max(200, "原因最多 200 個字") });

/** 還沒離職 = 雙方同意撤回;已經離職 = 撤銷,恢復在職 */
export async function undoLeavingAction(input: z.input<typeof UndoSchema>): Promise<LeavingResult> {
  try {
    const me = await handler();
    const parsed = UndoSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { id, note } = parsed.data;
    const detail = await loadLeavingDetail(id);
    if (!detail) return fail("找不到這張離職單");
    const db = createServiceClient();
    const { data, error } = await db.rpc("undo_leaving", { p_id: id, p_actor: me.id, p_note: note });
    if (error) return fail(dbMessage(error, "撤銷"));
    if (data === "left") {
      await banAccount(db, detail.leaving.employee_id, false);
      await respreadAdvances(detail.leaving, me);
    }
    tellEmployee(id, "withdrawn", me.id);
    done(id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/* ------------------------------------------------------------------ */
/* 曠職                                                                 */
/* ------------------------------------------------------------------ */

const ExcuseSchema = z.object({
  employeeId: Id,
  days: z.array(day).min(1, "沒有要改的日子").max(31),
  reason: z.string().trim().min(2, "要寫原因（至少 2 個字）").max(60, "原因最多 60 個字"),
});

/** 有正當理由:那幾天的出勤備註從「曠職」改成原因。已經鎖定的月份改不了 */
export async function excuseAwolAction(input: z.input<typeof ExcuseSchema>): Promise<LeavingResult> {
  try {
    const me = await handler();
    const parsed = ExcuseSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { employeeId, days, reason } = parsed.data;
    if (reason.includes(NOTE_AWOL)) return fail(`原因不能寫「${NOTE_AWOL}」，不然還是會算進去`);
    const { data, error } = await createServiceClient()
      .from("attendance_days")
      .update({ note: reason, updated_by: me.id })
      .eq("user_id", employeeId)
      .eq("days", 0)
      .ilike("note", `%${NOTE_AWOL}%`)
      .in("work_date", days)
      .select("id");
    if (error) return fail(error.code === "YM001" ? "那幾天的薪資已經結算鎖定，要先到月結重新開啟" : dbMessage(error, "儲存"));
    if (!data?.length) return fail("那幾天剛剛已經改過了，請重新整理");
    done(null);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const NoShowSchema = z.object({
  employeeId: Id,
  days: z.array(day).min(1, "要選哪幾天").max(31),
  /** 空的 = 曠職;有寫 = 有正當理由 */
  reason: z.string().trim().max(60, "原因最多 60 個字"),
});

/** 該來沒來的那幾天:登記成曠職,或寫下正當理由。只寫現在還沒有紀錄的日子 */
export async function markNoShowAction(input: z.input<typeof NoShowSchema>): Promise<LeavingResult> {
  try {
    const me = await handler();
    const parsed = NoShowSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { employeeId, days, reason } = parsed.data;
    if (reason !== "" && reason.length < 2) return fail("要寫原因（至少 2 個字）");
    if (reason.includes(NOTE_AWOL)) return fail(`原因不能寫「${NOTE_AWOL}」，不然還是會算進去`);
    const [person] = await loadNoShowPeople(employeeId);
    const open = days.filter((d) => person?.dates.includes(d));
    if (open.length !== days.length) return fail("有幾天剛剛已經登記過了，請重新整理");
    const { error } = await createServiceClient().rpc("save_attendance", {
      p_rows: open.map((date) => ({ user_id: employeeId, date, days: 0, ot_hours: 0, sites: [], note: reason || NOTE_AWOL })),
      p_actor: me.id,
      p_source: "manual",
      p_reason: null,
      p_strict: true,
    });
    if (error) return fail(error.code === "YM001" ? "那幾天的薪資已經結算鎖定，要先到月結重新開啟" : dbMessage(error, "儲存"));
    done(null);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const AccountSchema = z.object({ employeeId: Id, on: z.boolean() });

export async function setAwolAccountAction(input: z.input<typeof AccountSchema>): Promise<LeavingResult> {
  try {
    const me = await handler();
    const parsed = AccountSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const res = await setAccountActive(createServiceClient(), me, parsed.data.employeeId, parsed.data.on);
    if (!res.ok) return res;
    done(null);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const FireSchema = z.object({
  employeeId: Id,
  reason: z.enum(FIRE_REASONS, { message: "要選退職原因" }),
  note: z.string().trim().max(LEAVING_NOTE_MAX, `說明最多 ${LEAVING_NOTE_MAX} 個字`),
  how: z.enum(FIRE_HOW, { message: "要選怎麼通知的" }),
  on: day,
  told: z.literal(true, { message: "要先通知本人，再列為離職" }),
});

/** 列為離職:通知本人的那天就是離職日。曠職的日子不給薪,帳號關掉,同時結清 */
export async function fireAction(
  input: z.input<typeof FireSchema>,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const me = await handler();
    const parsed = FireSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const d = parsed.data;
    if (d.employeeId === me.id) return fail("不能把自己列為離職");
    if (d.reason === "其他" && !d.note) return fail("選「其他」要寫說明");
    const today = todayLocalDate();
    if (d.on > today) return fail("通知日期還沒到");
    const [person] = await loadAwolPeople(d.employeeId, today);
    if (!person) return fail("這個人現在沒有曠職紀錄，請重新整理");
    if (d.reason.includes("曠職") && !person.hit) return fail("曠職天數還沒到，或已經超過 30 天，不能用這個原因");
    const last = (person.hit?.dates ?? person.dates).at(-1)!;
    if (d.on < last) return fail("通知日期不能早於最後一天曠職");
    const db = createServiceClient();
    const days = fireDays(person, d.on);
    const { data: e } = await db.from("profiles").select("role").eq("id", d.employeeId).maybeSingle();
    if (e?.role === "owner") return fail("核定人不能從這裡列為離職");
    const pay = await settlePay(d.employeeId, d.on, { cutDays: days });
    const { data, error } = await db.rpc("fire_employee", {
      p_employee: d.employeeId,
      p_actor: me.id,
      p_data: {
        applied_on: today,
        plan_on: d.on,
        reason: d.reason,
        note: d.note,
        fire: { days, how: d.how },
      },
      p_pay: pay,
    });
    if (error || !data) return fail(error ? dbMessage(error, "列為離職") : "列為離職失敗，請再試一次");
    await banAccount(db, d.employeeId, true);
    done(data as string);
    return { ok: true, id: data as string };
  } catch (e) {
    return fail(message(e));
  }
}
