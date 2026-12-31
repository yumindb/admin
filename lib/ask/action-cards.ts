import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { COMPANIES } from "@/lib/companies";
import { STAGE_FOR_ROLE, STAGE_LABEL } from "@/lib/approvals/stages";
import { canActOnLeave, LEAVE_TYPE_LABEL } from "@/lib/leave";
import type { ApprovalStage, LeaveType, UserRole } from "@/lib/types";
import { AskQueryError } from "./query";

/**
 * AI 問答的「確認卡」（2026-12-16，docs/AI-ASSISTANT-DESIGN.md §14 第一批）。
 *
 * 原則：AI 不寫任何資料。這裡的工具只做三件事 —
 *   1. 驗證 AI 給的參數（zod）
 *   2. 用**提問者本人**的 Supabase client 把要改的那筆讀出來，先檢查「這個人現在能不能做」
 *      （角色、狀態），不能做就回錯誤讓 AI 告訴他，不放卡片
 *   3. 組成一張卡片（給人看的內容＋按下去要送的參數）送到畫面上
 * 人按下卡片上的按鈕，前端呼叫的是**原本那一支 server action**（app/(app)/ask/action-cards.tsx），
 * 權限檢查、RLS、DB trigger、通知全部照舊。這裡的預先檢查只是讓 AI 別放出一張按了也會失敗的卡片。
 *
 * 不交給 AI 的（§14「不」與「簽」）：手寫簽名的關卡、薪資金額、密碼帳號權限、刪除、打卡。
 */

export * from "./action-card-types";
import type { ActionCard, CaseFieldKey, CaseStatus, CloseChecklistLite, DownloadSpec, LogBrief } from "./action-card-types";
import { CASE_STATUS_LABEL } from "./action-card-types";

/** 卡片種類 → 工具名稱與一句話（進度顯示用） */
export const CARD_TOOL_LABEL: Record<string, string> = {
  propose_reject_log: "準備退回日誌的確認卡",
  propose_leave_decision: "準備假單的確認卡",
  propose_case_update: "準備修改案件的確認卡",
  propose_case_status: "準備改案件狀態的確認卡",
  propose_extra_item: "準備新增項目的確認卡",
  propose_mark_signed: "準備標記簽約的確認卡",
  propose_extra_contract: "準備追加合約的確認卡",
  prepare_batch_approval: "整理要批簽的日誌",
  prepare_download: "準備下載",
};

export const CARD_TOOL_NAMES = Object.keys(CARD_TOOL_LABEL);

/* ------------------------------------------------------------------ */
/* 工具定義（順序固定 — 快取前綴的一部分）                              */
/* ------------------------------------------------------------------ */

const ID = { type: "string", description: "uuid" } as const;

