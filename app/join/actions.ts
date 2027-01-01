"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { todayLocalDate } from "@/lib/daily-log";
import { joinFolder, loadCurrentDocs, loadOnboarding, type Onboarding } from "@/lib/onboarding/data";
import { openWith, requireGuest } from "@/lib/onboarding/join";
import {
  CERTS_MAX,
  JOIN_STEPS,
  STEP_KEYS,
  checkStep,
  cleanField,
  docsFor,
  isDocKind,
  isFileKey,
  isFilling,
  isSecret,
  tidy,
  type Fields,
  type FileKey,
  type Files,
  type JoinForm,
  type SignedDoc,
} from "@/lib/onboarding/rules";
import { seal, unseal } from "@/lib/onboarding/seal";
import { HR_BUCKET, readProof, storeProof } from "@/lib/requests/proof";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * 新人用報到連結填資料(不用登入)。每個動作第一件事都是 requireGuest():
 * 連結代碼 + 手機末 4 碼換來的通行碼 + 還在填寫階段。只碰得到自己那一列。
 */
export type JoinResult = { ok: true } | { ok: false; error: string };
type Db = ReturnType<typeof createServiceClient>;

const fail = (error: string) => ({ ok: false as const, error });
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "沒有成功，請再試一次");
const SENT = "已經送出了，要改請聯絡公司";

export async function openJoinAction(token: string, last4: string): Promise<JoinResult> {
  if (!/^\d{4}$/.test(last4)) return fail("要輸入手機號碼最後 4 個數字");
  const res = await openWith(String(token), last4);
  if (res.ok) revalidatePath("/join/[token]", "page");
  return res;
}

/** 改自己那一列。同時傳兩個檔案時,後面那個讀到舊的就重來一次,不會蓋掉前一個 */
async function patch(
  db: Db,
  id: string,
  change: (row: Onboarding) => Partial<Pick<Onboarding, "form" | "secret" | "files">> | Promise<Partial<Pick<Onboarding, "form" | "secret" | "files">>>,
): Promise<Onboarding> {
  for (let i = 0; i < 5; i++) {
    const row = (await loadOnboarding(id)) as (Onboarding & { updated_at: string }) | null;
    if (!row || !isFilling(row.status)) throw new Error(SENT);
    const { data, error } = await db
      .from("onboardings")
      .update(await change(row))
      .eq("id", id)
      .eq("updated_at", row.updated_at)
      .in("status", ["fill", "returned"])
      .select("id");
    if (error) {
      console.error("[join] 儲存失敗:", error.message);
      throw new Error("沒有存成功，請再試一次");
    }
    if (data.length > 0) return row;
  }
  throw new Error("沒有存成功，請再試一次");
}

const Values = z.record(z.string().max(20), z.string().max(400));
const Certs = z
  .array(z.object({ name: z.string().trim().max(60), exp: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]) }))
  .max(CERTS_MAX);

