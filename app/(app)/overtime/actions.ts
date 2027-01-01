"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { links } from "@/lib/links";
import { noteActivity } from "@/lib/monitor/server";
import { compPayout } from "@/lib/overtime/comp";
import { isMissingOvertime, loadCompPeople, loadOvertimeContext } from "@/lib/overtime/data";
import { MAX_OVERTIME_ROWS, checkOvertime } from "@/lib/overtime/form";
import { compSettleMonth } from "@/lib/overtime/settle";
import { requirePayrollAccess } from "@/lib/payroll/access";
import { payProfileOn } from "@/lib/payroll/pay-profiles";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { requirePerm } from "@/lib/perms/server";
import { createServiceClient } from "@/lib/supabase/server";
import { todayLocalDate } from "@/lib/daily-log";

/**
 * 加班單(migration-2.61)。寫入都是資料庫的函式(submit / decide / cancel_overtime、settle_comp),
 * 只有 service role 能呼叫;這裡先驗登入、權限、規則,「輪到誰簽」由資料庫再驗一次。
 */

export type OvertimeResult = { ok: true } | { ok: false; error: string };

type DbError = { code?: string; message: string };
function dbMessage(e: DbError, what: string): string {
  // YM010 = 函式自己丟出來、寫給人看的句子
  if (e.code === "YM010") return e.message;
  if (e.code === "YM001") return "那個月的薪資剛剛結算鎖定了，請重新整理再試";
  if (isMissingOvertime(e)) return "加班單的資料表還沒建立，請先跟系統管理員說";
  console.error(`[overtime] ${what}失敗:`, e.message);
  return `${what}失敗，請再試一次`;
}
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "權限不足");

const SubmitSchema = z.object({
  note: z.string().trim().max(60, "備註最多 60 個字").optional(),
  rows: z
    .array(
      z.object({
        date: z.string().max(10),
        start: z.number().int().min(0).max(1440),
        end: z.number().int().min(0).max(1440),
        reason: z.string().max(200),
      }),
    )
    .min(1, "至少要有一列")
    .max(MAX_OVERTIME_ROWS, `一張最多 ${MAX_OVERTIME_ROWS} 列`),
});

export async function submitOvertimeAction(
  input: z.input<typeof SubmitSchema>,
): Promise<{ ok: true; id: string } | { ok: false; error: string; rowErrors?: (string | null)[] }> {
  let me: Awaited<ReturnType<typeof requirePerm>>;
  try {
    me = await requirePerm("mod.overtime");
  } catch (e) {
    return { ok: false, error: message(e) };
  }
  const parsed = SubmitSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "有欄位填得不對，請再檢查一次" };
  const { rows, note } = parsed.data;

  let loaded: Awaited<ReturnType<typeof loadOvertimeContext>>;
  try {
    loaded = await loadOvertimeContext(me.id);
  } catch (e) {
    return { ok: false, error: message(e) };
  }
  if (!loaded) return { ok: false, error: "你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上" };

  const checked = checkOvertime(rows, loaded.context);
  if (checked.some((c) => c.error)) {
    return { ok: false, error: "有幾列還不能送，請看紅字", rowErrors: checked.map((c) => c.error) };
  }

  const { data, error } = await createServiceClient().rpc("submit_overtime", {
    p_applicant: me.id,
    p_pay_type: loaded.context.payType,
    p_note: note ?? null,
    p_items: rows.map((r, i) => ({
      work_date: r.date,
      start_min: r.start,
      end_min: r.end,
      kind: checked[i].kind,
      hours: checked[i].hours,
      reason: r.reason.trim(),
      late: checked[i].late,
    })),
  });
  if (error || !data) return { ok: false, error: error ? dbMessage(error, "送出") : "送出失敗，請再試一次" };

  const id = data as string;
  void noteActivity({ target: links.overtime(id) });
  after(async () => {
    const { notifyOvertimeWaiting } = await import("@/lib/notifications/events");
    await notifyOvertimeWaiting(id, true);
  });
  revalidatePath("/overtime");
  return { ok: true, id };
}

const DecideSchema = z.object({
  id: z.string().uuid(),
  step: z.enum(["lead", "deputy", "owner"]),
  approve: z.boolean(),
  comment: z.string().trim().max(500, "意見最多 500 個字").optional(),
});