export const CARD_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "propose_reject_log",
    description:
      "放一張「退回施工日誌」確認卡（不會直接退回）。只能退回目前卡在提問者那一關的日誌（核定人 = 待核定、辦公室助理 = 待審核）。" +
      "reason 寫退回原因，主任會看到，要具體（哪個工項、少了什麼）；使用者沒講原因就先問，不要自己編。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        log_id: { ...ID, description: "daily_logs.id" },
        reason: { type: "string", description: "退回原因（1–500 字）" },
      },
      required: ["log_id", "reason"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_leave_decision",
    description:
      "放一張「核准／退回假單」確認卡（不會直接處理）。只能處理目前輪到提問者那一關、而且不是他自己申請的假單。" +
      "退回時 comment 必填（申請人會看到）；核准的 comment 選填。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        request_id: { ...ID, description: "leave_requests.id" },
        decision: { type: "string", enum: ["approve", "reject"] },
        comment: { type: "string", description: "意見或退回原因（最多 500 字）" },
      },
      required: ["request_id", "decision"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_case_update",
    description:
      "放一張「修改案件資料」確認卡，卡片會列出每個欄位的修改前後（不會直接改）。changes 只放要改的欄位。" +
      "日期 YYYY-MM-DD；要清空某欄就給空字串（案件名稱、承接公司不能清空）。座標、工項不在這裡改。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        case_id: { ...ID, description: "cases.id" },
        changes: {
          type: "object",
          properties: {
            name: { type: "string" },
            code: { type: "string" },
            company: { type: "string", enum: [...COMPANIES] },
            location: { type: "string" },
            client: { type: "string" },
            started_at: { type: "string", description: "YYYY-MM-DD 或空字串" },
            expected_end: { type: "string", description: "YYYY-MM-DD 或空字串" },
            notes: { type: "string" },
          },
          additionalProperties: false,
        },
      },
      required: ["case_id", "changes"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_case_status",
    description:
      "放一張「改案件狀態」確認卡（不會直接改）：active 進行中／paused 暫停／closed 結案。" +
      "結案時卡片會自動列出還沒處理的事（未簽約項目、沒報價的、簽核中的日誌、待處理的現場回報），你回答時也提醒他看。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        case_id: { ...ID, description: "cases.id" },
        status: { type: "string", enum: ["active", "paused", "closed"] },
      },
      required: ["case_id", "status"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_extra_item",
    description:
      "放一張「新增合約外／未簽約臨時項目」確認卡（不會直接新增）。kind：extra = 合約外（已談好、要另外請款）、" +
      "unsigned = 未簽約臨時項目（先做了、還沒簽約）。分不清時用 unsigned，並在回答裡說明。數量、單價不知道就不要填。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        case_id: { ...ID, description: "cases.id" },
        kind: { type: "string", enum: ["extra", "unsigned"] },
        name: { type: "string", description: "項目名稱" },
        unit: { type: "string", description: "單位，例 式、M、M2、組" },
        quantity: { type: "number" },
        unit_price: { type: "number", description: "單價（新台幣）" },
        brand_note: { type: "string", description: "品牌／規格備註" },
      },
      required: ["case_id", "kind", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_mark_signed",
    description:
      "放一張「未簽約項目 → 已簽約」確認卡（不會直接改）。那一項要先有單價（報過價）。contract_note 寫簽約備註（例：12/16 業主口頭同意、報價單編號）；使用者沒講就先問。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        work_item_id: { ...ID, description: "case_work_items.id（item_type 要是 unsigned）" },
        contract_note: { type: "string", description: "簽約備註（1–500 字）" },
      },
      required: ["work_item_id", "contract_note"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_extra_contract",
    description:
      "放一張「建立追加合約」確認卡（不會直接建）：把同一案的幾筆未簽約項目打包成一份已簽約的追加合約。" +
      "work_item_ids 都要是該案、item_type unsigned、還沒綁合約的項目。bundle_price 是談定的總價，沒談就不填（系統用各項複價加總）。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        case_id: { ...ID, description: "cases.id" },
        name: { type: "string", description: "合約名稱，例「三樓追加照明」" },
        work_item_ids: { type: "array", items: { type: "string" }, description: "case_work_items.id，1–50 筆" },
        bundle_price: { type: "number" },
        note: { type: "string" },
      },
      required: ["case_id", "name", "work_item_ids"],
      additionalProperties: false,
    },
  },
  {
    name: "prepare_batch_approval",
    description:
      "整理好要一起簽的日誌：卡片列出這幾份，按鈕打開批簽頁並預先勾好。**簽名仍要使用者在批簽頁自己簽（或蓋自己的圖章）**，這個工具不會簽任何東西。" +
      "只能放目前卡在提問者那一關的日誌（最多 50 份）。先查過內容，把有疑慮的（被助理改過、無施工、備註寫到問題、工項數量異常）排除並在回答裡說明。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        log_ids: { type: "array", items: { type: "string" }, description: "daily_logs.id，1–50 筆" },
      },
      required: ["log_ids"],
      additionalProperties: false,
    },
  },
  {
    name: "prepare_download",
    description:
      "放一張下載卡，使用者按了才產生檔案。what：" +
      "case_work_items = 某案工項表 Excel（case_id）；case_monthly = 某案月報 Excel（case_id、year、month）；" +
      "cross_case = 跨案工項總表 Excel（case_ids，1–30 案）；log_pdfs = 某案某段期間已核定日誌的 PDF 打包 zip（case_id、from、to，日期 YYYY-MM-DD，最多 100 份）。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        what: { type: "string", enum: ["case_work_items", "case_monthly", "cross_case", "log_pdfs"] },
        case_id: ID,
        case_ids: { type: "array", items: { type: "string" } },
        year: { type: "integer" },
        month: { type: "integer" },
        from: { type: "string" },
        to: { type: "string" },
      },
      required: ["what"],
      additionalProperties: false,
    },
  },
];

