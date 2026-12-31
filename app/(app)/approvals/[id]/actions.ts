"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { noteActivity } from "@/lib/monitor/server";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { loadAlertThresholds } from "@/lib/alerts/settings";
import { tryGetActor } from "@/lib/auth/require-role";
import { hasPerm } from "@/lib/perms/server";
import { generatePdfForLog } from "@/lib/pdf/generate";
import { STAGE_FOR_ROLE } from "@/lib/approvals/stages";
import { REVIEW_STAGE, canEndorseLog } from "@/lib/approvals/review-stage";
import { extractStoragePath } from "@/lib/supabase/storage";
import type { ApprovalStage, UserRole } from "@/lib/types";
import { links } from "@/lib/links";

const SIGNATURE_BUCKET = "signatures";

/**
 * 簽名圖進 DB 前收斂成 storage path。
 *
 * uploadSignatureAction / stampSignatureAction 回給 client 的是 signed URL
 * (要當場預覽),client 原樣送回來 → 以前就直接存進 log_approvals.signature_url,
 * 存的是幾小時後失效的 token。讀取端(PDF、簽核歷程)本來就會重新簽,存 path 才對。
 */
function signaturePath(url: string | null | undefined): string | null {
  return url ? extractStoragePath(url, SIGNATURE_BUCKET) : null;
}

/**
 * 正式簽核流(Phase 2.5 起每關都收簽名;2026-09-09 拿掉雙簽):
 *   stage='fill'    → site_supervisor 送出時即簽(寫在 saveLogAction)
 *   stage='audit'   → office_staff(辦公室助理審核)   ← fill 後直接進這關
 *   stage='approve' → owner(核定人;一位簽完就 approved + 產 PDF)
 *
 *   stage='review' **不是關卡**:審閱人的加簽(endorseLogAction),辦公室審核通過後
 *   隨時可簽、不動 daily_logs、不進 PDF — 見 lib/approvals/review-stage.ts。
 *
 * 規則:
 *   - 操作者的 role 必須對應當前 stage(對照表在 lib/approvals/stages.ts),否則拒絕
 *   - 每關都要附簽名圖
 *   - 通過 → 推進到下一 stage(approve 通過則 status='approved' + current_stage=null)
 *   - 退回 → status='rejected' + current_stage=null,supervisor 編輯後重送回 audit
 */

const NEXT_STAGE: Record<ApprovalStage, ApprovalStage | null> = {
  fill: "audit",
  audit: "approve",
  review: null,            // 不是關卡(加簽),不會出現在 current_stage
  approve: null,           // 核定完成
};

type ActPayload = {
  logId: string;
  signatureUrl?: string;   // approveStageAction 必填（每關都要簽）；rejectStageAction 不需要
  comment?: string;        // 退回必填，通過可選
};

/**
 * 走共用的 tryGetActor(本機驗 JWT + 檢查帳號是否停用)。
 * 以前這裡自己 getUser() + 撈 profile:每個簽核動作多打一趟 Auth server,
 * 也沒看 is_active — 停用的帳號在 token 過期前(最長 1 小時)還能簽。
 */
async function getActor() {
  const supabase = await createClient();
  const actor = await tryGetActor();
  if (!actor) return { supabase, user: null, role: null as UserRole | null, denied: "未登入" };
  if (!(await hasPerm(actor, "mod.approvals"))) {
    const denied = "「簽核」沒有開給你的帳號，需要的話請跟核定人說";
    return { supabase, user: null, role: null as UserRole | null, denied };
  }
  return { supabase, user: { id: actor.id }, role: actor.role, denied: "" };
}

/**
 * client 送回來的簽名 → storage path,而且必須是簽核人**自己資料夾**裡的檔案。
 * 所有人都讀得到 log_approvals.signature_url,不檢查的話可以拿別人的簽名路徑
 * 當成自己的簽名送出(PDF 上就會印出別人的筆跡)。
 */
function ownSignaturePath(url: string | null | undefined, userId: string): string | null {
  const path = signaturePath(url);
  return path && path.startsWith(`${userId}/`) ? path : null;
}

async function loadLogStage(supabase: Awaited<ReturnType<typeof createClient>>, logId: string) {
  const { data } = await supabase
    .from("daily_logs")
    .select("status, current_stage, submitted_at")
    .eq("id", logId)
    .maybeSingle();
  return data as {
    status: string;
    current_stage: ApprovalStage | null;
    submitted_at: string | null;
  } | null;
}