/** 通過或退回目前這一關。step = 畫面上看到的那一關,中間有人先簽了就會擋下來 */
export async function decideOvertimeAction(input: z.input<typeof DecideSchema>): Promise<OvertimeResult> {
  let me: Awaited<ReturnType<typeof requirePerm>>;
  try {
    me = await requirePerm("mod.overtime");
  } catch (e) {
    return { ok: false, error: message(e) };
  }
  const parsed = DecideSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "輸入錯誤" };
  const { id, step, approve, comment } = parsed.data;
  if (!approve && (comment ?? "").length < 2) return { ok: false, error: "退回要寫原因（至少 2 個字）" };

  const { data, error } = await createServiceClient().rpc("decide_overtime", {
    p_id: id,
    p_actor: me.id,
    p_step: step,
    p_approve: approve,
    p_comment: comment || null,
  });
  if (error) return { ok: false, error: dbMessage(error, "簽核") };

  const next = data as string;
  void noteActivity({ target: links.overtime(id) });
  after(async () => {
    const { notifyOvertimeResolved, notifyOvertimeWaiting } = await import("@/lib/notifications/events");
    if (next === "approved") {
      const { data: form } = await createServiceClient()
        .from("overtime_requests")
        .select("applicant_id, overtime_items(work_date)")
        .eq("id", id)
        .maybeSingle<{ applicant_id: string; overtime_items: { work_date: string }[] }>();
      if (form) {
        const { refreshOvertime } = await import("@/lib/day-check/refresh");
        await refreshOvertime(form.applicant_id, form.overtime_items.map((i) => i.work_date), me.id);
      }
    }
    if (next === "approved" || next === "rejected") await notifyOvertimeResolved(id, next, comment, me.id);
    else await notifyOvertimeWaiting(id, false);
  });
  revalidatePath("/", "layout"); // 導覽列的待簽數字
  return { ok: true };
}

export async function cancelOvertimeAction(input: { id: string }): Promise<OvertimeResult> {
  let me: Awaited<ReturnType<typeof requirePerm>>;
  try {
    me = await requirePerm("mod.overtime");
  } catch (e) {
    return { ok: false, error: message(e) };
  }
  const id = z.string().uuid().safeParse(input.id);
  if (!id.success) return { ok: false, error: "找不到這張加班單" };
  const { error } = await createServiceClient().rpc("cancel_overtime", { p_id: id.data, p_actor: me.id });
  if (error) return { ok: false, error: dbMessage(error, "取消") };
  void noteActivity({ target: links.overtime(id.data) });
  revalidatePath("/overtime");
  revalidatePath(links.overtime(id.data));
  return { ok: true };
}

const SettleSchema = z.object({
  userId: z.string().uuid(),
  /** 畫面上看到的金額與月份;跟現在算的不一樣就不寫 */
  amount: z.number().int().min(1),
  month: z.string().regex(/^\d{4}-\d{2}$/),
});

/** 沒休完的補休改發加班費:寫進第一個還沒鎖定的月份的加減項。刪掉那筆加減項,時數就還回去 */
export async function settleCompAction(input: z.input<typeof SettleSchema>): Promise<OvertimeResult> {
  let me: Awaited<ReturnType<typeof requirePayrollAccess>>;
  try {
    me = await requirePayrollAccess();
  } catch (e) {
    return { ok: false, error: message(e) };
  }
  const parsed = SettleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "輸入錯誤" };
  const db = createServiceClient();
  try {
    const settings = await loadPayrollSettings(db);
    const [{ people }, month] = await Promise.all([
      loadCompPeople([parsed.data.userId], settings),
      compSettleMonth(db, settings.new_pay.start_month),
    ]);
    const person = people[0];
    if (!person) return { ok: false, error: "這個人沒有補休" };
    if (person.pendingLeaves > 0) return { ok: false, error: "還有補休假單在簽核中，簽完再結清" };
    const pay = compPayout(
      person.ledger.rows,
      person.payProfiles,
      payProfileOn(person.payProfiles, todayLocalDate())?.amount ?? 0,
      settings.work_rules.monthly_divisor_days,
      settings.work_rules.daily_hours,
    );
    if (pay.lines.length === 0 || pay.amount <= 0) return { ok: false, error: "沒有可以結清的補休" };
    if (pay.amount !== parsed.data.amount || month !== parsed.data.month) {
      return { ok: false, error: "時數或月份剛剛有變，請重新整理再看一次金額" };
    }
    const { error } = await db.rpc("settle_comp", {
      p_user: person.id,
      p_month: month,
      p_amount: pay.amount,
      p_note: `補休 ${pay.hours} 小時沒休完，照加班那天的月薪算`,
      p_lines: pay.lines,
      p_hours: pay.hours,
      p_actor: me.id,
      p_seen: person.payouts,
    });
    if (error) return { ok: false, error: dbMessage(error, "結清") };
    void noteActivity({ detail: `${person.name} ${pay.hours} 小時` });
  } catch (e) {
    return { ok: false, error: message(e) };
  }
  revalidatePath("/overtime");
  revalidatePath("/payroll/items");
  revalidatePath("/payroll/close");
  return { ok: true };
}
