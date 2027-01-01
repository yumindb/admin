"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { taipeiDay } from "@/lib/attendance/punch";
import { todayLocalDate } from "@/lib/daily-log";
import { hasOpenLeaving } from "@/lib/leaving/data";
import { LEAVING_NO_REQUEST } from "@/lib/leaving/types";
import { links } from "@/lib/links";
import { noteActivity } from "@/lib/monitor/server";
import { requirePerm } from "@/lib/perms/server";
import {
  ADVANCE_REASON_MAX,
  advancePlan,
  advanceProblem,
  movePlan,
  needsPlan,
  planNotes,
  planText,
  type PlanRow,
} from "@/lib/requests/advance";
import { ALLOWANCES, allowanceOf, byReceipt, checkAllowance, paidAmount, reasonForEmployee } from "@/lib/requests/allowance";
import { recheckAllowance } from "@/lib/requests/recheck";
import {
  HR_BUCKET,
  canHandleRequests,
  firstOpenMonth,
  isMissingRequests,
  leftToDeduct,
  loadAdvanceStatus,
  loadAllowanceContext,
  loadRequestDetail,
  type MoveLog,
} from "@/lib/requests/data";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 預支薪水、津貼申請(migration-2.62)。寫入都是資料庫的函式,只有 service role 能呼叫;
 * 這裡先驗登入、權限、規則,「輪到誰簽」由資料庫再驗一次。
 *
 * ⚠ 回給員工的訊息不能帶預支比例、津貼門檻的數字。
 */

export type RequestResult = { ok: true } | { ok: false; error: string };
export type SubmitResult = { ok: true; id: string } | { ok: false; error: string };
type Me = Awaited<ReturnType<typeof requirePerm>>;

type DbError = { code?: string; message: string };
function dbMessage(e: DbError, what: string): string {
  if (e.code === "YM010") return e.message;
  if (e.code === "YM001") return "那個月的薪資已經結算鎖定，請重新整理再試";
  if (isMissingRequests(e)) return "申請單的資料表還沒建立，請先跟系統管理員說";
  console.error(`[requests] ${what}失敗:`, e.message);
  return `${what}失敗，請再試一次`;
}
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "權限不足");
const fail = (error: string) => ({ ok: false as const, error });

const NOT_LISTED = "你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上";
const APPLICANTS = ["field_assistant", "site_supervisor", "office_staff"];

async function applicant(): Promise<Me> {
  const me = await requirePerm("mod.requests");
  if (!APPLICANTS.includes(me.role)) throw new Error("這個帳號不能送申請");
  if (await hasOpenLeaving(me.id)) throw new Error(LEAVING_NO_REQUEST);
  return me;
}

/** 可以按已匯款、改扣款、取消核准的人 */
async function handler(): Promise<Me> {
  const me = await requirePerm("mod.requests");
  if (!(await canHandleRequests(me))) throw new Error("這個動作只有會計和可處理薪資的人能做");
  return me;
}

/** 自己的錢自己改 → 請別人做;核定人不受限 */
function ownMoney(me: Me, applicantId: string): string | null {
  return me.role !== "owner" && me.id === applicantId ? "這張是你自己的，請核定人處理" : null;
}

function done(id: string) {
  void noteActivity({ target: links.request(id) });
  revalidatePath("/", "layout"); // 導覽列的數字、加減項、月結都會變
}

/* ------------------------------------------------------------------ */
/* 預支                                                                 */
/* ------------------------------------------------------------------ */

const Money = z.number().int().min(0).max(10_000_000);

/** 填金額時問一次:要不要寫還款計畫、會怎麼扣。不回傳任何門檻數字 */
export async function previewAdvanceAction(input: {
  amount: number;
  per: number;
}): Promise<{ ok: true; needPlan: boolean; plan: string } | { ok: false; error: string }> {
  try {
    const me = await applicant();
    const parsed = z.object({ amount: Money, per: Money }).safeParse(input);
    if (!parsed.success) return fail("金額太大了，請再確認");
    const { amount, per } = parsed.data;
    const s = await loadAdvanceStatus(me.id);
    if (!s) return fail(NOT_LISTED);
    if (amount <= 0) return { ok: true, needPlan: false, plan: "" };
    const needPlan = needsPlan(amount, s.owed, s.limit);
    const each = needPlan ? per : amount;
    return { ok: true, needPlan, plan: each > 0 && each <= amount ? planText(advancePlan(amount, each, s.startMonth)) : "" };
  } catch (e) {
    return fail(message(e));
  }
}