/**
 * 通過當前關卡。每關都要帶 signatureUrl。
 */
export async function approveStageAction(
  payload: ActPayload,
  // 內部參數:批簽(batchApproveAction)逐筆呼叫時抑制單筆 LINE 通知,
  // 改由批次結束後送彙總通知(省官方帳號訊息額度)。client 端不會帶。
  internal?: { suppressNotify?: boolean },
) {
  const { supabase, user, role, denied } = await getActor();
  if (!user || !role) return { ok: false as const, error: denied };

  const log = await loadLogStage(supabase, payload.logId);
  if (!log) return { ok: false as const, error: "找不到日誌" };
  if (log.status !== "submitted" || !log.current_stage) {
    return { ok: false as const, error: "此日誌不在簽核中" };
  }

  const allowedStage = STAGE_FOR_ROLE[role];
  if (allowedStage !== log.current_stage) {
    return {
      ok: false as const,
      error: "你的角色不負責當前關卡",
    };
  }

  if (!payload.signatureUrl) {
    return { ok: false as const, error: "請先簽名" };
  }
  const approveSignature = ownSignaturePath(payload.signatureUrl, user.id);
  if (!approveSignature) {
    return { ok: false as const, error: "簽名檔讀取失敗，請重新簽名一次" };
  }

  // 寫入順序:先 conditional update 日誌 → 成功才寫 approval 紀錄。
  // (1) Race 守護:兩個簽核者同時點,只有第一個 UPDATE 成功推進 stage;
  //     第二個 0 rows,直接 return,不會留下孤兒 approval 紀錄。
  // (2) Retry 守護:網路失敗使用者重點,第二次 UPDATE 也 0 rows(stage 已推進),
  //     不會寫第二筆 approval。
  const nextStage = NEXT_STAGE[log.current_stage];
  const expectedStage = log.current_stage;
  // 核定關:一位核定人簽完就 approved + 產 PDF(2026-09-09 業主拍板,雙簽已拿掉)
  const isApproveStage = nextStage === null;
  let finalized = false;
  if (isApproveStage) {
    const { data: rows, error: updErr } = await supabase
      .from("daily_logs")
      .update({
        status: "approved",
        current_stage: null,
        // 同時把 pdf_status 翻 'generating',讓 UI 顯示「產生中…」
        pdf_status: "generating",
        pdf_error: null,
      })
      .eq("id", payload.logId)
      .eq("status", "submitted")
      .eq("current_stage", expectedStage)
      .select("id");
    if (updErr) return { ok: false as const, error: "更新失敗：" + updErr.message };
    if (!rows || rows.length === 0) {
      return {
        ok: false as const,
        error: "日誌狀態剛被其他人變更，請重新整理再試一次",
      };
    }
    finalized = true;
  }

  if (finalized) {
    // 核定完成 → 背景產 PDF(不阻塞 response)。
    // 完成 / 失敗都要寫回 pdf_status,讓 UI 從 spinner 切到下載 / 重試。
    // 用 service-role 避免被 daily_logs RLS 擋(after() 跑在 user session 之後,
    // user 可能已登出 / token 過期)。
    after(async () => {
      const { createServiceClient } = await import("@/lib/supabase/server");
      const service = createServiceClient();
      try {
        const res = await generatePdfForLog(payload.logId);
        if (res.ok) {
          await service
            .from("daily_logs")
            .update({ pdf_status: "done", pdf_error: null })
            .eq("id", payload.logId);
        } else {
          console.error("[approveStageAction] PDF gen failed:", res.error);
          await service
            .from("daily_logs")
            .update({ pdf_status: "failed", pdf_error: res.error })
            .eq("id", payload.logId);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error("[approveStageAction] PDF gen threw:", msg);
        await service
          .from("daily_logs")
          .update({ pdf_status: "failed", pdf_error: msg })
          .eq("id", payload.logId);
      }
    });
  } else {
    // 一般關卡:推進到下一關
    const { data: rows, error: updErr } = await supabase
      .from("daily_logs")
      .update({ current_stage: nextStage })
      .eq("id", payload.logId)
      .eq("status", "submitted")
      .eq("current_stage", expectedStage)
      .select("id");
    if (updErr) return { ok: false as const, error: "更新失敗：" + updErr.message };
    if (!rows || rows.length === 0) {
      return {
        ok: false as const,
        error: "日誌狀態已被他人變更，請重新整理",
      };
    }
  }

  // UPDATE 已確保 stage 推進(這個請求是「贏家」),才寫 approval 紀錄。
  // 若這裡失敗,日誌已推進但 audit trail 缺一筆 — log 出來給管理者,後續可補。
  const { error: insErr } = await supabase.from("log_approvals").insert({
    log_id: payload.logId,
    stage: expectedStage,
    approver_id: user.id,
    decision: "approved",
    comment: payload.comment?.trim() || null,
    signature_url: approveSignature,
  });
  if (insErr) {
    console.error(
      "[approveStageAction] approval insert failed AFTER log advanced:",
      { logId: payload.logId, stage: expectedStage, err: insErr.message },
    );
  }

  // 站內消息:通過**但有留意見**才發(2026-08-04 業主拍板「有意見,再有消息就好」)。
  // 這條跟 LINE 無關 — 底下的人沒綁 LINE,以前意見寫了他們永遠不會知道。
  // 批簽也要發(suppressNotify 只擋 LINE 的額度問題,站內消息不吃額度)。
  const actorId = user.id;
  const stageComment = payload.comment?.trim();
  if (stageComment) {
    after(async () => {
      const { messageLogComment } = await import("@/lib/notifications/events");
      await messageLogComment(
        payload.logId,
        expectedStage,
        stageComment,
        actorId,
      );
    });
  }

  // LINE 通知(不阻塞、失敗不影響簽核):
  //   audit 過關 → 通知核定人
  //   核定完成 → 通知主任
  if (!internal?.suppressNotify) {
    after(async () => {
      const events = await import("@/lib/notifications/events");
      if (isApproveStage) {
        await events.notifyLogApproved(payload.logId, stageComment);
      } else if (nextStage === "approve") {
        await events.notifyLogAwaitingApproval(payload.logId);
      }
      // 核定關的待辦有變 → 更新核定人的 LINE 選單狀態(有/沒有未核定)
      const { syncOwnerApprovalMenus } = await import("@/lib/line/pending-menu");
      await syncOwnerApprovalMenus();
    });
  }

  revalidatePath("/approvals");
  revalidatePath(links.log(payload.logId));
  return { ok: true as const };
}

/**
 * 審閱人加簽(2026-09-13 業主定案:「跟流程無關,辦公室簽完後隨時可隨意加簽,
 * 只出現在系統上,不用出現在 PDF」)。
 *
 * - 條件:辦公室審核已通過(日誌停在核定關,或已核定)— canEndorseLog
 * - 只寫一筆 log_approvals(stage='review'),daily_logs 完全不動;不擋核定、不發 LINE
 * - 同一輪只能加簽一次(退回重送 / 撤回核定後可以再簽)
 * - 有寫意見才發站內消息(跟其他關一致)
 */
export async function endorseLogAction(payload: ActPayload) {
  const { supabase, user, role, denied } = await getActor();
  if (!user || !role) return { ok: false as const, error: denied };
  if (role !== "reviewer") {
    return { ok: false as const, error: "只有審閱人可以加簽" };
  }
  if (!payload.signatureUrl) {
    return { ok: false as const, error: "請先簽名" };
  }
  const endorseSignature = ownSignaturePath(payload.signatureUrl, user.id);
  if (!endorseSignature) {
    return { ok: false as const, error: "簽名檔讀取失敗，請重新簽名一次" };
  }

  const log = await loadLogStage(supabase, payload.logId);
  if (!log) return { ok: false as const, error: "找不到日誌" };
  if (!canEndorseLog(log)) {
    return {
      ok: false as const,
      error: "這份日誌還沒通過辦公室審核，通過後才能加簽",
    };
  }

  const { data: prior } = await supabase
    .from("log_approvals")
    .select("created_at")
    .eq("log_id", payload.logId)
    .eq("stage", REVIEW_STAGE)
    .eq("approver_id", user.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (
    prior &&
    (!log.submitted_at || (prior.created_at as string) >= log.submitted_at)
  ) {
    return { ok: false as const, error: "你已經加簽過這份日誌了" };
  }

  const { error: insErr } = await supabase.from("log_approvals").insert({
    log_id: payload.logId,
    stage: REVIEW_STAGE,
    approver_id: user.id,
    decision: "approved",
    comment: payload.comment?.trim() || null,
    signature_url: endorseSignature,
  });
  if (insErr) {
    return { ok: false as const, error: "加簽寫入失敗：" + insErr.message };
  }

  const actorId = user.id;
  const stageComment = payload.comment?.trim();
  if (stageComment) {
    after(async () => {
      const { messageLogComment } = await import("@/lib/notifications/events");
      await messageLogComment(payload.logId, REVIEW_STAGE, stageComment, actorId);
    });
  }

  revalidatePath("/approvals");
  revalidatePath(links.log(payload.logId));
  return { ok: true as const };
}

/**
 * 退回當前關卡。任一關退回 → status='rejected' + current_stage=null。
 * supervisor 編輯後重送會回到 review。
 */
export async function rejectStageAction(payload: ActPayload) {
  const { supabase, user, role, denied } = await getActor();
  if (!user || !role) return { ok: false as const, error: denied };
  if (!payload.comment?.trim())
    return { ok: false as const, error: "退回需要填原因" };

  const log = await loadLogStage(supabase, payload.logId);
  if (!log) return { ok: false as const, error: "找不到日誌" };
  if (log.status !== "submitted" || !log.current_stage) {
    return { ok: false as const, error: "此日誌不在簽核中" };
  }

  const allowedStage = STAGE_FOR_ROLE[role];
  if (allowedStage !== log.current_stage) {
    return { ok: false as const, error: "你的角色不負責當前關卡" };
  }

  // 寫入順序同 approveStageAction:先 conditional update → 成功才寫 approval 紀錄。
  const expectedStage = log.current_stage;
  const { data: rows, error: updErr } = await supabase
    .from("daily_logs")
    .update({ status: "rejected", current_stage: null })
    .eq("id", payload.logId)
    .eq("status", "submitted")
    .eq("current_stage", expectedStage)
    .select("id");
  if (updErr) return { ok: false as const, error: "更新失敗：" + updErr.message };
  if (!rows || rows.length === 0) {
    return {
      ok: false as const,
      error: "日誌狀態已被他人變更，請重新整理",
    };
  }

  const { error: insErr } = await supabase.from("log_approvals").insert({
    log_id: payload.logId,
    stage: expectedStage,
    approver_id: user.id,
    decision: "rejected",
    comment: payload.comment.trim(),
    // 退回不一定有簽名;有的話也只收本人的
    signature_url: ownSignaturePath(payload.signatureUrl, user.id),
  });
  if (insErr) {
    console.error(
      "[rejectStageAction] approval insert failed AFTER log rejected:",
      { logId: payload.logId, stage: expectedStage, err: insErr.message },
    );
  }

  // 通知主任:日誌被退回(附原因)。站內消息 + LINE 兩條都送 —
  // 沒綁 LINE 的人靠站內消息才看得到退回原因。
  const rejectComment = payload.comment.trim();
  const rejectActorId = user.id;
  after(async () => {
    const { notifyLogRejected, messageLogRejected } = await import(
      "@/lib/notifications/events"
    );
    await messageLogRejected(payload.logId, rejectComment, rejectActorId);
    await notifyLogRejected(payload.logId, rejectComment);
    const { syncOwnerApprovalMenus } = await import("@/lib/line/pending-menu");
    await syncOwnerApprovalMenus();
  });

  revalidatePath("/approvals");
  revalidatePath(links.log(payload.logId));
  return { ok: true as const };
}

/**
 * 批簽:對多個 logId 套用同一張簽名(signatureUrl)逐筆呼叫單筆 approve 邏輯。
 * 每筆都走原本的 conditional update 守 race condition,逐筆紀錄成功 / 失敗。
 *
 * 注意:
 *  - signatureUrl 由 client 先呼叫 uploadSignatureAction 上傳一次後拿到的 signed URL。
 *    每筆 log_approvals 共用同一張(URL 內含 storage path,getSignedUrls 會抽 path 重新籤)。
 *  - 4-concurrency 限流,避免同時打 DB 太多 / cancellable PDF after() 累積過多。
 *  - 任一筆失敗不中斷其他筆,失敗逐筆收集回傳。
 *  - 老闆關卡(approve)若有筆通過,各自會排背景 PDF 任務(after()),這部分由
 *    單筆 approveStageAction 處理。
 */
export async function batchApproveAction(payload: {
  logIds: string[];
  signatureUrl: string;
  comment?: string;
}): Promise<{
  ok: string[];
  failed: { logId: string; reason: string }[];
}> {
  const { logIds, signatureUrl, comment } = payload;
  const okList: string[] = [];
  const failed: { logId: string; reason: string }[] = [];

  if (!Array.isArray(logIds) || logIds.length === 0) {
    return { ok: okList, failed };
  }
  if (!signatureUrl) {
    // 整批拒絕:沒簽名
    return {
      ok: okList,
      failed: logIds.map((id) => ({ logId: id, reason: "缺簽名" })),
    };
  }

  // 4-concurrency worker pool(W4-1 同模式)
  const concurrency = Math.min(4, logIds.length);
  let cursor = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= logIds.length) return;
      const id = logIds[i];
      try {
        const res = await approveStageAction(
          {
            logId: id,
            signatureUrl,
            comment,
          },
          // 批簽抑制單筆通知,批完送彙總(見下方)
          { suppressNotify: true },
        );
        if (res.ok) {
          okList.push(id);
        } else {
          failed.push({ logId: id, reason: res.error });
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        failed.push({ logId: id, reason: msg });
      }
    }
  });
  await Promise.all(workers);

  void noteActivity({
    detail: `${okList.length} 份${failed.length > 0 ? `，另外 ${failed.length} 份沒簽成` : ""}`,
  });

  // 批簽彙總通知:一批只送一則(而不是 N 則),省官方帳號訊息額度。
  //   office_staff 批審核 → 通知核定人「N 份待核定」
  //   owner 批核定 → 依主任分組通知「已核定」
  if (okList.length > 0) {
    const { role } = await getActor();
    const finalizedIds = [...okList];
    after(async () => {
      const events = await import("@/lib/notifications/events");
      if (role === "office_staff") {
        await events.notifyLogsBatchAwaitingApproval(okList.length);
      } else if (role === "owner") {
        await events.notifyLogsBatchApproved(finalizedIds);
      }
      const { syncOwnerApprovalMenus } = await import("@/lib/line/pending-menu");
      await syncOwnerApprovalMenus();
    });
  }

  return { ok: okList, failed };
}