/** 按「下一步」:檢查這一步,存起來 */
export async function saveJoinStepAction(token: string, step: number, values: Fields, certs: { name: string; exp: string }[]): Promise<JoinResult> {
  try {
    const me = await requireGuest(String(token));
    const keys = STEP_KEYS[step];
    const parsed = z.object({ values: Values, certs: Certs }).safeParse({ values, certs });
    if (!keys || !parsed.success) return fail("有欄位填得不對，請再檢查一次");
    const given = tidy(Object.fromEntries(keys.map((k) => [k, cleanField(k, parsed.data.values[k] ?? "")])) as Fields);
    if (step === 1) given.health_ok = given.health_ok ? todayLocalDate() : "";
    const bad = checkStep(step, given, parsed.data.certs, me.files, todayLocalDate());
    if (bad) return fail(bad);
    await patch(createServiceClient(), me.id, async (row) => {
      const plain = Object.fromEntries(Object.entries(given).filter(([k]) => !isSecret(k)));
      const secret = Object.fromEntries(Object.entries(given).filter(([k]) => isSecret(k)));
      return {
        form: { ...row.form, ...plain, ...(step === 2 ? { certs: parsed.data.certs.filter((c) => c.name) } : {}) } as JoinForm,
        secret: await seal({ ...(await unseal(row.secret)), ...secret }),
      };
    });
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 一次傳一個檔案;換一張就把舊的刪掉 */
export async function uploadJoinFileAction(form: FormData): Promise<JoinResult> {
  try {
    const me = await requireGuest(String(form.get("token") ?? ""));
    const key = String(form.get("key") ?? "");
    if (!isFileKey(key)) return fail("資料格式不對，請重新整理再試");
    const proof = await readProof(form.get("file"));
    if (!proof) return fail("沒有收到檔案，請再選一次");
    const db = createServiceClient();
    const path = await storeProof(db, joinFolder(me.id), proof);
    try {
      const before = await patch(db, me.id, (row) => ({ files: { ...row.files, [key]: path } }));
      if (before.files[key]) await db.storage.from(HR_BUCKET).remove([before.files[key]]);
    } catch (e) {
      await db.storage.from(HR_BUCKET).remove([path]);
      throw e;
    }
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

/** 選填的檔案傳錯了,拿掉 */
export async function dropJoinFileAction(token: string, key: FileKey): Promise<JoinResult> {
  try {
    const me = await requireGuest(String(token));
    if (!isFileKey(key)) return fail("資料格式不對，請重新整理再試");
    const db = createServiceClient();
    const before = await patch(db, me.id, (row) => {
      const files: Files = { ...row.files };
      delete files[key];
      return { files };
    });
    if (before.files[key]) await db.storage.from(HR_BUCKET).remove([before.files[key]]);
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}

const When = z.string().datetime({ message: "時間不對" });
const Submit = z.object({
  docs: z.array(z.object({ kind: z.string().refine(isDocKind), id: z.string().uuid(), readAt: When, checkedAt: When })).max(4),
  signature: z
    .string()
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, "還沒簽名")
    .max(300_000, "簽名圖太大，請清除重簽"),
});

/** 四份文件都看完、勾了,簽名送出 */
export async function submitJoinAction(token: string, input: { docs: { kind: string; id: string; readAt: string; checkedAt: string }[]; signature: string }): Promise<JoinResult> {
  try {
    const me = await requireGuest(String(token));
    const parsed = Submit.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "有欄位填得不對，請再檢查一次");
    const today = todayLocalDate();
    const all = { ...me.form, ...(await unseal(me.secret)) } as Fields;
    for (let i = 0; i < JOIN_STEPS.length - 1; i++) {
      const bad = checkStep(i, all, me.form.certs ?? [], me.files, today);
      if (bad) return fail(`「${JOIN_STEPS[i]}」還沒填完：${bad}`);
    }
    const current = await loadCurrentDocs();
    const docs: SignedDoc[] = [];
    for (const kind of docsFor(me.employment_type)) {
      const doc = current.get(kind);
      const read = parsed.data.docs.find((d) => d.kind === kind);
      if (!doc) return fail("公司的文件還沒放齊，請聯絡公司");
      if (!read) return fail("四份文件都要看完、打勾");
      if (read.id !== doc.id) return fail("文件剛剛有更新，請重新整理，再看一次");
      docs.push({ kind, id: doc.id, version: doc.version, read_at: read.readAt, checked_at: read.checkedAt });
    }
    const db = createServiceClient();
    const sign = await storeProof(db, joinFolder(me.id), {
      ext: "png",
      type: "image/png",
      body: Buffer.from(parsed.data.signature.split(",")[1], "base64"),
    });
    const { data, error } = await db
      .from("onboardings")
      .update({
        status: "review",
        return_reason: null,
        docs,
        handbook_id: docs.find((d) => d.kind === "handbook")?.id ?? null,
        sign_path: sign,
        signed_on: today,
        pass: null,
      })
      .eq("id", me.id)
      .in("status", ["fill", "returned"])
      .select("id");
    if (error || data.length === 0) {
      await db.storage.from(HR_BUCKET).remove([sign]);
      if (error) console.error("[join] 送出失敗:", error.message);
      return fail(error ? "沒有送出成功，請再試一次" : SENT);
    }
    if (me.sign_path) await db.storage.from(HR_BUCKET).remove([me.sign_path]);
    after(async () => {
      const { notifyOnboarding } = await import("@/lib/notifications/events");
      await notifyOnboarding(me.id, "review");
    });
    revalidatePath("/join/[token]", "page");
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(message(e));
  }
}