const AdvanceSchema = z.object({
  amount: Money,
  per: Money,
  reason: z.string().trim().max(ADVANCE_REASON_MAX, `原因最多 ${ADVANCE_REASON_MAX} 個字`),
  /** 簽名前看到的扣回方式;送出時重算,不一樣就請他再看一次 */
  seenPlan: z.string().max(300),
  agree: z.tuple([z.literal(true), z.literal(true)], { message: "兩項都要勾同意" }),
  signature: z
    .string()
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, "還沒簽名")
    .max(300_000, "簽名圖太大，請清除重簽"),
});

export async function submitAdvanceAction(input: z.input<typeof AdvanceSchema>): Promise<SubmitResult> {
  let path: string | null = null;
  const db = createServiceClient();
  try {
    const me = await applicant();
    const parsed = AdvanceSchema.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "有欄位填得不對，請再檢查一次");
    const d = parsed.data;
    const s = await loadAdvanceStatus(me.id);
    if (!s) return fail(NOT_LISTED);
    if (!s.active || !s.settings.requests.advance_open) return fail("目前尚未符合申請資格，請洽管理處");
    if (s.busy) return fail("已經有一張在處理，等那張結束再申請");
    const needPlan = needsPlan(d.amount, s.owed, s.limit);
    const problem = advanceProblem({ amount: d.amount, reason: d.reason, needPlan, per: d.per });
    if (problem) return fail(problem);
    const per = needPlan ? d.per : d.amount;
    const plan = advancePlan(d.amount, per, s.startMonth);
    if (planText(plan) !== d.seenPlan) return fail("扣回的方式剛剛有變，請再看一次再簽名");

    path = `${me.id}/${crypto.randomUUID()}.png`;
    const up = await db.storage
      .from(HR_BUCKET)
      .upload(path, Buffer.from(d.signature.split(",")[1], "base64"), { contentType: "image/png" });
    if (up.error) {
      path = null;
      return fail("簽名存不進去，請再試一次");
    }
    const { data, error } = await db.rpc("submit_hr_request", {
      p_applicant: me.id,
      p_kind: "advance",
      p_data: { amount: d.amount, reason: d.reason, per, over_limit: needPlan, plan, signature_path: path },
    });
    if (error || !data) {
      await db.storage.from(HR_BUCKET).remove([path]);
      return fail(error ? dbMessage(error, "送出") : "送出失敗，請再試一次");
    }
    return submitted(data as string);
  } catch (e) {
    return fail(message(e));
  }
}

function submitted(id: string): SubmitResult {
  after(async () => {
    const { notifyRequestWaiting } = await import("@/lib/notifications/events");
    await notifyRequestWaiting(id, "request_submitted");
  });
  done(id);
  return { ok: true, id };
}

/* ------------------------------------------------------------------ */
/* 津貼                                                                 */
/* ------------------------------------------------------------------ */

const MAX_FILE = 3.5 * 1024 * 1024;

/** 看檔案開頭判斷真正的格式,不信任瀏覽器說的 */
function fileKind(b: Buffer): { ext: string; type: string } | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", type: "image/jpeg" };
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: "png", type: "image/png" };
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return { ext: "webp", type: "image/webp" };
  if (b.toString("latin1", 4, 8) === "ftyp" && /^(hei[cx]|hev|mif1|msf1)/.test(b.toString("latin1", 8, 12))) return { ext: "heic", type: "image/heic" };
  if (b.toString("latin1", 0, 5) === "%PDF-") return { ext: "pdf", type: "application/pdf" };
  return null;
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式不對").refine((v) => !Number.isNaN(Date.parse(v)), "日期格式不對");
const AllowanceSchema = z.object({
  key: z.enum(ALLOWANCES.map((a) => a.key)),
  eventOn: day.optional(),
  receipt: z.coerce.number().int("收據金額要是整數").min(1, "要填收據金額").max(10_000_000, "金額太大了，請再確認").optional(),
  friendId: z.string().uuid("要選介紹誰").optional(),
  note: z.string().trim().max(60, "備註最多 60 個字").optional(),
});