// ---------- 卡住日誌強制處理 (見 migration-2.24) ----------
// 天數門檻在提醒設定(lib/alerts/settings.ts):卡得夠久 → 核定人 / 辦公室助理可「強制退回填表人」(規避 role-stage 對應)
// 卡得更久 → 核定人 / 辦公室助理可「直接刪除整份日誌」(audit trigger 留證)

function stuckDays(submittedAt: string | null): number | null {
  if (!submittedAt) return null;
  const ms = Date.now() - new Date(submittedAt).getTime();
  return Math.floor(ms / (24 * 60 * 60 * 1000));
}

/**
 * 強制退回卡住的日誌(核定人 / 辦公室助理 only,卡滿 force_reject_days 才開放)。
 * 不檢查 role 是否對應當前 stage,直接退到 'rejected'。
 * 寫一筆 log_approvals 記錄(stage 用日誌當前 stage,comment 前綴強制標記)。
 */
export async function forceRejectStuckLogAction(payload: {
  logId: string;
  comment: string;
}) {
  const { supabase, user, role, denied } = await getActor();
  if (!user || !role) return { ok: false as const, error: denied };
  if (role !== "office_staff" && role !== "owner") {
    return { ok: false as const, error: "只有辦公室助理或核定人可強制處理" };
  }
  const reason = payload.comment?.trim();
  if (!reason) return { ok: false as const, error: "請填強制退回原因" };

  const { data: log } = await supabase
    .from("daily_logs")
    .select("status, current_stage, submitted_at")
    .eq("id", payload.logId)
    .maybeSingle();
  if (!log) return { ok: false as const, error: "找不到日誌" };
  if (log.status !== "submitted" || !log.current_stage) {
    return { ok: false as const, error: "此日誌不在簽核中" };
  }
  const days = stuckDays(log.submitted_at);
  const { force_reject_days: minDays } = await loadAlertThresholds(supabase);
  if (days === null || days < minDays) {
    return {
      ok: false as const,
      error: `日誌卡住未滿 ${minDays} 天，請先請對應角色處理`,
    };
  }

  const expectedStage = log.current_stage;
  const { data: rows, error: updErr } = await supabase
    .from("daily_logs")
    .update({ status: "rejected", current_stage: null })
    .eq("id", payload.logId)
    .eq("status", "submitted")
    .eq("current_stage", expectedStage)
    .select("id");
  if (updErr) return { ok: false as const, error: "更新失敗：" + updErr.message };
  if (!rows || rows.length === 0) {
    return { ok: false as const, error: "日誌狀態已被他人變更，請重新整理" };
  }

  const { error: insErr } = await supabase.from("log_approvals").insert({
    log_id: payload.logId,
    stage: expectedStage,
    approver_id: user.id,
    decision: "rejected",
    comment: `[強制退回·卡 ${days} 天] ${reason}`,
    signature_url: null,
  });
  if (insErr) {
    console.error(
      "[forceRejectStuckLogAction] approval insert failed AFTER log rejected:",
      { logId: payload.logId, err: insErr.message },
    );
  }

  // 通知主任:日誌被強制退回(附原因)— 站內消息 + LINE
  const forceActorId = user.id;
  after(async () => {
    const { notifyLogRejected, messageLogRejected } = await import(
      "@/lib/notifications/events"
    );
    await messageLogRejected(payload.logId, reason, forceActorId, {
      forced: true,
    });
    await notifyLogRejected(payload.logId, reason, { forced: true });
    const { syncOwnerApprovalMenus } = await import("@/lib/line/pending-menu");
    await syncOwnerApprovalMenus();
  });

  revalidatePath("/approvals");
  revalidatePath(links.log(payload.logId));
  return { ok: true as const };
}

