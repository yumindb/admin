"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { usernameSchema } from "@/lib/auth/username";
import { COMPANIES } from "@/lib/companies";
import { todayLocalDate } from "@/lib/daily-log";
import { noteActivity } from "@/lib/monitor/server";
import { APPROVE_ONLY, DETAILS_ONLY, REVIEW_ONLY, onboardingAccess, type OnboardingAccess } from "@/lib/onboarding/access";
import { dropJoinFiles, loadCurrentDocs, loadDetails, loadEdits, loadOnboarding, logView, missingDocs, type Onboarding } from "@/lib/onboarding/data";
import { arriveCerts } from "@/lib/onboarding/certs";
import {
  DOC_LABEL,
  DOC_MAX,
  HR_DOC_KINDS,
  INSURANCE,
  isFilling,
  isHealth,
  linkUntil,
  type HrDocKind,
  type InsuranceKey,
  type Secret,
} from "@/lib/onboarding/rules";
import { seal, unseal } from "@/lib/onboarding/seal";
import { GRADES } from "@/lib/payroll/grades";
import { INSURED_COMPANIES } from "@/lib/payroll/insured";
import { minMonthlyOn, splitRate } from "@/lib/payroll/new-pay";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { requirePerm } from "@/lib/perms/server";
import { RANKS } from "@/lib/requests/allowance";
import { HR_BUCKET } from "@/lib/requests/proof";
import { newPassword } from "@/lib/staff/bulk";
import { createAccount } from "@/lib/staff/create-account";
import { JOB_ROLES } from "@/lib/staff/employees";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 報到與員工資料(migration-2.69)。寫入都走 service role;
 * 每個動作先驗權限(lib/onboarding/access.ts),再用「現在的狀態」當條件更新 — 別人剛處理過就不會蓋掉。
 */
export type OnboardingResult = { ok: true } | { ok: false; error: string };
type Db = ReturnType<typeof createServiceClient>;

const fail = (error: string) => ({ ok: false as const, error });
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "權限不足");
const first = (e: z.ZodError) => e.issues[0]?.message ?? "有欄位填得不對，請再檢查一次";
const GONE = "這一筆剛剛已經有人處理過了，請重新整理";

function dbMessage(e: { code?: string; message: string }, what: string): string {
  if (e.code === "YM010") return e.message;
  if (e.code === "42P01" || e.code === "PGRST205" || e.code === "PGRST202") return "報到的資料表還沒建立，請先跟系統管理員說";
  console.error(`[onboarding] ${what}失敗:`, e.message);
  return `${what}失敗，請再試一次`;
}

/** 進得來這個功能,而且做得了這件事 */
async function who(need?: keyof OnboardingAccess) {
  const me = await requirePerm("mod.onboarding");
  const access = await onboardingAccess(me);
  if (need && !access[need]) throw new Error({ review: REVIEW_ONLY, handle: DETAILS_ONLY, approve: APPROVE_ONLY }[need]);
  return { me, access };
}

function done() {
  void noteActivity({ target: "/onboarding" });
  revalidatePath("/", "layout");
}

function notify(id: string, what: "approve" | "arrive") {
  after(async () => {
    const { notifyOnboarding } = await import("@/lib/notifications/events");
    await notifyOnboarding(id, what);
  });
}

const Id = z.string().uuid("資料格式不對，請重新整理再試");
const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "要選日期")
  .refine((v) => !Number.isNaN(Date.parse(v)), "日期不對");
const Reason = (max: number) => z.string().trim().min(1, "要寫原因").max(max, `最多 ${max} 個字`);

/* ------------------------------------------------------------------ */
/* 錄取、報到連結                                                         */
/* ------------------------------------------------------------------ */

