"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { todayLocalDate } from "@/lib/daily-log";
import { noteActivity } from "@/lib/monitor/server";
import { GRADE_REASON_MAX, gradeNotice, gradeState } from "@/lib/payroll/grades";
import { canProposeGrade, isMissingGrades, loadGradeChanges } from "@/lib/payroll/grades-data";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { requirePerm } from "@/lib/perms/server";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 日薪人員的職等(migration-2.67,業主定的規則):協理提出、核定人核定。
 * 核定人自己調的,提出和核定記成同一筆。表本身擋住:一人同時只有一案、處理過的不能改、不能刪。
 */
export type GradeNotice = { name: string; text: string; announce: boolean };
export type GradeResult = { ok: true; notice?: GradeNotice } | { ok: false; error: string };

const fail = (error: string) => ({ ok: false as const, error });
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "權限不足");

function dbMessage(e: { code?: string; message: string }, what: string): string {
  if (isMissingGrades(e)) return "職等的資料表還沒建立，請先跟系統管理員說";
  if (e.code === "23505") return "已經有一案在等核定，先處理那一案";
  if (e.code === "YM010") return e.message;
  console.error(`[grades] ${what}失敗:`, e.message);
  return `${what}失敗，請再試一次`;
}

function done() {
  void noteActivity({ target: "/staff/grades" });
  revalidatePath("/", "layout");
}

const Propose = z.object({
  employeeId: z.string().uuid("要選員工"),
  to: z.number().int().min(1, "要選職等").max(8),
  reason: z.string().trim().min(1, "要寫原因").max(GRADE_REASON_MAX, `原因最多 ${GRADE_REASON_MAX} 個字`),
});

export async function proposeGradeAction(input: z.input<typeof Propose>): Promise<GradeResult> {
  let me: Awaited<ReturnType<typeof requirePerm>>;
  try {
    me = await requirePerm("payroll.totals");
    if (!(await canProposeGrade(me))) return fail("只有協理和核定人可以調整職等");
  } catch (e) {
    return fail(message(e));
  }
  const parsed = Propose.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "有欄位填得不對");
  const { employeeId, to, reason } = parsed.data;

  const db = createServiceClient();
  const today = todayLocalDate();
  const [person, pay, changes] = await Promise.all([
    db.from("employees").select("full_name, is_active").eq("id", employeeId).maybeSingle(),
    db
      .from("employee_pay_profiles")
      .select("id, user_id, employment_type, amount, effective_from, note, created_by, created_at")
      .eq("user_id", employeeId),
    loadGradeChanges(employeeId),
  ]);
  if (!changes) return fail("職等的資料表還沒建立，請先跟系統管理員說");
  if (!person.data || person.data.is_active === false) return fail("找不到這位員工，請重新整理");
  if (payProfileOn((pay.data ?? []) as PayProfile[], today)?.employment_type !== "daily") return fail("只有日薪人員有職等");
  const state = gradeState(changes);
  if (state.pending) return fail("已經有一案在等核定，先處理那一案");
  if (state.grade === to) return fail("現在就是這個職等");

  const owner = me.role === "owner";
  const { data, error } = await db
    .from("grade_changes")
    .insert({
      employee_id: employeeId,
      from_grade: state.grade,
      to_grade: to,
      reason,
      proposed_by: me.id,
      proposed_on: today,
      ...(owner ? { status: "approved", decided_by: me.id, decided_on: today } : {}),
    })
    .select("id")
    .single();
  if (error) return fail(dbMessage(error, "送出"));
  const name = person.data.full_name as string;
  const notice = owner ? { name, ...gradeNotice(name, state.grade, to, today) } : undefined;
  after(async () => {
    const events = await import("@/lib/notifications/events");
    if (notice) await events.messageGradeChanged({ changeId: data.id as string, employeeId, text: notice.text, actorId: me.id });
    else await events.notifyGradeProposed({ changeId: data.id as string, name, to, reason });
  });
  done();
  return { ok: true, notice };
}

const Decide = z.object({ id: z.string().uuid(), approve: z.boolean() });

export async function decideGradeAction(input: z.input<typeof Decide>): Promise<GradeResult> {
  let me: Awaited<ReturnType<typeof requirePerm>>;
  try {
    me = await requirePerm("payroll.totals");
    if (me.role !== "owner") return fail("只有核定人可以核定職等");
  } catch (e) {
    return fail(message(e));
  }
  const parsed = Decide.safeParse(input);
  if (!parsed.success) return fail("資料格式不對，請重新整理再試");
  const { id, approve } = parsed.data;
  const today = todayLocalDate();
  const { data, error } = await createServiceClient()
    .from("grade_changes")
    .update({ status: approve ? "approved" : "rejected", decided_by: me.id, decided_on: today })
    .eq("id", id)
    .eq("status", "pending")
    .select("employee_id, from_grade, to_grade, proposed_by, employee:employees!inner(full_name)")
    .returns<{ employee_id: string; from_grade: number | null; to_grade: number; proposed_by: string | null; employee: { full_name: string } }[]>();
  if (error) return fail(dbMessage(error, approve ? "核定" : "退回"));
  const row = data?.[0];
  if (!row) return fail("這一案剛剛已經有人處理過了，請重新整理");
  const name = row.employee.full_name;
  const notice = approve ? { name, ...gradeNotice(name, row.from_grade, row.to_grade, today) } : undefined;
  after(async () => {
    const events = await import("@/lib/notifications/events");
    await Promise.all([
      notice && events.messageGradeChanged({ changeId: id, employeeId: row.employee_id, text: notice.text, actorId: me.id }),
      row.proposed_by && events.messageGradeDecided({ changeId: id, to: row.proposed_by, name, grade: row.to_grade, approve, actorId: me.id }),
    ]);
  });
  done();
  return { ok: true, notice };
}