/**
 * 撤回核定(2026-08 業主要求)。
 *
 * 為什麼需要:
 *   主任填錯 / 填太少,常常是核定完才被發現。已核定的日誌一律鎖住不能改,
 *   以前只能整份重開。業主要求助理能把它拉回來改。
 *
 * 為什麼是「退回審核關」而不是「直接改已核定的日誌」:
 *   核定＝核定人已簽名並產出 PDF。如果允許直接改,已經簽過名的那份
 *   PDF 內容就跟系統對不上(對外可能已寄出)。改走「撤回 → 重新核定」:
 *     - 核定簽名作廢,要重新核定才算數
 *     - 舊 PDF 標成過期版本,重新核定時會重產
 *     - log_approvals 留一筆撤回紀錄,誰在何時為什麼撤回查得到
 *
 * 撤回後 status='submitted' + current_stage='audit'(回到辦公室助理那關),
 * 助理改完內容再往上送核定。
 */
export async function revokeApprovalAction(payload: {
  logId: string;
  reason: string;
}) {
  const { supabase, user, role, denied } = await getActor();
  if (!user || !role) return { ok: false as const, error: denied };
  if (role !== "office_staff" && role !== "owner") {
    return { ok: false as const, error: "只有辦公室助理或核定人可以撤回核定" };
  }
  const reason = payload.reason?.trim();
  if (!reason) return { ok: false as const, error: "請填撤回原因" };

  const { data: log } = await supabase
    .from("daily_logs")
    .select("status, pdf_path")
    .eq("id", payload.logId)
    .maybeSingle();
  if (!log) return { ok: false as const, error: "找不到日誌" };
  if (log.status !== "approved") {
    return { ok: false as const, error: "這份日誌不是已核定狀態" };
  }

  // 先寫軌跡再改狀態(同 saveLogAction 的 post_edit):
  // 寧可留下一筆「嘗試撤回」的紀錄,也不要日誌被撤回卻查不到是誰做的。
  // 助理寫 stage='approve' 的紀錄需要 migration-2.31 的 policy。
  const { error: insErr } = await supabase.from("log_approvals").insert({
    log_id: payload.logId,
    stage: "approve",
    approver_id: user.id,
    decision: "rejected",
    comment: `[撤回核定] ${reason}`,
    signature_url: null,
  });
  if (insErr) {
    return {
      ok: false as const,
      error:
        "撤回失敗，簽核紀錄寫不進去：" +
        insErr.message,
    };
  }

  // status guard:讀到 approved 之後才寫,擋住兩個人同時撤回
  const { data: rows, error: updErr } = await supabase
    .from("daily_logs")
    .update({ status: "submitted", current_stage: "audit" })
    .eq("id", payload.logId)
    .eq("status", "approved")
    .select("id");
  if (updErr) return { ok: false as const, error: "撤回失敗：" + updErr.message };
  if (!rows || rows.length === 0) {
    return { ok: false as const, error: "日誌狀態已被他人變更，請重新整理" };
  }

  // 舊 PDF 留著(對帳用),但標成 pending:重新核定時會重產覆蓋。
  // UI 端靠 status !== 'approved' 判斷「這是撤回前的版本」。
  if (log.pdf_path) {
    await supabase
      .from("daily_logs")
      .update({ pdf_status: "pending" })
      .eq("id", payload.logId);
  }

  // 站內消息:已核定的日誌被拉回來改,主任與經手過的人都該知道
  const revokeActorId = user.id;
  after(async () => {
    const { messageLogRevoked } = await import("@/lib/notifications/events");
    await messageLogRevoked(payload.logId, reason, revokeActorId);
  });

  revalidatePath("/approvals");
  revalidatePath("/logs");
  revalidatePath(links.log(payload.logId));
  return { ok: true as const };
}