const Hire = z.object({
  id: Id.nullable(),
  name: z.string().trim().min(1, "要填姓名").max(60, "姓名太長"),
  company: z.enum(COMPANIES, { message: "要選公司" }),
  unit: z.string().trim().min(1, "要選單位").max(40),
  title: z.string().trim().min(1, "要填職稱").max(40, "職稱最多 40 個字"),
  jobRole: z.enum(JOB_ROLES),
  rank: z.enum(RANKS),
  employmentType: z.enum(["daily", "monthly"]),
  phone: z
    .string()
    .transform((v) => v.replace(/[\s-]/g, ""))
    .refine((v) => /^09\d{8}$/.test(v), "手機要填 09 開頭的 10 個數字，打開連結時核對用"),
  planOn: Day,
});
export type HireInput = z.input<typeof Hire>;

const newToken = () => randomBytes(24).toString("hex");

/** 新增錄取(產生連結),或在本人還沒送出之前改錄取資料 */
export async function saveOnboardingAction(input: HireInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const { me } = await who();
    const parsed = Hire.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const d = parsed.data;
    const today = todayLocalDate();
    const lacking = missingDocs(await loadCurrentDocs(), d.employmentType);
    if (lacking.length > 0) return fail(`還沒放上：${lacking.map((k) => DOC_LABEL[k]).join("、")}。新人要看完簽名，請會計先放上來`);
    const db = createServiceClient();
    const fields = {
      full_name: d.name,
      company: d.company,
      unit: d.unit,
      title: d.title,
      job_role: d.jobRole,
      rank: d.rank,
      employment_type: d.employmentType,
      phone: d.phone,
      plan_on: d.planOn,
      link_to: linkUntil(d.planOn, today),
    };
    if (d.id) {
      const row = await loadOnboarding(d.id);
      if (!row || !isFilling(row.status)) return fail(GONE);
      const { data, error } = await db
        .from("onboardings")
        // 手機換了 = 核對的末 4 碼也換了,打開過的要重來
        .update({ ...fields, ...(row.phone === d.phone ? {} : { pass: null, tries: 0 }) })
        .eq("id", d.id)
        .in("status", ["fill", "returned"])
        .select("id");
      if (error) return fail(dbMessage(error, "儲存"));
      if (data.length === 0) return fail(GONE);
      done();
      return { ok: true, id: d.id };
    }
    if (d.planOn < today) return fail("預定到職日已經過了");
    const open = await db.from("onboardings").select("id").eq("phone", d.phone).in("status", ["fill", "returned", "review", "approve", "arrive"]).limit(1);
    if (open.error) return fail(dbMessage(open.error, "儲存"));
    if (open.data.length > 0) return fail("這支手機已經有一位在報到了，請先看名單");
    const { data, error } = await db.from("onboardings").insert({ ...fields, token: newToken(), created_by: me.id }).select("id").single();
    if (error) return fail(dbMessage(error, "新增"));
    done();
    return { ok: true, id: data.id as string };
  } catch (e) {
    return fail(message(e));
  }
}

