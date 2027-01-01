"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { noteActivity } from "@/lib/monitor/server";
import { after } from "next/server";
import { tryGetActor, type Actor } from "@/lib/auth/require-role";
import { hasPerm } from "@/lib/perms/server";
import { createClient } from "@/lib/supabase/server";
import { evaluateGeofence } from "@/lib/geo";
import { accountMismatch } from "@/lib/offline-account";
import { normalizePhotoPaths } from "@/lib/supabase/storage";
import type { FieldReportPhoto } from "@/lib/types";
import { links } from "@/lib/links";
import { cleanSubVendors, subVendorsError, type SubVendor } from "@/lib/logs/sub-vendors";
import { taipeiDay } from "@/lib/attendance/punch";
import { shortDateLabel } from "@/lib/payroll/schedule";
import { resolvePressedAt } from "@/lib/attendance/punch";

const PHOTO_BUCKET = "daily-photos";

/** 隱式 GPS 戳記(migration-2.22) */
export type SubmitLocationInput = {
  lat: number;
  lng: number;
  accuracy_m: number | null;
};

async function requireReporter() {
  const actor = await tryGetActor();
  if (!actor) return { ok: false as const, error: "未登入" };
  if (!(await hasPerm(actor, "field-reports.create"))) {
    return { ok: false as const, error: "「新增回報」沒有開給你的帳號，需要的話請跟核定人說" };
  }
  return { ok: true as const, supabase: await createClient(), userId: actor.id, role: actor.role, name: actor.fullName ?? "員工" };
}

/** 刪除 / 封存別人的回報:辦公室助理、核定人,而且要看得到「現場回報」 */
async function canManageReports(actor: Actor): Promise<boolean> {
  return (actor.role === "office_staff" || actor.role === "owner") && (await hasPerm(actor, "mod.field-reports"));
}

type ReportPayload = {
  caseId: string;
  note: string;
  photos: FieldReportPhoto[];
  /** 下包廠商;沒有就是空的或不帶 */
  subs?: SubVendor[];
  submitLocation?: SubmitLocationInput | null;  // 隱式 GPS 戳記
  /** 寫這筆回報的帳號 — 跟現在登入的人不同就不收(共用裝置、頁面開著時換人登入) */
  accountId?: string;
  /** 手機產生的編號 — 同一則回報重送(沒收到回覆、離線補送)只會有一筆 */
  clientId?: string;
  /**
   * 寫的那一刻與送出的那一刻(手機的時間)。離線的回報可能隔天才送到,
   * created_at 要記寫的那天,「那天那個工地有沒有回報」才算得對(lib/attendance/site-report.ts)。
   */
  pressedAt?: string;
  sentAt?: string;
};

/** retry = 伺服器一時寫不進去(不是內容不對),可以晚點再送 */
export type CreateFieldReportResult =
  | { ok: true; reportId: string }
  | { ok: false; error: string; accountMismatch?: boolean; retry?: boolean };

const NOTE_REQUIRED = "請寫說明，只有照片不算回報";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function createFieldReportAction(
  payload: ReportPayload,
): Promise<CreateFieldReportResult> {
  const ctx = await requireReporter();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { supabase, userId } = ctx;
  const mismatch = accountMismatch(payload.accountId, userId);
  if (mismatch) return mismatch;

  if (!payload.caseId) return { ok: false, error: "請選案場" };
  const trimmedNote = payload.note.trim();
  // 帶 pressedAt 的是手機裡補送的:更新前就存著的可能只有照片,照收(只有照片不算有回報),不要卡在手機裡
  if (!trimmedNote && (payload.photos.length === 0 || !payload.pressedAt)) {
    return { ok: false, error: NOTE_REQUIRED };
  }

  const subs = cleanSubVendors(payload.subs);
  const subsWrong = subVendorsError(subs);
  if (subsWrong) return { ok: false, error: subsWrong };

  // 隱式 GPS 戳記 — 算距離 + within
  const insertPayload: Record<string, unknown> = {
    case_id: payload.caseId,
    author_id: userId,
    note: trimmedNote || null,
    // 上傳 action 回的是 signed URL(client 預覽用),進 DB 收斂成 storage path
    photos: normalizePhotoPaths(payload.photos, PHOTO_BUCKET),
  };
  if (subs.length > 0) insertPayload.subs = subs;
  const clientId = payload.clientId && UUID.test(payload.clientId) ? payload.clientId : null;
  if (clientId) insertPayload.client_id = clientId;
  // 換算不出來、太久以前的照收,時間就記收到的這一刻
  const written = resolvePressedAt(payload.pressedAt, payload.sentAt, Date.now());
  if (payload.pressedAt && written.ok) insertPayload.created_at = written.at.toISOString();
  if (payload.submitLocation) {
    const loc = payload.submitLocation;
    const { data: caseRow } = await supabase
      .from("cases")
      .select("lat, lng, geofence_radius_m")
      .eq("id", payload.caseId)
      .maybeSingle();
    const evald = evaluateGeofence(
      {
        lat: (caseRow?.lat as number | null) ?? null,
        lng: (caseRow?.lng as number | null) ?? null,
        geofence_radius_m: (caseRow?.geofence_radius_m as number) ?? 200,
      },
      { lat: loc.lat, lng: loc.lng },
    );
    insertPayload.submit_lat = loc.lat;
    insertPayload.submit_lng = loc.lng;
    insertPayload.submit_accuracy_m = loc.accuracy_m;
    insertPayload.submit_distance_m = evald.distanceM;
    insertPayload.submit_within_geofence = evald.withinGeofence;
  }

  const { data, error } = await supabase
    .from("field_reports")
    .insert(insertPayload)
    .select("id")
    .single();
  if (error || !data) {
    if (error?.code === "23505" && clientId) {
      const { data: sent } = await supabase
        .from("field_reports")
        .select("id")
        .eq("client_id", clientId)
        .eq("author_id", userId)
        .maybeSingle();
      if (sent) return { ok: true, reportId: sent.id as string };
    }
    // 23503 = 案件被刪了,再送也不會過
    return {
      ok: false,
      error: "儲存失敗：" + (error?.message ?? "unknown"),
      ...(error?.code === "23503" ? {} : { retry: true }),
    };
  }

  // LINE 通知辦公室助理有新回報(不阻塞、失敗不影響回報)
  const newReportId = data.id as string;
  void noteActivity({ target: links.fieldReport(newReportId) });
  after(async () => {
    const { notifyFieldReportCreated } = await import(
      "@/lib/notifications/events"
    );
    await notifyFieldReportCreated(newReportId);
    // 主管已經確認過那天的出工 → 補了回報,「回報合格」跟著打勾
    const { refreshReported } = await import("@/lib/day-check/refresh");
    await refreshReported(userId, taipeiDay(written.ok && payload.pressedAt ? written.at : new Date()));
  });

  revalidatePath("/field-reports");
  revalidatePath("/logs/new");
  revalidatePath("/attendance");
  return { ok: true, reportId: data.id as string };
}