/**
 * 強制刪除卡住的日誌(核定人 / 辦公室助理 only,卡滿 force_delete_days 才開放)。
 * audit trigger 會自動寫 audit_logs(before_values 含整筆 daily_log JSON)。
 * cascade delete:log_approvals / daily_log_revisions 一併刪除。
 * 照片 / PDF 不另刪 — 走每日 cleanup-orphan-photos cron 自動清。
 */
export async function forceDeleteStuckLogAction(payload: { logId: string }) {
  const { supabase, user, role, denied } = await getActor();
  if (!user || !role) return { ok: false as const, error: denied };
  if (role !== "office_staff" && role !== "owner") {
    return { ok: false as const, error: "只有辦公室助理或核定人可強制刪除" };
  }

  const { data: log } = await supabase
    .from("daily_logs")
    .select("status, current_stage, submitted_at")
    .eq("id", payload.logId)
    .maybeSingle();
  if (!log) return { ok: false as const, error: "找不到日誌" };
  if (log.status !== "submitted" || !log.current_stage) {
    return { ok: false as const, error: "此日誌不在簽核中" };
  }
  const days = stuckDays(log.submitted_at);
  const { force_delete_days: minDays } = await loadAlertThresholds(supabase);
  if (days === null || days < minDays) {
    return {
      ok: false as const,
      error: `日誌卡住未滿 ${minDays} 天，請先試「強制退回」`,
    };
  }

  const { error: delErr } = await supabase
    .from("daily_logs")
    .delete()
    .eq("id", payload.logId);
  if (delErr) return { ok: false as const, error: "刪除失敗：" + delErr.message };

  revalidatePath("/approvals");
  revalidatePath("/logs");
  return { ok: true as const };
}

