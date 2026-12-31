"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/require-role";
import { wrapDbError } from "@/lib/db/wrap-error";
import { COMPANIES } from "@/lib/companies";
import type { CaseFormState } from "@/components/case-form";
import { links } from "@/lib/links";

// 座標欄(migration-2.20):與 new-case 同規則
const LatLngSchema = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .pipe(
    z.union([
      z.null(),
      z
        .string()
        .regex(/^-?\d{1,3}(?:\.\d+)?$/, "座標格式錯誤")
        .transform((s) => Number(s)),
    ]),
  );

const EditCaseSchema = z
  .object({
    caseId: z.string().uuid(),
    name: z.string().trim().min(1, "案件名稱必填").max(200),
    code: z.string().trim().max(60).optional().or(z.literal("")),
    company: z.enum(COMPANIES, { message: "請選擇承接公司" }),
    location: z.string().trim().max(200).optional().or(z.literal("")),
    client: z.string().trim().max(120).optional().or(z.literal("")),
    started_at: z.string().trim().optional().or(z.literal("")),
    expected_end: z.string().trim().optional().or(z.literal("")),
    notes: z.string().trim().max(2000).optional().or(z.literal("")),
    lat: LatLngSchema,
    lng: LatLngSchema,
    geofence_radius_m: z
      .string()
      .trim()
      .transform((v) => (v === "" ? 200 : Number(v)))
      .pipe(z.number().int().min(10).max(5000)),
  })
  .refine((d) => (d.lat === null) === (d.lng === null), {
    message: "經緯度必須同時提供或同時留空",
    path: ["lat"],
  })
  .refine((d) => d.lat === null || (d.lat >= -90 && d.lat <= 90), {
    message: "緯度需介於 -90 到 90",
    path: ["lat"],
  })
  .refine((d) => d.lng === null || (d.lng >= -180 && d.lng <= 180), {
    message: "經度需介於 -180 到 180",
    path: ["lng"],
  });

export async function updateCaseAction(
  _prev: CaseFormState,
  formData: FormData
): Promise<CaseFormState> {
  await requireRole(["office_staff", "owner"]);

  const parsed = EditCaseSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return {
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    };
  }
  const { caseId, ...data } = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase
    .from("cases")
    .update({
      name: data.name,
      code: data.code || null,
      company: data.company,
      location: data.location || null,
      client: data.client || null,
      started_at: data.started_at || null,
      expected_end: data.expected_end || null,
      notes: data.notes || null,
      lat: data.lat,
      lng: data.lng,
      geofence_radius_m: data.geofence_radius_m,
    })
    .eq("id", caseId);

  if (error) {
    throw wrapDbError(error, "儲存失敗");
  }

  revalidatePath("/cases");
  revalidatePath(links.case(caseId));
  redirect(links.case(caseId));
}

const PatchCaseSchema = z
  .object({
    caseId: z.string().uuid(),
    name: z.string().trim().min(1, "案件名稱必填").max(200).optional(),
    code: z.string().trim().max(60).optional(),
    company: z.enum(COMPANIES, { message: "請選擇承接公司" }).optional(),
    location: z.string().trim().max(200).optional(),
    client: z.string().trim().max(120).optional(),
    started_at: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式錯誤"), z.literal("")]).optional(),
    expected_end: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式錯誤"), z.literal("")]).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict();

export type PatchCaseInput = z.input<typeof PatchCaseSchema>;

/**
 * 只改幾個欄位、不跳頁（AI 問答的「修改案件」確認卡用，2026-12-16）。
 * 跟 updateCaseAction 同一套角色與欄位規則；差別是只更新有帶的欄位（座標不在這裡改），成功回 ok 而不是 redirect。
 */
export async function patchCaseAction(
  input: PatchCaseInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await requireRole(["office_staff", "owner"]);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }
  const parsed = PatchCaseSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "資料格式錯誤" };
  const { caseId, ...fields } = parsed.data;

  const update: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    // 可清空的欄位空字串存 null(跟 updateCaseAction 一致);name / company 不會是空的(schema 擋)
    update[k] = v === "" ? null : v;
  }
  if (Object.keys(update).length === 0) return { ok: false, error: "沒有要改的欄位" };

  const supabase = await createClient();
  if ("started_at" in update || "expected_end" in update) {
    const { data: cur } = await supabase
      .from("cases")
      .select("started_at, expected_end")
      .eq("id", caseId)
      .maybeSingle();
    const start = "started_at" in update ? update.started_at : (cur?.started_at as string | null);
    const end = "expected_end" in update ? update.expected_end : (cur?.expected_end as string | null);
    if (start && end && end < start) return { ok: false, error: "預計完工日早於開工日" };
  }

  const { data: rows, error } = await supabase.from("cases").update(update).eq("id", caseId).select("id");
  if (error) return { ok: false, error: wrapDbError(error, "儲存失敗").message };
  if (!rows || rows.length === 0) return { ok: false, error: "找不到這個案件，或沒有權限修改" };

  revalidatePath("/cases");
  revalidatePath(links.case(caseId));
  return { ok: true };
}

const DeleteCaseSchema = z.object({
  caseId: z.string().uuid(),
});

export async function deleteCaseAction(formData: FormData) {
  await requireRole(["office_staff", "owner"]);

  const parsed = DeleteCaseSchema.safeParse({
    caseId: String(formData.get("caseId") ?? ""),
  });
  if (!parsed.success) return;
  const { caseId } = parsed.data;

  const supabase = await createClient();

  // case_work_items / tender_imports 透過 ON DELETE CASCADE 自動清掉
  const { error } = await supabase.from("cases").delete().eq("id", caseId);
  if (error) {
    throw wrapDbError(error, "刪除失敗");
  }

  revalidatePath("/cases");
  redirect("/cases");
}
