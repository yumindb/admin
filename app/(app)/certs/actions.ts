"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { CERT_MANAGER_ONLY, certAccess } from "@/lib/certs/access";
import { isMissingCerts, loadCert, loadHandbook, loadMyHandbookSign } from "@/lib/certs/data";
import {
  CERT_KIND_LABEL,
  CERT_NAME_MAX,
  CERT_NO_MAX,
  HANDBOOK_CHANGES_MAX,
  HANDBOOK_MAX,
  handbookParts,
  trainYears,
  trainingReady,
  type CertKind,
} from "@/lib/certs/rules";
import { todayLocalDate } from "@/lib/daily-log";
import { noteActivity } from "@/lib/monitor/server";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { requirePerm } from "@/lib/perms/server";
import { HR_BUCKET, readProof, storeProof, type Proof } from "@/lib/requests/proof";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 證照上傳與確認、公司送訓、守則簽認(migration-2.66)。寫入都走 service role;
 * 每個動作先驗權限,再用「現在的狀態」當條件更新 — 別人剛處理過就不會蓋掉。
 */

export type CertResult = { ok: true } | { ok: false; error: string };
type Me = Awaited<ReturnType<typeof requirePerm>>;
type Db = ReturnType<typeof createServiceClient>;

const fail = (error: string) => ({ ok: false as const, error });
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "權限不足");
const first = (e: z.ZodError) => e.issues[0]?.message ?? "有欄位填得不對，請再檢查一次";
const GONE = "這一筆剛剛已經有人處理過了，請重新整理";

function dbMessage(e: { code?: string; message: string }, what: string): string {
  if (isMissingCerts(e)) return "證照的資料表還沒建立，請先跟系統管理員說";
  console.error(`[certs] ${what}失敗:`, e.message);
  return `${what}失敗，請再試一次`;
}

async function manager(): Promise<Me> {
  const me = await requirePerm("mod.certs");
  if ((await certAccess(me)) !== "manage") throw new Error(CERT_MANAGER_ONLY);
  return me;
}

function done() {
  void noteActivity({ target: "/certs" });
  revalidatePath("/", "layout"); // 導覽列的數字、我的資料、打卡頁的提醒都會變
}

function tell(certId: string, what: "confirmed" | "rejected" | "training", actorId: string) {
  after(async () => {
    const { messageCert } = await import("@/lib/notifications/events");
    await messageCert(certId, what, actorId);
  });
}

const Id = z.string().uuid("資料格式不對，請重新整理再試");
const day = (what: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, `要填${what}`)
    .refine((v) => !Number.isNaN(Date.parse(v)), `${what}不對`);
const Signature = z
  .string()
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, "還沒簽名")
  .max(300_000, "簽名圖太大，請清除重簽");

async function storeSignature(db: Db, userId: string, dataUrl: string): Promise<string> {
  return storeProof(db, userId, { ext: "png", type: "image/png", body: Buffer.from(dataUrl.split(",")[1], "base64") });
}

/* ------------------------------------------------------------------ */
/* 證照                                                                 */
/* ------------------------------------------------------------------ */

const CertForm = z
  .object({
    kind: z.enum(["cert", "course", "health"], { message: "要選種類" }),
    name: z.string().trim().max(CERT_NAME_MAX, `名稱最多 ${CERT_NAME_MAX} 個字`),
    no: z.string().trim().max(CERT_NO_MAX, `號碼最多 ${CERT_NO_MAX} 個字`),
    gotOn: day("日期"),
    expOn: z.union([z.literal(""), day("有效期限")]),
  })
  .refine((v) => v.kind === "health" || v.name.length > 0, "要寫名稱")
  .refine((v) => v.gotOn <= todayLocalDate(), "日期還沒到")
  .refine((v) => !v.expOn || v.expOn >= v.gotOn, "有效期限比發證日早");

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

async function readCertForm(form: FormData) {
  const parsed = CertForm.safeParse({
    kind: text(form, "kind"),
    name: text(form, "name"),
    no: text(form, "no"),
    gotOn: text(form, "gotOn"),
    expOn: text(form, "expOn"),
  });
  if (!parsed.success) throw new Error(first(parsed.error));
  const d = parsed.data;
  const proofs = (await Promise.all([readProof(form.get("front")), readProof(form.get("back"))])).filter(
    (p): p is Proof => p !== null,
  );
  return {
    fields: {
      kind: d.kind,
      name: d.kind === "health" ? CERT_KIND_LABEL.health : d.name,
      cert_no: d.no,
      got_on: d.gotOn,
      exp_on: d.expOn || null,
    },
    proofs,
  };
}