export async function submitAllowanceAction(form: FormData): Promise<SubmitResult> {
  let path: string | null = null;
  const db = createServiceClient();
  try {
    const me = await applicant();
    const text = (k: string) => String(form.get(k) ?? "") || undefined;
    const parsed = AllowanceSchema.safeParse({
      key: text("key"),
      eventOn: text("eventOn"),
      receipt: text("receipt"),
      friendId: text("friendId"),
      note: text("note"),
    });
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "有欄位填得不對，請再檢查一次");
    const d = parsed.data;
    const today = todayLocalDate();
    const ctx = await loadAllowanceContext(me.id, today);
    if (!ctx) return fail(NOT_LISTED);
    if (!ctx.rules.allowance_open) return fail("津貼申請還沒開放");

    const friend = d.key === "refer" ? ctx.friends.find((f) => f.id === d.friendId) : null;
    const file = form.get("file");
    let proof: { ext: string; type: string; body: Buffer } | null = null;
    if (d.key === "refer") {
      if (!friend) return fail("要選介紹誰");
    } else {
      if (!d.eventOn) return fail("要填日期");
      if (!(file instanceof File) || file.size === 0) return fail("要附證明");
      if (file.size > MAX_FILE) return fail("檔案太大，請用 3 MB 以內的照片或 PDF");
      const body = Buffer.from(await file.arrayBuffer());
      const kind = fileKind(body);
      if (!kind) return fail("證明要是照片或 PDF");
      proof = { ...kind, body };
    }
    const r = checkAllowance(
      d.key,
      { person: ctx.person, date: today, eventOn: d.eventOn ?? null, claims: ctx.claims, friend },
      ctx.rules,
    );
    if (!r.ok) return fail(reasonForEmployee(r));
    const needReceipt = byReceipt(d.key, ctx.person.office);
    if (needReceipt && !d.receipt) return fail("要填收據金額");
    const amount = paidAmount(r.amount, needReceipt ? d.receipt! : null);
    if (amount <= 0) return fail("這項津貼的金額還沒設定，請洽會計");

    if (proof) {
      path = `${me.id}/${crypto.randomUUID()}.${proof.ext}`;
      const up = await db.storage.from(HR_BUCKET).upload(path, proof.body, { contentType: proof.type });
      if (up.error) return fail("證明傳不上去，請再試一次");
    }
    const { data, error } = await db.rpc("submit_hr_request", {
      p_applicant: me.id,
      p_kind: "allowance",
      p_data: {
        amount,
        allowance: d.key,
        event_on: d.eventOn ?? today,
        receipt: needReceipt ? d.receipt : null,
        proof_path: path,
        friend_id: friend?.id ?? null,
        friend_stage: r.stage,
        note: d.note ?? null,
      },
    });
    if (error || !data) {
      if (path) await db.storage.from(HR_BUCKET).remove([path]);
      return fail(error ? dbMessage(error, "送出") : "送出失敗，請再試一次");
    }
    return submitted(data as string);
  } catch (e) {
    return fail(message(e));
  }
}

/* ------------------------------------------------------------------ */
/* 簽核、取消                                                            */
/* ------------------------------------------------------------------ */

const DecideSchema = z.object({
  id: z.string().uuid(),
  step: z.enum(["accountant", "deputy", "owner"]),
  approve: z.boolean(),
  comment: z.string().trim().max(500, "意見最多 500 個字").optional(),
});