/** 換一個連結,舊的馬上不能用 */
export async function renewLinkAction(id: string): Promise<OnboardingResult> {
  try {
    await who();
    const row = Id.safeParse(id).success ? await loadOnboarding(id) : null;
    if (!row || !isFilling(row.status)) return fail(GONE);
    const { data, error } = await createServiceClient()
      .from("onboardings")
      .update({ token: newToken(), pass: null, tries: 0, link_to: linkUntil(row.plan_on, todayLocalDate()) })
      .eq("id", id)
      .in("status", ["fill", "returned"])
      .select("id");
    if (error) return fail(dbMessage(error, "換連結"));
    if (data.length === 0) return fail(GONE);
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 沒來報到、取消錄取:帳號關掉,填的資料和檔案刪掉,只留名字和日期 */
export async function noShowAction(id: string): Promise<OnboardingResult> {
  try {
    const { access } = await who();
    const row = Id.safeParse(id).success ? await loadOnboarding(id) : null;
    if (!row || row.status === "done" || row.status === "no_show") return fail(GONE);
    if (!isFilling(row.status) && !access.review) return fail(REVIEW_ONLY);
    const db = createServiceClient();
    const { data, error } = await db
      .from("onboardings")
      .update({
        status: "no_show",
        phone: "00000000",
        pass: null,
        form: {},
        secret: null,
        docs: [],
        sign_path: null,
        signed_on: null,
        amount: null,
        username: null,
        return_reason: null,
      })
      .eq("id", id)
      .eq("status", row.status)
      .select("id");
    if (error) return fail(dbMessage(error, "取消"));
    if (data.length === 0) return fail(GONE);
    done();
    if (row.account_id) {
      const gone = await db.auth.admin.deleteUser(row.account_id);
      if (gone.error) {
        // 已經有資料掛在這個帳號上,刪不掉就停用
        await db.from("profiles").update({ is_active: false }).eq("id", row.account_id);
        await db.auth.admin.updateUserById(row.account_id, { ban_duration: "876000h" });
      }
    }
    await cleanNoShow(db, id);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

async function cleanNoShow(db: Db, id: string): Promise<void> {
  try {
    await dropJoinFiles(db, id);
    await db.from("onboardings").update({ files: {} }).eq("id", id);
  } catch (e) {
    throw new Error("已經取消，但上傳的檔案還沒刪乾淨，請再按一次「刪掉檔案」", { cause: e });
  }
}

/** 上次刪到一半的,再刪一次 */
export async function dropFilesAgainAction(id: string): Promise<OnboardingResult> {
  try {
    await who();
    const row = Id.safeParse(id).success ? await loadOnboarding(id) : null;
    if (row?.status !== "no_show") return fail(GONE);
    await cleanNoShow(createServiceClient(), id);
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/* ------------------------------------------------------------------ */
/* 審核、核薪、核定                                                       */
/* ------------------------------------------------------------------ */

/** 資料不對,退回給本人改:原本的連結再開放至少 7 天 */
export async function returnOnboardingAction(id: string, reason: string): Promise<OnboardingResult> {
  try {
    await who("review");
    const parsed = z.object({ id: Id, reason: Reason(200) }).safeParse({ id, reason });
    if (!parsed.success) return fail(first(parsed.error));
    const row = await loadOnboarding(id);
    if (!row) return fail(GONE);
    const { data, error } = await createServiceClient()
      .from("onboardings")
      .update({ status: "returned", return_reason: parsed.data.reason, pass: null, tries: 0, link_to: linkUntil(row.plan_on, todayLocalDate()) })
      .eq("id", id)
      .eq("status", "review")
      .select("id");
    if (error) return fail(dbMessage(error, "退回"));
    if (data.length === 0) return fail(GONE);
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const Proposal = z.object({
  id: Id,
  employmentType: z.enum(["daily", "monthly"]),
  amount: z.number({ message: "要填薪水" }).int("薪水要是整數").min(1, "要填薪水").max(10_000_000, "薪水太大了"),
  role: z.enum(["field_assistant", "site_supervisor", "office_staff", "reviewer"], { message: "要選系統權限" }),
  grade: z.number().int().min(1).max(GRADES.length).nullable(),
  insuredCompany: z.enum(INSURED_COMPANIES as unknown as [string, ...string[]], { message: "要選勞健保保在哪一家" }),
  username: usernameSchema,
});
export type ProposalInput = z.input<typeof Proposal>;

async function usernameTaken(db: Db, username: string): Promise<boolean> {
  const { data, error } = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (error) throw new Error("現在查不到帳號有沒有重複，請再試一次");
  const { emailToUsername } = await import("@/lib/auth/username");
  return data.users.some((u) => emailToUsername(u.email) === username);
}

/** 審核過了,帶著核定的薪水、職等、權限送給核定人 */
export async function proposeOnboardingAction(input: ProposalInput): Promise<OnboardingResult> {
  try {
    const { me } = await who("review");
    const parsed = Proposal.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const d = parsed.data;
    const row = await loadOnboarding(d.id);
    if (row?.status !== "review") return fail(GONE);
    if (d.employmentType !== row.employment_type) {
      return fail("他簽的是另一種薪制的契約。要改日薪、月薪，先退回，在錄取資料改好再請他重簽");
    }
    if (d.employmentType === "daily" && d.grade === null) return fail("日薪人員要選職等");
    const db = createServiceClient();
    const settings = await loadPayrollSettings(db);
    const low =
      d.employmentType === "daily"
        ? splitRate(d.amount, row.plan_on, settings.new_pay, settings.work_rules.daily_hours).belowMin
        : d.amount < minMonthlyOn(settings.new_pay, row.plan_on);
    if (low) return fail("低於最低工資，請再看一次薪水");
    if (await usernameTaken(db, d.username)) return fail("這個帳號已經有人用了，請換一個");
    const { data, error } = await db
      .from("onboardings")
      .update({
        status: "approve",
        amount: d.amount,
        role: d.role,
        grade: d.employmentType === "daily" ? d.grade : null,
        insured_company: d.insuredCompany,
        username: d.username,
        proposed_by: me.id,
        proposed_on: todayLocalDate(),
        return_reason: null,
      })
      .eq("id", d.id)
      .eq("status", "review")
      .select("id");
    if (error) return fail(dbMessage(error, "送核定"));
    if (data.length === 0) return fail(GONE);
    done();
    notify(d.id, "approve");
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 核定人退回審核(薪水、職等要再想) */
export async function sendBackOnboardingAction(id: string, reason: string): Promise<OnboardingResult> {
  try {
    await who("approve");
    const parsed = z.object({ id: Id, reason: Reason(200) }).safeParse({ id, reason });
    if (!parsed.success) return fail(first(parsed.error));
    const { data, error } = await createServiceClient()
      .from("onboardings")
      .update({ status: "review", return_reason: parsed.data.reason })
      .eq("id", id)
      .eq("status", "approve")
      .select("id");
    if (error) return fail(dbMessage(error, "退回"));
    if (data.length === 0) return fail(GONE);
    done();
    after(async () => {
      const { notifyOnboarding } = await import("@/lib/notifications/events");
      await notifyOnboarding(id, "review");
    });
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 核定:開帳號。到職之前不能打卡;密碼按「傳帳號給新人」才產生 */
export async function approveOnboardingAction(id: string): Promise<OnboardingResult> {
  try {
    const { me } = await who("approve");
    const row = Id.safeParse(id).success ? await loadOnboarding(id) : null;
    if (row?.status !== "approve") return fail(GONE);
    const db = createServiceClient();
    const account = await createAccount(
      db,
      { role: me.role, overrides: [] },
      {
        username: row.username!,
        password: randomBytes(24).toString("base64url"),
        fullName: row.full_name,
        role: row.role!,
        phone: row.form.phone ?? row.phone,
        employee: "none",
      },
    );
    if (!account.ok) return fail(account.usernameTaken ? "這個帳號已經有人用了，請退回審核換一個帳號" : account.error);
    const company = await db.from("profiles").update({ company: row.company }).eq("id", account.id);
    const upd = company.error
      ? { data: null, error: company.error }
      : await db
          .from("onboardings")
          .update({ status: "arrive", approved_by: me.id, approved_on: todayLocalDate(), account_id: account.id, return_reason: null })
          .eq("id", id)
          .eq("status", "approve")
          .select("id");
    if (upd.error || !upd.data?.length) {
      await db.auth.admin.deleteUser(account.id);
      return fail(upd.error ? dbMessage(upd.error, "核定") : GONE);
    }
    done();
    notify(id, "arrive");
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 產生一組新密碼給他們傳給新人。本人登入過就不給了(會把他踢出去) */
export async function giveAccountAction(id: string): Promise<{ ok: true; username: string; password: string } | { ok: false; error: string }> {
  try {
    await who("review");
    const row = Id.safeParse(id).success ? await loadOnboarding(id) : null;
    if (!row?.account_id || !row.username || (row.status !== "arrive" && row.status !== "done")) return fail(GONE);
    const db = createServiceClient();
    const user = await db.auth.admin.getUserById(row.account_id);
    if (user.error) return fail("找不到這個帳號，請重新整理");
    if (user.data.user.last_sign_in_at) return fail("他已經登入過了。忘記密碼的話，到帳號管理重設");
    const password = newPassword();
    const set = await db.auth.admin.updateUserById(row.account_id, { password });
    if (set.error) return fail("沒有產生成功，請再試一次");
    void noteActivity({ target: "/onboarding" });
    return { ok: true, username: row.username, password };
  } catch (e) {
    return fail(message(e));
  }
}

/* ------------------------------------------------------------------ */
/* 到職、加保                                                            */
/* ------------------------------------------------------------------ */

/** 人來了:寫進名冊、薪制、職等、投保公司、基本資料、證照、守則簽認 */
export async function arriveOnboardingAction(id: string, hiredOn: string): Promise<OnboardingResult> {
  try {
    const { me } = await who("handle");
    const parsed = z.object({ id: Id, hiredOn: Day }).safeParse({ id, hiredOn });
    if (!parsed.success) return fail(first(parsed.error));
    const row = await loadOnboarding(id);
    if (row?.status !== "arrive") return fail(GONE);
    if (hiredOn < row.plan_on) return fail("比預定到職日早，契約寫的是那一天起算。要提早來，先跟核定人確認再改");
    const { error } = await createServiceClient().rpc("arrive_onboarding", {
      p_id: id,
      p_actor: me.id,
      p_hired_on: hiredOn,
      p_certs: arriveCerts(row),
    });
    if (error) return fail(dbMessage(error, "確認到職"));
    done();
    after(async () => {
      const { messageArrived } = await import("@/lib/notifications/events");
      await messageArrived(id, me.id);
    });
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 勾哪一項加保辦好了;再按一次取消 */
export async function insuranceDoneAction(id: string, key: InsuranceKey, isDone: boolean): Promise<OnboardingResult> {
  try {
    await who("handle");
    if (!INSURANCE.some((x) => x.key === key)) return fail("資料格式不對，請重新整理再試");
    const row = Id.safeParse(id).success ? await loadOnboarding(id) : null;
    if (row?.status !== "done") return fail(GONE);
    const insurance: Onboarding["insurance"] = { ...row.insurance };
    if (isDone) insurance[key] = todayLocalDate();
    else delete insurance[key];
    const { error } = await createServiceClient().from("onboardings").update({ insurance }).eq("id", id);
    if (error) return fail(dbMessage(error, "儲存"));
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/* ------------------------------------------------------------------ */
/* 看完整號碼與健康資料(每次都留紀錄)                                        */
/* ------------------------------------------------------------------ */

type Revealed = { ok: true; secret: Secret } | { ok: false; error: string };

/** 報到中的人。協理看不到健康資料 */
export async function revealOnboardingAction(id: string): Promise<Revealed> {
  try {
    const { me, access } = await who("review");
    const row = Id.safeParse(id).success ? await loadOnboarding(id) : null;
    if (!row || !["review", "approve", "arrive"].includes(row.status)) return fail(GONE);
    await logView(createServiceClient(), me.id, "card", { onboarding: id });
    const all = await unseal(row.secret);
    return { ok: true, secret: access.handle ? all : (Object.fromEntries(Object.entries(all).filter(([k]) => !isHealth(k))) as Secret) };
  } catch (e) {
    return fail(message(e));
  }
}

/** 員工 */
export async function revealDetailsAction(employeeId: string): Promise<Revealed> {
  try {
    const { me } = await who("handle");
    if (!Id.safeParse(employeeId).success) return fail(GONE);
    const { details } = await loadDetails(employeeId);
    if (!details) return fail("他還沒有填基本資料");
    await logView(createServiceClient(), me.id, "card", { employee: employeeId });
    return { ok: true, secret: await unseal(details.secret) };
  } catch (e) {
    return fail(message(e));
  }
}

/* ------------------------------------------------------------------ */
/* 員工送的資料更新                                                       */
/* ------------------------------------------------------------------ */

/** reason = null 是確認更新;有原因是退回 */
export async function decideDetailEditAction(employeeId: string, editId: string, reason: string | null): Promise<OnboardingResult> {
  try {
    const { me } = await who("handle");
    const parsed = z.object({ employeeId: Id, editId: Id, reason: Reason(100).nullable() }).safeParse({ employeeId, editId, reason });
    if (!parsed.success) return fail(first(parsed.error));
    if (employeeId === me.id && me.role !== "owner") return fail("自己的資料要請別人確認");
    const [edits, { details }] = await Promise.all([loadEdits(employeeId, 1), loadDetails(employeeId)]);
    const edit = edits.find((e) => e.id === editId && e.status === "review");
    if (!edit) return fail(GONE);
    const db = createServiceClient();
    if (parsed.data.reason === null) {
      const secret = await seal({ ...(await unseal(details?.secret)), ...(await unsealChanged(edit)) });
      const { error } = await db.rpc("confirm_detail_edit", { p_id: editId, p_actor: me.id, p_secret: secret, p_seen: details?.updated_at ?? null });
      if (error) return fail(dbMessage(error, "確認"));
    } else {
      const { data, error } = await db
        .from("detail_edits")
        // 退回的不留他填的內容
        .update({ status: "rejected", reason: parsed.data.reason, decided_by: me.id, decided_on: todayLocalDate(), next_secret: null, old_secret: null, files: {} })
        .eq("id", editId)
        .eq("status", "review")
        .select("id");
      if (error) return fail(dbMessage(error, "退回"));
      if (data.length === 0) return fail(GONE);
      const files = Object.values(edit.files);
      if (files.length > 0) await db.storage.from(HR_BUCKET).remove(files);
    }
    done();
    after(async () => {
      const [{ messageDetailDecided, messageBankChanged }, { loadEmployeeNames }] = await Promise.all([
        import("@/lib/notifications/events"),
        import("@/lib/employees"),
      ]);
      await messageDetailDecided({ editId, employeeId, reason: parsed.data.reason, actorId: me.id });
      if (parsed.data.reason === null && edit.secret_keys.some((k) => k === "bank" || k === "account")) {
        const name = (await loadEmployeeNames([employeeId])).get(employeeId) ?? "員工";
        await messageBankChanged({ editId, employeeId, name, actorId: me.id });
      }
    });
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 改成空白的也要蓋過去(seal 不存空的,所以用 secret_keys 補) */
async function unsealChanged(edit: { next_secret: string | null; secret_keys: string[] }): Promise<Secret> {
  const next = await unseal(edit.next_secret);
  return Object.fromEntries(edit.secret_keys.map((k) => [k, next[k as keyof Secret] ?? ""])) as Secret;
}

/* ------------------------------------------------------------------ */
/* 報到文件                                                              */
/* ------------------------------------------------------------------ */

export async function publishHrDocAction(input: { kind: HrDocKind; baseId: string | null; body: string }): Promise<OnboardingResult> {
  try {
    const { me } = await who("handle");
    const parsed = z
      .object({
        kind: z.enum(HR_DOC_KINDS as [HrDocKind, ...HrDocKind[]]),
        baseId: Id.nullable(),
        body: z.string().trim().min(1, "內容是空的").max(DOC_MAX, "內容太長了"),
      })
      .safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const d = parsed.data;
    const now = (await loadCurrentDocs()).get(d.kind);
    if ((now?.id ?? null) !== d.baseId) return fail("剛剛有人改過這份文件，請重新整理再改");
    if (now && now.body.trim() === d.body) return fail("內容沒有改到");
    const { error } = await createServiceClient()
      .from("hr_documents")
      .insert({ kind: d.kind, version: todayLocalDate(), body: d.body, published_by: me.id });
    if (error) return fail(dbMessage(error, "發布"));
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}