export async function updateFieldReportAction(payload: ReportPayload & { reportId: string }) {
  const ctx = await requireReporter();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { supabase, userId } = ctx;

  if (!payload.reportId) return { ok: false, error: "缺少回報編號" };
  if (!payload.caseId) return { ok: false, error: "請選案場" };
  const trimmedNote = payload.note.trim();
  if (!trimmedNote) return { ok: false, error: NOTE_REQUIRED };
  const subs = cleanSubVendors(payload.subs);
  const subsWrong = subVendorsError(subs);
  if (subsWrong) return { ok: false, error: subsWrong };

  // 只能改自己的 pending
  const { data: existing } = await supabase
    .from("field_reports")
    .select("*")
    .eq("id", payload.reportId)
    .maybeSingle();
  if (!existing) return { ok: false, error: "找不到回報" };
  if (existing.author_id !== userId) {
    return { ok: false, error: "只能改自己的回報" };
  }
  if (existing.status !== "pending") {
    return { ok: false, error: "已合併或封存的回報無法修改" };
  }

  const { error } = await supabase
    .from("field_reports")
    .update({
      case_id: payload.caseId,
      note: trimmedNote || null,
      photos: normalizePhotoPaths(payload.photos, PHOTO_BUCKET),
      ...("subs" in existing ? { subs } : {}),
    })
    .eq("id", payload.reportId);
  if (error) return { ok: false, error: "更新失敗：" + error.message };

  const day = taipeiDay(existing.created_at as string);
  after(async () => {
    const { refreshReported } = await import("@/lib/day-check/refresh");
    await refreshReported(userId, day);
    if (existing.passed !== false || !existing.judged_by) return;
    const { messageReportFixed } = await import("@/lib/notifications/events");
    await messageReportFixed({
      reportId: payload.reportId,
      to: existing.judged_by as string,
      name: ctx.name,
      site: shortDateLabel(day),
      date: day,
      actorId: userId,
    });
  });

  revalidatePath("/field-reports");
  revalidatePath(links.fieldReport(payload.reportId));
  revalidatePath("/logs/new");
  return { ok: true, reportId: payload.reportId };
}

/**
 * 刪除回報 — 兩條路徑:
 *   1. 作者本人,status='pending':寫錯了想砍掉
 *   2. 辦公室助理 / 老闆:處理過(下載照片或併入日誌)後想清掉,任何狀態都能刪
 *
 * 已 merged 進日誌的回報請改用「封存」(archiveFieldReportAction),
 * 因為 daily_logs 還靠這筆 record 顯示「來自哪份回報」的審計連結。
 */
export async function deleteFieldReportAction(formData: FormData) {
  const reportId = String(formData.get("reportId") ?? "");
  if (!reportId) return;
  const supabase = await createClient();
  const actor = await tryGetActor();
  if (!actor) return;

  const { data: existing } = await supabase
    .from("field_reports")
    .select("author_id, status")
    .eq("id", reportId)
    .maybeSingle();
  if (!existing) return;

  const isAuthorPending =
    existing.author_id === actor.id && existing.status === "pending";
  if (!isAuthorPending && !(await canManageReports(actor))) return;

  // merged 的不允許實刪 — 改用封存。讓辦公室助理改按「封存」按鈕。
  if (existing.status === "merged") return;

  await supabase.from("field_reports").delete().eq("id", reportId);

  revalidatePath("/field-reports");
  revalidatePath("/logs/new");
  redirect("/field-reports");
}

/**
 * 封存回報(辦公室助理 / 老闆專用)— 標 archived 不刪。
 * 用在已合併進日誌、或想暫存當審計紀錄但不再進整合流程的情境。
 */
export async function archiveFieldReportAction(formData: FormData) {
  const reportId = String(formData.get("reportId") ?? "");
  if (!reportId) return { ok: false, error: "缺少回報編號" };

  const supabase = await createClient();
  const actor = await tryGetActor();
  if (!actor) return { ok: false, error: "未登入" };
  if (!(await canManageReports(actor))) {
    return { ok: false, error: "只有辦公室助理或核定人可以封存回報" };
  }

  const { error } = await supabase
    .from("field_reports")
    .update({ status: "archived" })
    .eq("id", reportId);
  if (error) return { ok: false, error: error.message };

  revalidatePath("/field-reports");
  revalidatePath(links.fieldReport(reportId));
  return { ok: true };
}
