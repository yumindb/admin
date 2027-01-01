import type { SupabaseClient } from "@supabase/supabase-js";
import { STAGE_FOR_ROLE } from "@/lib/approvals/stages";
import { loadLeavingsByIds, loadWaitingLeavingIds } from "@/lib/leaving/data";
import type { Leaving } from "@/lib/leaving/types";
import { loadForms, loadWaitingIds, type OvertimeForm } from "@/lib/overtime/data";
import { loadRequests, loadWaitingRequestIds, type HrRequest } from "@/lib/requests/data";
import type { ApprovalStage, LeaveType, UserRole } from "@/lib/types";

/**
 * 「現在等這個人簽」的文件清單(消息頁用,2026-08-06)。
 *
 * 業主要求消息頁也要看得到「該我簽的」,而且**簽完就消失**。
 * 待簽是狀態不是事件 — 所以不寫進 app_messages(事件式通知還要配對刪除,
 * 批簽 / 退回 / 撤回每條路都得記得清,漏一條就殘留假通知),
 * 而是每次進頁面即時查:日誌停在我這關 + 請假輪到我簽。
 * 簽掉之後 status / current_stage 一變,下次 render 自然就不在了。
 *
 * 查詢條件刻意跟 /approvals 頁與 layout 的 badge 完全同一套,三個地方數字才會對得起來。
 */

/** 消息頁一次最多列這麼多份 — 再多就該去 /approvals 用批簽清 */
const LIST_LIMIT = 50;

export type PendingSignableLog = {
  id: string;
  log_date: string;
  caseName: string | null;
  caseCode: string | null;
  supervisorName: string | null;
};

export type PendingSignableLeave = {
  id: string;
  leave_type: LeaveType;
  start_at: string;
  end_at: string;
  total_hours: number;
  applicantName: string | null;
};

export type PendingSignables = {
  /** 這個角色簽的是哪一關(field_assistant 為 null,兩個清單必為空) */
  stage: ApprovalStage | null;
  logs: PendingSignableLog[];
  leaves: PendingSignableLeave[];
  /** 加班單:直屬主管、協理是登記的人,跟角色無關 */
  overtime: OvertimeForm[];
  /** 預支、津貼:輪到他簽,或等他匯款 */
  requests: HrRequest[];
  /** 離職單:等他簽收 */
  leaving: Leaving[];
};

type LogRow = {
  id: string;
  log_date: string;
  submitted_at: string | null;
  cases: { name: string; code: string | null } | null;
  profiles: { full_name: string } | null;
};

type LeaveRow = {
  id: string;
  leave_type: LeaveType;
  start_at: string;
  end_at: string;
  total_hours: number;
  applicant: { full_name: string } | null;
};

/**
 * 等 actor 簽核的日誌 + 請假。查詢失敗回空清單 — 消息頁的主角是消息,
 * 待簽區塊掛了不能把整頁拖下水(規則同 listMessages)。
 */
export async function listPendingSignables(
  supabase: SupabaseClient,
  actor: { id: string; role: UserRole },
): Promise<PendingSignables> {
  const stage = STAGE_FOR_ROLE[actor.role] ?? null;

  const logsPromise = stage
    ? (() =>
        supabase
          .from("daily_logs")
          .select(
            "id, log_date, submitted_at, cases(name, code), profiles!daily_logs_supervisor_id_fkey(full_name)",
          )
          .eq("status", "submitted")
          .eq("current_stage", stage)
          .order("submitted_at", { ascending: true })
          .limit(LIST_LIMIT)
      )()
    : null;

  const leavesPromise = stage
    ? supabase
        .from("leave_requests")
        .select(
          "id, leave_type, start_at, end_at, total_hours, applicant:profiles!applicant_id(full_name)",
        )
        .eq("status", "pending")
        .eq("current_step", actor.role)
        .neq("applicant_id", actor.id)
        .order("submitted_at", { ascending: true })
        .limit(LIST_LIMIT)
    : null;

  const overtimePromise = loadWaitingIds(actor.id)
    .then((ids) => loadForms(ids.slice(0, LIST_LIMIT)))
    .catch((e: Error) => {
      console.error("[messages] 待簽加班單查詢失敗:", e.message);
      return [];
    });
  const requestsPromise = loadWaitingRequestIds(actor.id)
    .then((ids) => loadRequests(ids.slice(0, LIST_LIMIT)))
    .catch((e: Error) => {
      console.error("[messages] 待簽預支、津貼查詢失敗:", e.message);
      return [];
    });
  // 跟 layout 的紅色數字同一個條件:工地的帳號不查
  const leavingPromise =
    actor.role === "field_assistant" || actor.role === "site_supervisor"
      ? []
      : loadWaitingLeavingIds(actor.id)
          .then((ids) => loadLeavingsByIds(ids.slice(0, LIST_LIMIT)))
          .catch((e: Error) => {
            console.error("[messages] 待簽收離職單查詢失敗:", e.message);
            return [];
          });
  const [logsRes, leavesRes, overtime, requests, leaving] = await Promise.all([
    logsPromise,
    leavesPromise,
    overtimePromise,
    requestsPromise,
    leavingPromise,
  ]);

  if (logsRes?.error) {
    console.error("[messages] 待簽日誌查詢失敗:", logsRes.error.message);
  }
  if (leavesRes?.error) {
    console.error("[messages] 待簽請假查詢失敗:", leavesRes.error.message);
  }

  const logRows = (logsRes?.data ?? []) as unknown as LogRow[];

  return {
    stage,
    logs: logRows.map((l) => ({
      id: l.id,
      log_date: l.log_date,
      caseName: l.cases?.name ?? null,
      caseCode: l.cases?.code ?? null,
      supervisorName: l.profiles?.full_name ?? null,
    })),
    leaves: ((leavesRes?.data ?? []) as unknown as LeaveRow[]).map((r) => ({
      id: r.id,
      leave_type: r.leave_type,
      start_at: r.start_at,
      end_at: r.end_at,
      total_hours: r.total_hours,
      applicantName: r.applicant?.full_name ?? null,
    })),
    overtime,
    requests,
    leaving,
  };
}