/* ------------------------------------------------------------------ */
/* 輸入驗證                                                             */
/* ------------------------------------------------------------------ */

const uuid = z.string().uuid("id 格式不對（要用查到的 uuid）");
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期要是 YYYY-MM-DD");
const dateOrEmpty = z.union([dateStr, z.literal("")]);

const RejectLogInput = z
  .object({ log_id: uuid, reason: z.string().trim().min(1, "退回原因必填").max(500) })
  .strict();
const LeaveDecisionInput = z
  .object({
    request_id: uuid,
    decision: z.enum(["approve", "reject"]),
    comment: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((d) => d.decision !== "reject" || Boolean(d.comment), { message: "退回假單要有原因" });
const CaseUpdateInput = z
  .object({
    case_id: uuid,
    changes: z
      .object({
        name: z.string().trim().min(1, "案件名稱不能清空").max(200).optional(),
        code: z.string().trim().max(60).optional(),
        company: z.enum(COMPANIES).optional(),
        location: z.string().trim().max(200).optional(),
        client: z.string().trim().max(120).optional(),
        started_at: dateOrEmpty.optional(),
        expected_end: dateOrEmpty.optional(),
        notes: z.string().trim().max(2000).optional(),
      })
      .strict(),
  })
  .strict();
const CaseStatusInput = z.object({ case_id: uuid, status: z.enum(["active", "paused", "closed"]) }).strict();
const ExtraItemInput = z
  .object({
    case_id: uuid,
    kind: z.enum(["extra", "unsigned"]),
    name: z.string().trim().min(1, "名稱必填").max(500),
    unit: z.string().trim().max(40).optional(),
    quantity: z.number().finite().nonnegative().optional(),
    unit_price: z.number().finite().nonnegative().optional(),
    brand_note: z.string().trim().max(500).optional(),
  })
  .strict();
const MarkSignedInput = z
  .object({ work_item_id: uuid, contract_note: z.string().trim().min(1, "簽約備註必填").max(500) })
  .strict();
const ExtraContractInput = z
  .object({
    case_id: uuid,
    name: z.string().trim().min(1, "合約名稱必填").max(200),
    work_item_ids: z.array(uuid).min(1, "至少要 1 筆項目").max(50),
    bundle_price: z.number().finite().nonnegative().optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();
const BatchApprovalInput = z.object({ log_ids: z.array(uuid).min(1).max(50) }).strict();
const DownloadInput = z
  .object({
    what: z.enum(["case_work_items", "case_monthly", "cross_case", "log_pdfs"]),
    case_id: uuid.optional(),
    case_ids: z.array(uuid).max(30).optional(),
    year: z.number().int().min(2000).max(2100).optional(),
    month: z.number().int().min(1).max(12).optional(),
    from: dateStr.optional(),
    to: dateStr.optional(),
  })
  .strict();

/* ------------------------------------------------------------------ */
/* 卡片準備                                                             */
/* ------------------------------------------------------------------ */

/** perms = 這個人的有效權限(lib/perms),跟按下按鈕時 server action 驗的同一套 */
export type CardActor = { id: string; role: UserRole; perms: ReadonlySet<string> };

export type CardOutcome =
  | { ok: true; card: ActionCard; summary: string; aiNote: Record<string, unknown> }
  | { ok: false; error: string };

const NO_CASE_EDIT = "這個人沒有「新增、編輯案件」的權限";
const NO_SIGN = "這個人沒有「簽核」的權限";
const fail = (error: string): CardOutcome => ({ ok: false, error });
const issues = (e: z.ZodError) => `參數不對：${e.issues.map((i) => i.message).join("；")}`;
const cardId = () => crypto.randomUUID();
const PENDING_NOTE =
  "確認卡已經顯示在畫面上，還沒有執行。請告訴使用者看一下卡片內容，按卡片上的按鈕才會執行；不要說已經做好了。";

async function caseName(supabase: SupabaseClient, caseId: string): Promise<{ name: string; status: string } | null> {
  const { data, error } = await supabase.from("cases").select("name, code, status").eq("id", caseId).maybeSingle();
  if (error) throw new AskQueryError(`查案件失敗：${error.message}`);
  if (!data) return null;
  return { name: data.code ? `${data.name}（${data.code}）` : (data.name as string), status: data.status as string };
}

async function namesOf(supabase: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const uniq = [...new Set(ids.filter(Boolean))];
  if (uniq.length === 0) return out;
  const { data } = await supabase.from("profiles").select("id, full_name").in("id", uniq);
  for (const p of (data ?? []) as { id: string; full_name: string | null }[]) out.set(p.id, p.full_name ?? "—");
  return out;
}

type LogRow = {
  id: string;
  log_date: string;
  status: string;
  current_stage: ApprovalStage | null;
  supervisor_id: string | null;
  cases: { name: string; code: string | null } | null;
};

async function loadLogs(supabase: SupabaseClient, ids: string[]): Promise<LogRow[]> {
  const { data, error } = await supabase
    .from("daily_logs")
    .select("id, log_date, status, current_stage, supervisor_id, cases(name, code)")
    .in("id", ids);
  if (error) throw new AskQueryError(`查日誌失敗：${error.message}`);
  return (data ?? []) as unknown as LogRow[];
}

function logCaseName(l: LogRow): string {
  return l.cases ? (l.cases.code ? `${l.cases.name}（${l.cases.code}）` : l.cases.name) : "—";
}

export async function prepareCard(
  supabase: SupabaseClient,
  actor: CardActor,
  name: string,
  rawInput: unknown,
): Promise<CardOutcome> {
  switch (name) {
    case "propose_reject_log": {
      const p = RejectLogInput.safeParse(rawInput);
      if (!p.success) return fail(issues(p.error));
      if (!actor.perms.has("mod.approvals")) return fail(NO_SIGN);
      const myStage = STAGE_FOR_ROLE[actor.role];
      if (!myStage) return fail("這個人的角色沒有簽核關卡，不能退回日誌");
      const [log] = await loadLogs(supabase, [p.data.log_id]);
      if (!log) return fail("找不到這份日誌");
      if (log.status !== "submitted" || log.current_stage !== myStage) {
        return fail(`這份日誌現在不在他的關卡（他負責「${STAGE_LABEL[myStage]}」；這份狀態是 ${log.status}／${log.current_stage ?? "—"}），不能退回`);
      }
      const names = await namesOf(supabase, [log.supervisor_id ?? ""]);
      const card: ActionCard = {
        id: cardId(),
        kind: "reject_log",
        logId: log.id,
        caseName: logCaseName(log),
        logDate: log.log_date,
        supervisor: names.get(log.supervisor_id ?? "") ?? "—",
        stage: myStage,
        reason: p.data.reason,
      };
      return { ok: true, card, summary: `退回日誌確認卡：${card.caseName} ${log.log_date}`, aiNote: { note: PENDING_NOTE } };
    }

    case "propose_leave_decision": {
      const p = LeaveDecisionInput.safeParse(rawInput);
      if (!p.success) return fail(issues(p.error));
      const { data: req, error } = await supabase
        .from("leave_requests")
        .select("id, applicant_id, leave_type, start_at, end_at, total_hours, status, current_step")
        .eq("id", p.data.request_id)
        .maybeSingle();
      if (error) throw new AskQueryError(`查假單失敗：${error.message}`);
      if (!req) return fail("找不到這張假單");
      if (
        !canActOnLeave(
          { applicant_id: req.applicant_id as string, status: req.status as "pending", current_step: req.current_step as UserRole | null },
          actor.role,
          actor.id,
        )
      ) {
        return fail("這張假單現在不是輪到他簽（可能已處理、還在前一關，或是他自己申請的）");
      }
      const names = await namesOf(supabase, [req.applicant_id as string]);
      const card: ActionCard = {
        id: cardId(),
        kind: "leave_decision",
        requestId: req.id as string,
        applicant: names.get(req.applicant_id as string) ?? "—",
        leaveType: LEAVE_TYPE_LABEL[req.leave_type as LeaveType] ?? String(req.leave_type),
        period: `${taipeiMinute(req.start_at as string)} ～ ${taipeiMinute(req.end_at as string)}`,
        hours: (req.total_hours as number | null) ?? null,
        decision: p.data.decision,
        comment: p.data.comment ?? "",
      };
      const verb = p.data.decision === "approve" ? "核准" : "退回";
      return { ok: true, card, summary: `${verb}假單確認卡：${card.applicant}`, aiNote: { note: PENDING_NOTE } };
    }

    case "propose_case_update": {
      const p = CaseUpdateInput.safeParse(rawInput);
      if (!p.success) return fail(issues(p.error));
      if (!actor.perms.has("cases.manage")) return fail(NO_CASE_EDIT);
      const { data: row, error } = await supabase
        .from("cases")
        .select("id, name, code, company, location, client, started_at, expected_end, notes")
        .eq("id", p.data.case_id)
        .maybeSingle();
      if (error) throw new AskQueryError(`查案件失敗：${error.message}`);
      if (!row) return fail("找不到這個案件");
      const changes: { field: CaseFieldKey; before: string; after: string }[] = [];
      for (const [k, v] of Object.entries(p.data.changes) as [CaseFieldKey, string | undefined][]) {
        if (v === undefined) continue;
        const before = (row[k] as string | null) ?? "";
        if (before === v) continue;
        changes.push({ field: k, before, after: v });
      }
      if (changes.length === 0) return fail("這些欄位跟現在的值一樣，沒有要改的");
      const start = changes.find((c) => c.field === "started_at")?.after ?? (row.started_at as string | null) ?? "";
      const end = changes.find((c) => c.field === "expected_end")?.after ?? (row.expected_end as string | null) ?? "";
      if (start && end && end < start) return fail("預計完工日早於開工日");
      const card: ActionCard = {
        id: cardId(),
        kind: "case_update",
        caseId: row.id as string,
        caseName: row.code ? `${row.name}（${row.code}）` : (row.name as string),
        changes,
      };
      return { ok: true, card, summary: `修改案件確認卡：${card.caseName}（${changes.length} 個欄位）`, aiNote: { note: PENDING_NOTE } };
    }

    case "propose_case_status": {
      const p = CaseStatusInput.safeParse(rawInput);
      if (!p.success) return fail(issues(p.error));
      if (!actor.perms.has("cases.manage")) return fail(NO_CASE_EDIT);
      const c = await caseName(supabase, p.data.case_id);
      if (!c) return fail("找不到這個案件");
      if (c.status === p.data.status) return fail(`這個案件已經是「${CASE_STATUS_LABEL[p.data.status]}」`);
      const checklist = p.data.status === "closed" ? await closeChecklist(supabase, p.data.case_id) : null;
      const card: ActionCard = {
        id: cardId(),
        kind: "case_status",
        caseId: p.data.case_id,
        caseName: c.name,
        from: c.status as CaseStatus,
        to: p.data.status,
        checklist,
      };
      return {
        ok: true,
        card,
        summary: `改案件狀態確認卡：${c.name} → ${CASE_STATUS_LABEL[p.data.status]}`,
        aiNote: { note: PENDING_NOTE, ...(checklist ? { close_checklist: checklist } : {}) },
      };
    }

    case "propose_extra_item": {
      const p = ExtraItemInput.safeParse(rawInput);
      if (!p.success) return fail(issues(p.error));
      if (!actor.perms.has("cases.manage") && !actor.perms.has("logs.write")) return fail("這個人不能新增合約外／未簽約項目");
      const c = await caseName(supabase, p.data.case_id);
      if (!c) return fail("找不到這個案件");
      const card: ActionCard = {
        id: cardId(),
        kind: "extra_item",
        caseId: p.data.case_id,
        caseName: c.name,
        itemKind: p.data.kind,
        name: p.data.name,
        unit: p.data.unit ?? "",
        quantity: p.data.quantity === undefined ? "" : String(p.data.quantity),
        unitPrice: p.data.unit_price === undefined ? "" : String(p.data.unit_price),
        brandNote: p.data.brand_note ?? "",
      };
      return { ok: true, card, summary: `新增項目確認卡：${c.name}／${p.data.name}`, aiNote: { note: PENDING_NOTE } };
    }

    case "propose_mark_signed": {
      const p = MarkSignedInput.safeParse(rawInput);
      if (!p.success) return fail(issues(p.error));
      if (!actor.perms.has("cases.manage")) return fail(NO_CASE_EDIT);
      const { data: it, error } = await supabase
        .from("case_work_items")
        .select("id, case_id, name, item_type, unit, quantity, unit_price, total_price")
        .eq("id", p.data.work_item_id)
        .maybeSingle();
      if (error) throw new AskQueryError(`查工項失敗：${error.message}`);
      if (!it) return fail("找不到這個項目");
      if (it.item_type !== "unsigned") return fail("只有未簽約項目（item_type unsigned）可以標記為已簽約");
      if (it.unit_price === null) return fail("這一項還沒有單價（沒報價），要先到案件頁填單價才能標記簽約");
      const c = await caseName(supabase, it.case_id as string);
      const card: ActionCard = {
        id: cardId(),
        kind: "mark_signed",
        caseId: it.case_id as string,
        caseName: c?.name ?? "—",
        workItemId: it.id as string,
        itemName: it.name as string,
        quantity: (it.quantity as number | null) ?? null,
        unit: (it.unit as string | null) ?? null,
        unitPrice: (it.unit_price as number | null) ?? null,
        totalPrice: (it.total_price as number | null) ?? null,
        contractNote: p.data.contract_note,
      };
      return { ok: true, card, summary: `標記簽約確認卡：${card.itemName}`, aiNote: { note: PENDING_NOTE } };
    }

    case "propose_extra_contract": {
      const p = ExtraContractInput.safeParse(rawInput);
      if (!p.success) return fail(issues(p.error));
      if (!actor.perms.has("cases.manage")) return fail(NO_CASE_EDIT);
      const c = await caseName(supabase, p.data.case_id);
      if (!c) return fail("找不到這個案件");
      const ids = [...new Set(p.data.work_item_ids)];
      const { data: rows, error } = await supabase
        .from("case_work_items")
        .select("id, case_id, name, item_type, extra_contract_id, total_price")
        .in("id", ids);
      if (error) throw new AskQueryError(`查工項失敗：${error.message}`);
      const items = (rows ?? []) as {
        id: string;
        case_id: string;
        name: string;
        item_type: string;
        extra_contract_id: string | null;
        total_price: number | null;
      }[];
      if (items.length !== ids.length) return fail("有項目找不到");
      const bad = items.filter((i) => i.case_id !== p.data.case_id || i.item_type !== "unsigned" || i.extra_contract_id);
      if (bad.length) return fail(`這幾項不能打包（不是這個案件的未簽約項目，或已經綁了合約）：${bad.map((b) => b.name).join("、")}`);
      const card: ActionCard = {
        id: cardId(),
        kind: "extra_contract",
        caseId: p.data.case_id,
        caseName: c.name,
        name: p.data.name,
        bundlePrice: p.data.bundle_price === undefined ? "" : String(p.data.bundle_price),
        note: p.data.note ?? "",
        items: items.map((i) => ({ id: i.id, name: i.name, totalPrice: i.total_price })),
      };
      return { ok: true, card, summary: `追加合約確認卡：${c.name}／${p.data.name}（${items.length} 項）`, aiNote: { note: PENDING_NOTE } };
    }

    case "prepare_batch_approval": {
      const p = BatchApprovalInput.safeParse(rawInput);
      if (!p.success) return fail(issues(p.error));
      if (!actor.perms.has("mod.approvals")) return fail(NO_SIGN);
      const myStage = STAGE_FOR_ROLE[actor.role];
      if (!myStage) return fail("這個人的角色沒有簽核關卡");
      const logs = await loadLogs(supabase, [...new Set(p.data.log_ids)]);
      const ok = logs.filter((l) => l.status === "submitted" && l.current_stage === myStage);
      if (ok.length === 0) return fail(`這些日誌都不在他的「${STAGE_LABEL[myStage]}」關卡`);
      const names = await namesOf(supabase, ok.map((l) => l.supervisor_id ?? ""));
      const briefs: LogBrief[] = ok
        .map((l) => ({
          id: l.id,
          caseName: logCaseName(l),
          logDate: l.log_date,
          supervisor: names.get(l.supervisor_id ?? "") ?? "—",
        }))
        .sort((a, b) => a.logDate.localeCompare(b.logDate) || a.caseName.localeCompare(b.caseName));
      const dropped = p.data.log_ids.length - ok.length;
      const card: ActionCard = { id: cardId(), kind: "batch_approve", stage: myStage, logs: briefs };
      return {
        ok: true,
        card,
        summary: `整理批簽：${briefs.length} 份${dropped > 0 ? `（${dropped} 份不在他的關卡，沒放進去）` : ""}`,
        aiNote: {
          note: "卡片已顯示，按鈕會打開批簽頁並勾好這幾份；簽名要他自己在批簽頁簽（或蓋自己的圖章）。不要說已經簽好或核定了。",
          included: briefs.length,
          not_in_his_stage: dropped,
        },
      };
    }

    case "prepare_download": {
      const p = DownloadInput.safeParse(rawInput);
      if (!p.success) return fail(issues(p.error));
      const d = p.data;
      if (d.what === "case_work_items" || d.what === "case_monthly") {
        if (!d.case_id) return fail("要給 case_id");
        if (!actor.perms.has(d.what === "case_monthly" ? "cases.manage" : "mod.cases")) return fail("這個人不能下載這份報表");
        const c = await caseName(supabase, d.case_id);
        if (!c) return fail("找不到這個案件");
        if (d.what === "case_work_items") {
          return download({ what: "case_work_items", caseId: d.case_id, caseName: c.name }, `工項表：${c.name}`);
        }
        if (!d.year || !d.month) return fail("月報要給 year 與 month");
        return download(
          { what: "case_monthly", caseId: d.case_id, caseName: c.name, year: d.year, month: d.month },
          `月報：${c.name} ${d.year}/${d.month}`,
        );
      }
      if (d.what === "cross_case") {
        if (!d.case_ids?.length) return fail("要給 case_ids");
        if (!actor.perms.has("mod.reports")) return fail("這個人不能下載跨案總表");
        const { data, error } = await supabase.from("cases").select("id, name").in("id", d.case_ids);
        if (error) throw new AskQueryError(`查案件失敗：${error.message}`);
        const found = (data ?? []) as { id: string; name: string }[];
        if (found.length === 0) return fail("找不到這些案件");
        return download(
          { what: "cross_case", caseIds: found.map((f) => f.id), caseNames: found.map((f) => f.name) },
          `跨案總表：${found.length} 案`,
        );
      }
      // log_pdfs
      if (!d.case_id || !d.from || !d.to) return fail("日誌 PDF 要給 case_id、from、to");
      if (d.to < d.from) return fail("結束日早於開始日");
      if (!actor.perms.has("mod.logs")) return fail("這個人不能下載日誌 PDF");
      const c = await caseName(supabase, d.case_id);
      if (!c) return fail("找不到這個案件");
      const { data, error } = await supabase
        .from("daily_logs")
        .select("id, status")
        .eq("case_id", d.case_id)
        .gte("log_date", d.from)
        .lte("log_date", d.to)
        .order("log_date", { ascending: true })
        .limit(500);
      if (error) throw new AskQueryError(`查日誌失敗：${error.message}`);
      const all = (data ?? []) as { id: string; status: string }[];
      const approved = all.filter((l) => l.status === "approved");
      if (approved.length === 0) return fail(`${c.name} 在 ${d.from}～${d.to} 沒有已核定的日誌（共 ${all.length} 份，都還沒核定）`);
      if (approved.length > 100) return fail(`已核定的日誌有 ${approved.length} 份，一次最多 100 份，請把期間縮短`);
      return download(
        {
          what: "log_pdfs",
          title: `${c.name}　${d.from}～${d.to}`,
          logIds: approved.map((l) => l.id),
          skipped: all.length - approved.length,
        },
        `日誌 PDF：${c.name} ${approved.length} 份`,
      );
    }
  }
  return fail(`沒有這個工具：${name}`);
}

/** 12/20 08:00（台北時間；自己拼，不靠各環境不一樣的 Intl 輸出格式） */
export function taipeiMinute(iso: string): string {
  const t = new Date(new Date(iso).getTime() + 8 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${t.getUTCMonth() + 1}/${t.getUTCDate()} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
}

function download(spec: DownloadSpec, summary: string): CardOutcome {
  return {
    ok: true,
    card: { id: cardId(), kind: "download", spec },
    summary: `下載卡：${summary}`,
    aiNote: {
      note: "下載卡已顯示，使用者按了才會產生檔案。",
      ...(spec.what === "log_pdfs" ? { approved_logs: spec.logIds.length, not_yet_approved: spec.skipped } : {}),
    },
  };
}

/** 跟 getCloseChecklistAction 同一套條件（那支會再驗權限；這裡用同一個人的 client 讀） */
async function closeChecklist(supabase: SupabaseClient, caseId: string): Promise<CloseChecklistLite> {
  const [{ data: unsigned }, { count: pendingLogs }, { count: draftLogs }, { count: pendingReports }] = await Promise.all([
    supabase.from("case_work_items").select("id, name, unit_price").eq("case_id", caseId).eq("item_type", "unsigned"),
    supabase.from("daily_logs").select("id", { count: "exact", head: true }).eq("case_id", caseId).eq("status", "submitted"),
    supabase.from("daily_logs").select("id", { count: "exact", head: true }).eq("case_id", caseId).eq("status", "draft"),
    supabase.from("field_reports").select("id", { count: "exact", head: true }).eq("case_id", caseId).eq("status", "pending"),
  ]);
  const rows = (unsigned ?? []) as { id: string; name: string; unit_price: number | null }[];
  const unquoted = rows.filter((r) => r.unit_price === null);
  const quoted = rows.filter((r) => r.unit_price !== null);
  return {
    unsignedCount: rows.length,
    unquotedCount: unquoted.length,
    unsignedNames: [...unquoted, ...quoted].slice(0, 8).map((r) => r.name),
    pendingLogCount: pendingLogs ?? 0,
    draftLogCount: draftLogs ?? 0,
    pendingReportCount: pendingReports ?? 0,
  };
}