/** 存檔案 → 寫資料;寫不進去就把剛傳的檔案拿掉,寫進去就把換掉的舊檔案拿掉 */
async function withFiles(
  db: Db,
  owner: string,
  proofs: readonly Proof[],
  old: readonly string[],
  write: (files: string[]) => PromiseLike<{ data: unknown[] | null; error: { code?: string; message: string } | null }>,
): Promise<CertResult> {
  const added: string[] = [];
  for (const p of proofs) added.push(await storeProof(db, owner, p));
  const { data, error } = await write(added.length > 0 ? added : [...old]);
  const ok = !error && Boolean(data?.length);
  const drop = ok ? (added.length > 0 ? old : []) : added;
  if (drop.length > 0) await db.storage.from(HR_BUCKET).remove([...drop]);
  if (error) return fail(dbMessage(error, "儲存"));
  return ok ? { ok: true } : fail(GONE);
}

/** 本人上傳:新的一張,或公司送訓等上傳、被退回的那一張。會計確認才算歸檔 */
export async function uploadCertAction(form: FormData): Promise<CertResult> {
  try {
    const me = await requirePerm("mod.certs");
    const db = createServiceClient();
    const id = text(form, "id");
    const { fields, proofs } = await readCertForm(form);
    if (proofs.length === 0) return fail("要附照片或掃描檔");
    let certId = id;
    let res: CertResult;
    if (id) {
      if (!Id.safeParse(id).success) return fail("資料格式不對，請重新整理再試");
      const found = await loadCert(id);
      if (!found || found.cert.employee_id !== me.id) return fail("找不到這一筆");
      const { cert, paths } = found;
      // 公司送訓登記的種類和名稱不能改
      const values = cert.trained ? { ...fields, kind: cert.kind, name: cert.name } : fields;
      res = await withFiles(db, me.id, proofs, paths, (files) =>
        db
          .from("employee_certs")
          .update({ ...values, files, status: "review", reject_reason: null })
          .eq("id", id)
          .in("status", ["upload", "rejected"])
          .select("id"),
      );
    } else {
      const { data: e } = await db.from("employees").select("is_active").eq("id", me.id).maybeSingle();
      if (!e?.is_active) return fail("你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上");
      certId = crypto.randomUUID();
      res = await withFiles(db, me.id, proofs, [], (files) =>
        db
          .from("employee_certs")
          .insert({ id: certId, employee_id: me.id, ...fields, files, status: "review", created_by: me.id })
          .select("id"),
      );
    }
    if (!res.ok) return res;
    after(async () => {
      const { notifyCertReview } = await import("@/lib/notifications/events");
      await notifyCertReview(certId);
    });
    done();
    return res;
  } catch (e) {
    return fail(message(e));
  }
}

/** 會計幫員工登記、或修改已經有的。直接歸檔 */
export async function enterCertAction(form: FormData): Promise<CertResult> {
  try {
    const me = await manager();
    const db = createServiceClient();
    const id = text(form, "id");
    const { fields, proofs } = await readCertForm(form);
    const filed = { status: "filed", reject_reason: null, confirmed_by: me.id, confirmed_on: todayLocalDate() };
    let res: CertResult;
    if (id) {
      if (!Id.safeParse(id).success) return fail("資料格式不對，請重新整理再試");
      const found = await loadCert(id);
      if (!found) return fail("找不到這一筆");
      if (found.cert.status === "sign") return fail("本人還沒簽約定書");
      if (proofs.length === 0 && found.paths.length === 0) return fail("要附照片或掃描檔");
      res = await withFiles(db, found.cert.employee_id, proofs, found.paths, (files) =>
        db
          .from("employee_certs")
          .update({ ...fields, files, ...filed })
          .eq("id", id)
          .eq("status", found.cert.status)
          .select("id"),
      );
    } else {
      const employeeId = text(form, "employeeId");
      if (!Id.safeParse(employeeId).success) return fail("要選員工");
      if (proofs.length === 0) return fail("要附照片或掃描檔");
      res = await withFiles(db, employeeId, proofs, [], (files) =>
        db
          .from("employee_certs")
          .insert({ employee_id: employeeId, ...fields, files, ...filed, created_by: me.id })
          .select("id"),
      );
    }
    if (res.ok) done();
    return res;
  } catch (e) {
    return fail(message(e));
  }
}

const IdSchema = z.object({ id: Id });