/**
 * 簽完一份後跳到下一份「同 stage 由我負責」的待簽核。
 * 沒下一份就回 /approvals 列表。
 */
export async function nextPendingRedirect(currentLogId: string) {
  const { supabase, user, role } = await getActor();
  if (!user || !role) redirect("/logs");
  const allowedStage = STAGE_FOR_ROLE[role];
  if (!allowedStage) redirect("/logs");

  const { data } = await supabase
    .from("daily_logs")
    .select("id, submitted_at")
    .eq("status", "submitted")
    .eq("current_stage", allowedStage)
    .neq("id", currentLogId)
    .order("submitted_at", { ascending: true });
  const candidates = (data ?? []) as { id: string; submitted_at: string | null }[];
  if (candidates.length > 0) {
    redirect(links.approval(candidates[0].id));
  }
  redirect("/approvals");
}

/**
 * 取得當前角色「還剩多少份待簽」— 給 client 端 toast 顯示「已簽 + 還剩 N 份」用。
 * 不重定向。傳入 currentLogId 會排除掉那筆。
 */
export async function getPendingCount(currentLogId?: string): Promise<number> {
  const { supabase, user, role } = await getActor();
  if (!user || !role) return 0;
  const allowedStage = STAGE_FOR_ROLE[role];
  if (!allowedStage) return 0;

  let q = supabase
    .from("daily_logs")
    .select("id", { count: "exact", head: true })
    .eq("status", "submitted")
    .eq("current_stage", allowedStage);
  if (currentLogId) q = q.neq("id", currentLogId);
  const { count } = await q;
  return count ?? 0;
}