/** 同意或退回目前這一關。津貼每一關都重算一次:條件變了就不能往下簽,金額變少就用少的 */
export async function decideRequestAction(input: z.input<typeof DecideSchema>): Promise<RequestResult> {
  try {
    const me = await requirePerm("mod.requests");
    const parsed = DecideSchema.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "輸入錯誤");
    const { id, step, approve, comment } = parsed.data;
    if (!approve && (comment ?? "").length < 2) return fail("退回要寫原因（至少 2 個字）");
    const detail = await loadRequestDetail(id);
    if (!detail) return fail("找不到這張申請單");
    const { request } = detail;

    let amount: number | null = null;
    if (approve && request.kind === "allowance") {
      const again = await recheckAllowance(request);
      if (!again.ok) return fail(`現在已經不符合資格（${again.reason}），請按退回`);
      amount = again.amount;
    }
    const { data, error } = await createServiceClient().rpc("decide_hr_request", {
      p_id: id,
      p_actor: me.id,
      p_step: step,
      p_approve: approve,
      p_comment: comment || null,
      p_amount: amount,
      p_item_name: request.allowance ? allowanceOf(request.allowance)!.name : null,
    });
    if (error) return fail(dbMessage(error, "簽核"));

    const next = data as string;
    after(async () => {
      const { notifyRequestResolved, notifyRequestWaiting } = await import("@/lib/notifications/events");
      if (next === "approved" || next === "rejected") {
        await notifyRequestResolved(id, next, me.id);
        if (next === "approved" && request.kind === "advance") await notifyRequestWaiting(id, "request_to_pay");
      } else await notifyRequestWaiting(id, "request_advanced");
    });
    done(id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

export async function cancelRequestAction(input: { id: string }): Promise<RequestResult> {
  try {
    const me = await requirePerm("mod.requests");
    const id = z.string().uuid().safeParse(input.id);
    if (!id.success) return fail("找不到這張申請單");
    const db = createServiceClient();
    const { error } = await db.rpc("cancel_hr_request", { p_id: id.data, p_actor: me.id });
    if (error) return fail(dbMessage(error, "取消"));
    // 取消的單沒有人要看證明了 → 檔案一起刪(預支的簽名留著,那是單子的一部分)
    const { data } = await db.from("hr_requests").select("proof_path").eq("id", id.data).maybeSingle();
    if (data?.proof_path) {
      const rm = await db.storage.from(HR_BUCKET).remove([data.proof_path as string]);
      if (!rm.error) await db.from("hr_requests").update({ proof_path: null }).eq("id", id.data);
    }
    done(id.data);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/* ------------------------------------------------------------------ */
/* 會計:匯款、退回、改扣款、還清;取消核准                                    */
/* ------------------------------------------------------------------ */

/** 每一期要寫進加減項的列 */
function toRows(rows: readonly PlanRow[], done = 0) {
  const notes = planNotes(rows, done);
  return rows.map((r, i) => ({ ...r, note: notes[i] }));
}

const PaySchema = z.object({ id: z.string().uuid(), paidOn: day });

export async function payAdvanceAction(input: z.input<typeof PaySchema>): Promise<RequestResult> {
  try {
    const me = await handler();
    const parsed = PaySchema.safeParse(input);
    if (!parsed.success) return fail("要填匯款日期");
    const { id, paidOn } = parsed.data;
    const today = todayLocalDate();
    if (paidOn > today) return fail("匯款日期還沒到");
    const detail = await loadRequestDetail(id);
    const r = detail?.request;
    if (!r || r.kind !== "advance" || r.per === null) return fail("找不到這張預支");
    if (taipeiDay(r.submitted_at) > paidOn) return fail("匯款日期不能早於申請日期");
    if (!r.applicantActive) return fail("這個人已經離職，不能再預支，請退回");
    const plan = advancePlan(r.amount, r.per, await firstOpenMonth(paidOn.slice(0, 7)));
    const { error } = await createServiceClient().rpc("pay_hr_advance", {
      p_id: id,
      p_actor: me.id,
      p_paid_on: paidOn,
      p_rows: toRows(plan),
    });
    if (error) return fail(dbMessage(error, "儲存"));
    after(async () => {
      const { notifyRequestResolved } = await import("@/lib/notifications/events");
      await notifyRequestResolved(id, "paid", me.id);
    });
    done(id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const ReturnSchema = z.object({ id: z.string().uuid(), comment: z.string().trim().min(2, "退回要寫原因（至少 2 個字）").max(500) });

export async function returnAdvanceAction(input: z.input<typeof ReturnSchema>): Promise<RequestResult> {
  try {
    const me = await handler();
    const parsed = ReturnSchema.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "輸入錯誤");
    const { id, comment } = parsed.data;
    const { error } = await createServiceClient().rpc("return_hr_advance", { p_id: id, p_actor: me.id, p_comment: comment });
    if (error) return fail(dbMessage(error, "退回"));
    after(async () => {
      const { notifyRequestResolved } = await import("@/lib/notifications/events");
      await notifyRequestResolved(id, "rejected", me.id);
    });
    done(id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const MoveSchema = z.object({
  id: z.string().uuid(),
  to: z.number().int("金額要是整數").min(0, "金額不能是負的"),
  reason: z.string().trim().min(1, "要寫原因").max(120, "原因最多 120 個字"),
  /** 扣得比原本多時,要勾「本人書面同意」 */
  agreed: z.boolean(),
  /** 畫面上看到的還沒扣的總額 */
  left: z.number().int(),
});

/** 改最近這一期扣多少;剩下的從下個月起照原本每月的金額重排 */
export async function moveDeductionAction(input: z.input<typeof MoveSchema>): Promise<RequestResult> {
  try {
    const me = await handler();
    const parsed = MoveSchema.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "輸入錯誤");
    const { id, to, reason, agreed, left } = parsed.data;
    const detail = await loadRequestDetail(id);
    if (!detail || detail.request.per === null) return fail("找不到這張預支");
    const own = ownMoney(me, detail.request.applicant_id);
    if (own) return fail(own);
    const open = detail.deductions.filter((d) => !d.locked);
    if (open.length === 0) return fail("已經沒有還沒扣的了");
    if (leftToDeduct(detail.deductions) !== left) return fail("還沒扣的金額剛剛有變，請重新整理再改");
    if (to > left) return fail(`最多 ${left.toLocaleString("zh-TW")} 元`);
    const from = open[0].amount;
    if (to === from) return fail("金額沒有改");
    if (to > from && !agreed) return fail("扣得比原本多，要本人書面同意");
    const next = movePlan({ open, per: detail.request.per, to, active: detail.request.applicantActive });
    const log: MoveLog = { month: open[0].month, from, to, reason, on: todayLocalDate(), by: me.fullName ?? "" };
    const { error } = await createServiceClient().rpc("move_hr_deduction", {
      p_id: id,
      p_actor: me.id,
      p_left: left,
      p_rows: toRows(next.rows, detail.deductions.length - open.length),
      p_due: next.due,
      p_log: [log],
    });
    if (error) return fail(dbMessage(error, "儲存"));
    done(id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 離職後不夠扣、本人另外還的錢已經收到 */
export async function clearDueAction(input: { id: string }): Promise<RequestResult> {
  try {
    const me = await handler();
    const id = z.string().uuid().safeParse(input.id);
    const detail = id.success ? await loadRequestDetail(id.data) : null;
    if (!detail) return fail("找不到這張預支");
    const own = ownMoney(me, detail.request.applicant_id);
    if (own) return fail(own);
    const log: MoveLog = { from: detail.request.due, to: 0, reason: "本人已還清", on: todayLocalDate(), by: me.fullName ?? "" };
    const { error } = await createServiceClient().rpc("clear_hr_due", { p_id: detail.request.id, p_actor: me.id, p_log: [log] });
    if (error) return fail(dbMessage(error, "儲存"));
    done(detail.request.id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 取消核准:加項拿掉,回到核定人那一關 */
export async function undoAllowanceAction(input: { id: string }): Promise<RequestResult> {
  try {
    const me = await handler();
    const id = z.string().uuid().safeParse(input.id);
    const detail = id.success ? await loadRequestDetail(id.data) : null;
    if (!detail) return fail("找不到這張申請單");
    const own = ownMoney(me, detail.request.applicant_id);
    if (own) return fail(own);
    const { error } = await createServiceClient().rpc("undo_hr_allowance", { p_id: detail.request.id, p_actor: me.id });
    if (error) return fail(dbMessage(error, "取消核准"));
    done(detail.request.id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}
