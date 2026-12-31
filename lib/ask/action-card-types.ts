import type { ApprovalStage } from "@/lib/types";

/**
 * AI 問答確認卡的型別與標籤（server 產生、client 畫）。
 * 分開放是為了讓畫面那邊只載這個小檔，不把 zod schema 與查詢程式拉進瀏覽器。
 * 產生卡片的程式在 action-cards.ts。
 */

export type CaseFieldKey =
  | "name"
  | "code"
  | "company"
  | "location"
  | "client"
  | "started_at"
  | "expected_end"
  | "notes";

export const CASE_FIELD_LABEL: Record<CaseFieldKey, string> = {
  name: "案件名稱",
  code: "案件編號",
  company: "承接公司",
  location: "施工地點",
  client: "業主",
  started_at: "開工日期",
  expected_end: "預計完工日期",
  notes: "備註",
};

export type CaseStatus = "active" | "paused" | "closed";
export const CASE_STATUS_LABEL: Record<CaseStatus, string> = {
  active: "進行中",
  paused: "暫停",
  closed: "結案",
};

export type CloseChecklistLite = {
  unsignedCount: number;
  unquotedCount: number;
  unsignedNames: string[];
  pendingLogCount: number;
  draftLogCount: number;
  pendingReportCount: number;
};

export type LogBrief = { id: string; caseName: string; logDate: string; supervisor: string };

export type DownloadSpec =
  | { what: "case_work_items"; caseId: string; caseName: string }
  | { what: "case_monthly"; caseId: string; caseName: string; year: number; month: number }
  | { what: "cross_case"; caseIds: string[]; caseNames: string[] }
  | { what: "log_pdfs"; title: string; logIds: string[]; skipped: number };

export type ActionCard = { id: string } & (
  | {
      kind: "reject_log";
      logId: string;
      caseName: string;
      logDate: string;
      supervisor: string;
      stage: ApprovalStage;
      reason: string;
    }
  | {
      kind: "leave_decision";
      requestId: string;
      applicant: string;
      leaveType: string;
      /** 已排好的期間文字（台北時間，例 12/20 08:00 ～ 12/20 17:00）— 在伺服器排好，畫面不再自己轉時區 */
      period: string;
      hours: number | null;
      decision: "approve" | "reject";
      comment: string;
    }
  | {
      kind: "case_update";
      caseId: string;
      caseName: string;
      changes: { field: CaseFieldKey; before: string; after: string }[];
    }
  | {
      kind: "case_status";
      caseId: string;
      caseName: string;
      from: CaseStatus;
      to: CaseStatus;
      checklist: CloseChecklistLite | null;
    }
  | {
      kind: "extra_item";
      caseId: string;
      caseName: string;
      itemKind: "extra" | "unsigned";
      name: string;
      unit: string;
      quantity: string;
      unitPrice: string;
      brandNote: string;
    }
  | {
      kind: "mark_signed";
      caseId: string;
      caseName: string;
      workItemId: string;
      itemName: string;
      quantity: number | null;
      unit: string | null;
      unitPrice: number | null;
      totalPrice: number | null;
      contractNote: string;
    }
  | {
      kind: "extra_contract";
      caseId: string;
      caseName: string;
      name: string;
      bundlePrice: string;
      note: string;
      items: { id: string; name: string; totalPrice: number | null }[];
    }
  | {
      kind: "batch_approve";
      stage: ApprovalStage;
      logs: LogBrief[];
    }
  | { kind: "download"; spec: DownloadSpec }
);