export async function confirmCertAction(input: z.input<typeof IdSchema>): Promise<CertResult> {
  try {
    const me = await manager();
    const parsed = IdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { id } = parsed.data;
    const { data, error } = await createServiceClient()
      .from("employee_certs")
      .update({ status: "filed", confirmed_by: me.id, confirmed_on: todayLocalDate() })
      .eq("id", id)
      .eq("status", "review")
      .select("id");
    if (error) return fail(dbMessage(error, "確認"));
    if (!data?.length) return fail(GONE);
    tell(id, "confirmed", me.id);
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const RejectSchema = IdSchema.extend({
  reason: z.string().trim().min(2, "要寫原因（至少 2 個字）").max(100, "原因最多 100 個字"),
});

export async function rejectCertAction(input: z.input<typeof RejectSchema>): Promise<CertResult> {
  try {
    const me = await manager();
    const parsed = RejectSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { id, reason } = parsed.data;
    const { data, error } = await createServiceClient()
      .from("employee_certs")
      .update({ status: "rejected", reject_reason: reason })
      .eq("id", id)
      .eq("status", "review")
      .select("id");
    if (error) return fail(dbMessage(error, "退回"));
    if (!data?.length) return fail(GONE);
    tell(id, "rejected", me.id);
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 刪除:本人只能刪自己上傳、還沒歸檔的;會計都可以(簽過約定書的,離職就不會再算繳回) */
export async function removeCertAction(input: z.input<typeof IdSchema>): Promise<CertResult> {
  try {
    const me = await requirePerm("mod.certs");
    const parsed = IdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const found = await loadCert(parsed.data.id);
    if (!found) return fail(GONE);
    const { cert, paths, signPath } = found;
    const own = cert.employee_id === me.id && !cert.trained && cert.status !== "filed";
    if (!own && (await certAccess(me)) !== "manage") return fail("不能刪除這一筆");
    const db = createServiceClient();
    const { data, error } = await db.from("employee_certs").delete().eq("id", cert.id).eq("status", cert.status).select("id");
    if (error) return fail(dbMessage(error, "刪除"));
    if (!data?.length) return fail(GONE);
    const files = [...paths, ...(signPath ? [signPath] : [])];
    if (files.length > 0) await db.storage.from(HR_BUCKET).remove(files);
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/* ------------------------------------------------------------------ */
/* 公司送訓                                                             */
/* ------------------------------------------------------------------ */

const TrainingSchema = z.object({
  employeeId: z.string().uuid("要選員工"),
  kind: z.enum(["cert", "course"], { message: "要選會拿到什麼" }),
  name: z.string().trim().min(1, "要寫課程或檢定名稱").max(CERT_NAME_MAX, `名稱最多 ${CERT_NAME_MAX} 個字`),
  type: z.enum(["pro", "basic"], { message: "要選課程種類" }),
  cost: z.number().int("費用要是整數").min(0).max(10_000_000, "費用太大，請再確認"),
  dueOn: day("最晚上傳日"),
});

export async function registerTrainingAction(input: z.input<typeof TrainingSchema>): Promise<CertResult> {
  try {
    const me = await manager();
    const parsed = TrainingSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const d = parsed.data;
    if (d.dueOn < todayLocalDate()) return fail("最晚上傳日已經過了");
    const db = createServiceClient();
    const { training } = await loadPayrollSettings(db);
    // 法定訓練、一般在職訓練,依規定不能約定服務期間
    const bound = d.type === "pro" && d.cost > 0;
    if (bound && !trainingReady(training)) return fail("還沒設定服務年數，請先到「薪資規則」填「進修與證照」");
    const { data: same } = await db
      .from("employee_certs")
      .select("id")
      .eq("employee_id", d.employeeId)
      .eq("name", d.name)
      .in("status", ["sign", "upload"])
      .limit(1);
    if (same?.length) return fail(`這個人的「${d.name}」已經登記過，還在等本人簽名或上傳`);
    const { data, error } = await db
      .from("employee_certs")
      .insert({
        employee_id: d.employeeId,
        kind: d.kind satisfies CertKind,
        name: d.name,
        status: bound ? "sign" : "upload",
        trained: true,
        due_on: d.dueOn,
        cost: d.cost,
        bound,
        years: bound ? trainYears(d.cost, training) : 0,
        created_by: me.id,
      })
      .select("id")
      .single();
    if (error) return fail(dbMessage(error, "登記"));
    tell(data.id as string, "training", me.id);
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const AgreeSchema = IdSchema.extend({ signature: Signature, agree: z.literal(true, { message: "要先勾同意" }) });

/** 本人簽訓練服務約定書 */
export async function signAgreementAction(input: z.input<typeof AgreeSchema>): Promise<CertResult> {
  try {
    const me = await requirePerm("mod.certs");
    const parsed = AgreeSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { id, signature } = parsed.data;
    const db = createServiceClient();
    const path = await storeSignature(db, me.id, signature);
    const { data, error } = await db
      .from("employee_certs")
      .update({ agreed_on: todayLocalDate(), sign_path: path, status: "upload" })
      .eq("id", id)
      .eq("employee_id", me.id)
      .eq("status", "sign")
      .select("id");
    if (error || !data?.length) {
      await db.storage.from(HR_BUCKET).remove([path]);
      return fail(error ? dbMessage(error, "送出") : GONE);
    }
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/* ------------------------------------------------------------------ */
/* 員工守則                                                             */
/* ------------------------------------------------------------------ */

const SignSchema = z.object({
  handbookId: Id,
  signature: Signature,
  agree: z.literal(true, { message: "看完要先勾同意" }),
});

const OLD_VERSION = "守則剛剛又更新了，請重新整理，看完新的再簽";

export async function signHandbookAction(input: z.input<typeof SignSchema>): Promise<CertResult> {
  try {
    const me = await requirePerm("mod.certs");
    const parsed = SignSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { handbookId, signature } = parsed.data;
    const db = createServiceClient();
    const [book, signed, { data: e }] = await Promise.all([
      loadHandbook(),
      loadMyHandbookSign(handbookId, me.id),
      db.from("employees").select("is_active").eq("id", me.id).maybeSingle(),
    ]);
    if (book?.id !== handbookId) return fail(OLD_VERSION);
    if (signed) return fail("這一版你已經簽過了");
    if (!e?.is_active) return fail("你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上");
    const path = await storeSignature(db, me.id, signature);
    const { error } = await db
      .from("handbook_signs")
      .insert({ handbook_id: handbookId, employee_id: me.id, signed_on: todayLocalDate(), sign_path: path });
    if (error) {
      await db.storage.from(HR_BUCKET).remove([path]);
      return fail(error.code === "23505" ? "這一版你已經簽過了" : dbMessage(error, "簽認"));
    }
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const PaperSchema = z.object({ handbookId: Id, employeeId: Id });

/** 沒有帳號的人簽紙本,會計登記 */
export async function paperSignHandbookAction(input: z.input<typeof PaperSchema>): Promise<CertResult> {
  try {
    const me = await manager();
    const parsed = PaperSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { handbookId, employeeId } = parsed.data;
    if ((await loadHandbook())?.id !== handbookId) return fail("守則剛剛又更新了，請重新整理");
    const { error } = await createServiceClient()
      .from("handbook_signs")
      .insert({ handbook_id: handbookId, employee_id: employeeId, signed_on: todayLocalDate(), entered_by: me.id });
    if (error) return fail(error.code === "23505" ? "這個人已經簽過了，請重新整理" : dbMessage(error, "登記"));
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const PublishSchema = z.object({
  /** 從哪一版開始改的;null = 第一版 */
  baseId: Id.nullable(),
  body: z.string().trim().min(1, "守則內容是空的").max(HANDBOOK_MAX, `守則最多 ${HANDBOOK_MAX.toLocaleString("zh-TW")} 個字`),
  changes: z.string().trim().max(HANDBOOK_CHANGES_MAX, `這次改了什麼最多 ${HANDBOOK_CHANGES_MAX} 個字`),
});

/** 發布新版 = 每個人都要重新簽。舊版和舊的簽名都留著 */
export async function publishHandbookAction(input: z.input<typeof PublishSchema>): Promise<CertResult> {
  try {
    const me = await manager();
    const parsed = PublishSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { baseId, body, changes } = parsed.data;
    if (!handbookParts(body).some((p) => p.items.length > 0)) return fail("守則只有標題，沒有內容");
    const now = await loadHandbook();
    if ((now?.id ?? null) !== baseId) return fail("守則剛剛已經有人更新了，請重新整理再改");
    if (now && now.body.trim() === body) return fail("內容沒有改到");
    if (now && !changes) return fail("要寫這次改了什麼，員工簽之前看得到");
    const { data, error } = await createServiceClient()
      .from("handbooks")
      .insert({ version: todayLocalDate(), body, changes, published_by: me.id })
      .select("id")
      .single();
    if (error) return fail(dbMessage(error, "發布"));
    after(async () => {
      const { messageHandbookPublished } = await import("@/lib/notifications/events");
      await messageHandbookPublished(data.id as string, me.id);
    });
    done();
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}
