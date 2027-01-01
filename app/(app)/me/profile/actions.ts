"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { getActor } from "@/lib/auth/require-role";
import { todayLocalDate } from "@/lib/daily-log";
import { noteActivity } from "@/lib/monitor/server";
import { loadDetails } from "@/lib/onboarding/data";
import { EDIT_KEYS, FIRST_KEYS, changedFields, checkEdit, cleanField, isSecret, tidy, type Fields, type FileKey, type Files } from "@/lib/onboarding/rules";
import { seal, unseal } from "@/lib/onboarding/seal";
import { HR_BUCKET, readProof, storeProof } from "@/lib/requests/proof";
import { createServiceClient } from "@/lib/supabase/server";

export type ProfileResult = { ok: true } | { ok: false; error: string };
const fail = (error: string) => ({ ok: false as const, error });

const Values = z.record(z.string().max(20), z.string().max(400));
const FILE_KEYS = ["photo", "id1", "id2", "id3", "book", "osh"] as const satisfies readonly FileKey[];

/** 本人送出基本資料的更新(第一次就是整份)。會計確認後才生效;只碰得到自己的 */
export async function submitMyDetailsAction(form: FormData): Promise<ProfileResult> {
  const db = createServiceClient();
  const stored: string[] = [];
  try {
    const me = await getActor();
    const listed = await db.from("employees").select("id, full_name").eq("id", me.id).eq("is_active", true).maybeSingle();
    if (!listed.data) return fail("你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上");
    const parsed = Values.safeParse(JSON.parse(String(form.get("values") ?? "{}")));
    if (!parsed.success) return fail("有欄位填得不對，請再檢查一次");

    const { details, missing } = await loadDetails(me.id);
    if (missing) return fail("基本資料還沒啟用，請先跟系統管理員說");
    const first = details === null;
    const keys = first ? [...FIRST_KEYS, ...EDIT_KEYS] : EDIT_KEYS;
    const now: Fields = { ...details?.form, ...(await unseal(details?.secret)) };
    const given = Object.fromEntries(keys.map((k) => [k, cleanField(k, parsed.data[k] ?? "")])) as Fields;
    const next = tidy({ ...now, ...given, health_ok: parsed.data.health_ok ? todayLocalDate() : "" });
    const diff = changedFields(now, next, keys);

    const proofs = new Map<FileKey, NonNullable<Awaited<ReturnType<typeof readProof>>>>();
    for (const k of FILE_KEYS) {
      const p = await readProof(form.get(k));
      if (p) proofs.set(k, p);
    }
    const bad = checkEdit(now, next, diff, { book: proofs.get("book"), osh: proofs.get("osh") }, first, todayLocalDate(), proofs.size > 0);
    if (bad) return fail(bad);

    const waiting = await db.from("detail_edits").select("id").eq("employee_id", me.id).eq("status", "review").limit(1);
    if (waiting.data?.length) return fail("上次送的還在等會計確認");

    const files: Files = {};
    for (const [k, p] of proofs) {
      files[k] = await storeProof(db, me.id, p);
      stored.push(files[k]);
    }
    const plainKeys = Object.keys(diff).filter((k) => !isSecret(k));
    const secretKeys = Object.keys(diff).filter(isSecret);
    const pick = (from: Fields, list: readonly string[]) => Object.fromEntries(list.map((k) => [k, from[k as keyof Fields] ?? ""]));
    const healthChanged = secretKeys.some((k) => k === "blood" || k === "ill" || k === "ill_note");
    const { data, error } = await db
      .from("detail_edits")
      .insert({
        employee_id: me.id,
        next_form: { ...pick(next, plainKeys), ...(healthChanged ? { health_ok: next.health_ok } : {}) },
        next_secret: await seal(pick(next, secretKeys)),
        old_form: pick(now, plainKeys),
        old_secret: await seal(pick(now, secretKeys)),
        secret_keys: secretKeys,
        files,
        submitted_on: todayLocalDate(),
      })
      .select("id")
      .single();
    if (error) {
      await db.storage.from(HR_BUCKET).remove(stored);
      if (error.code === "23505") return fail("上次送的還在等會計確認");
      console.error("[me/profile] 送出失敗:", error.message);
      return fail("沒有送出成功，請再試一次");
    }
    void noteActivity({ target: "/me/profile" });
    revalidatePath("/", "layout");
    after(async () => {
      const { notifyDetailEdit } = await import("@/lib/notifications/events");
      await notifyDetailEdit({ editId: data.id as string, employeeId: me.id, name: listed.data!.full_name as string });
    });
    return { ok: true };
  } catch (e) {
    if (stored.length > 0) await db.storage.from(HR_BUCKET).remove(stored);
    return fail(e instanceof Error && e.message ? e.message : "沒有送出成功，請再試一次");
  }
}

/** 還沒確認之前可以收回來重填 */
export async function withdrawMyDetailsAction(): Promise<ProfileResult> {
  try {
    const me = await getActor();
    const db = createServiceClient();
    const { data, error } = await db.from("detail_edits").delete().eq("employee_id", me.id).eq("status", "review").select("files");
    if (error) return fail("沒有收回成功，請再試一次");
    if (data.length === 0) return fail("會計已經處理了，請重新整理");
    const files = data.flatMap((r) => Object.values((r.files ?? {}) as Files));
    if (files.length > 0) await db.storage.from(HR_BUCKET).remove(files);
    void noteActivity({ target: "/me/profile" });
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e instanceof Error && e.message ? e.message : "沒有收回成功，請再試一次");
  }
}
