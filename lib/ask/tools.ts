import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { COMPANIES } from "@/lib/companies";
import {
  computeCaseProgress,
  type ProgressItem,
  type ProgressLog,
} from "@/lib/case-progress";
import { ASK_TABLE_NAMES } from "./catalog";
import {
  AggregateInput,
  AskQueryError,
  QueryRowsInput,
  runAggregate,
  runQueryRows,
} from "./query";
import { CARD_TOOLS, CARD_TOOL_LABEL, prepareCard, type ActionCard, type CardActor } from "./action-cards";

/**
 * AI 問答的工具清單（全部用提問者本人的 Supabase client 跑）。
 * 查詢類全部唯讀；propose_new_case 也不寫資料 — 只在畫面上放一張建案確認卡，建不建由使用者按（tender-attachment.ts）。
 * 2026-12-16 起多了一批確認卡工具（action-cards.ts）：退回日誌、假單、改案件、合約外與追加合約、批簽整理、下載。
 * 一樣只放卡片，按下去走原本的 server action。
 *
 * ⚠ 順序與內容要固定：工具定義是 prompt 快取前綴的一部分，順序一變快取就失效。
 */

const FILTER_SCHEMA = {
  type: "array",
  description:
    "篩選條件（AND）。op：eq neq gt gte lt lte ilike（value 用 % 當萬用字元，例 %許%）in（用 values）is_null not_null。" +
    "日期與時間用 ISO 字串（timestamptz 欄位請帶 +08:00）。jsonb 的 ->> 取出來是文字，數字大小比較請改用 aggregate 或撈回來自己算。",
  items: {
    type: "object",
    properties: {
      column: { type: "string", description: "欄位，或 jsonb 欄位->鍵 / jsonb 欄位->>鍵" },
      op: {
        type: "string",
        enum: ["eq", "neq", "gt", "gte", "lt", "lte", "ilike", "in", "is_null", "not_null"],
      },
      value: { type: ["string", "number", "boolean", "null"] },
      values: { type: "array", items: { type: ["string", "number", "boolean"] } },
    },
    required: ["column", "op"],
    additionalProperties: false,
  },
} as const;

export const ASK_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "query_rows",
    description:
      "從一張表撈資料列（唯讀）。回傳 total（符合條件的總數，不受 limit 影響）、rows、truncated。" +
      "只問「有幾筆」時 select 只放 id、limit 設 1，看 total 就好。只能查資料目錄列出的表與欄位。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        table: { type: "string", enum: ASK_TABLE_NAMES },
        select: {
          type: "array",
          items: { type: "string" },
          description: "要的欄位；jsonb 可寫 manpower->day_labor（結果鍵名變成 manpower_day_labor）",
        },
        filters: FILTER_SCHEMA,
        order: {
          type: "array",
          items: {
            type: "object",
            properties: { column: { type: "string" }, ascending: { type: "boolean" } },
            required: ["column", "ascending"],
            additionalProperties: false,
          },
        },
        limit: { type: "integer", description: "1–200，預設 50" },
      },
      required: ["table", "select"],
      additionalProperties: false,
    },
  },
  {
    name: "aggregate",
    description:
      "分組統計（唯讀）：count／count_distinct／sum／avg／min／max，最多依 2 個欄位分組，最多掃 20,000 列，回傳最多 200 組（依第一個統計值由大到小）。" +
      "例：各案件這個月的點工人數合計 = table daily_logs、filters log_date 區間、group_by [case_id]、metrics [{fn: sum, column: manpower->day_labor}]。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        table: { type: "string", enum: ASK_TABLE_NAMES },
        filters: FILTER_SCHEMA,
        group_by: { type: "array", items: { type: "string" }, description: "0–2 個欄位" },
        metrics: {
          type: "array",
          items: {
            type: "object",
            properties: {
              fn: { type: "string", enum: ["count", "count_distinct", "sum", "avg", "min", "max"] },
              column: { type: "string", description: "count 可以不填（算列數）" },
            },
            required: ["fn"],
            additionalProperties: false,
          },
        },
      },
      required: ["table", "metrics"],
      additionalProperties: false,
    },
  },
  {
    name: "case_progress",
    description:
      "算案件進度（跟儀表板、案件總覽同一套算法）：value_pct = 完成產值 ÷ 合約總價、item_pct = 工項完成率平均；都是 %。" +
      "不給 case_ids 就算全部進行中（active）的案件。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        case_ids: { type: "array", items: { type: "string" }, description: "cases.id；最多 30 個" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "propose_new_case",
    description:
      "使用者附了標單、要開新案時用：在畫面上放一張「建立案件」確認卡，欄位先幫他填好。" +
      "這個工具**不會**建立案件 — 使用者看過、改過、自己按「建立案件」才會建，標單裡的工項會一併匯入。" +
      "沒有附標單時不能用。同一題只呼叫一次。",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "案件名稱（通常用標單表頭的工程名稱，太長可以精簡）" },
        company: {
          type: "string",
          enum: [...COMPANIES],
          description: "承接公司；使用者沒說就不要填，讓他在卡片上選",
        },
        code: { type: "string", description: "案件編號；只有標單寫了工程編號或使用者指定時才填，不填系統會自動編號" },
        location: { type: "string", description: "施工地點" },
        client: { type: "string", description: "業主" },
        started_at: { type: "string", description: "開工日 YYYY-MM-DD；使用者有說才填" },
        expected_end: { type: "string", description: "預計完工日 YYYY-MM-DD；使用者有說才填" },
        notes: { type: "string", description: "備註；使用者有交代才填" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  ...CARD_TOOLS,
];

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));
const optDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期要是 YYYY-MM-DD")
  .nullish()
  .or(z.literal(""))
  .transform((v) => (v ? v : null));

export const CaseProposalInput = z
  .object({
    name: z.string().trim().min(1, "案件名稱必填").max(200),
    company: z.enum(COMPANIES).nullish().transform((v) => v ?? null),
    code: optText(60),
    location: optText(200),
    client: optText(120),
    started_at: optDate,
    expected_end: optDate,
    notes: optText(2000),
  })
  .strict();

export type CaseProposal = z.infer<typeof CaseProposalInput>;

/** 工具執行時的情境（這一題有沒有附標單、這個人能不能開案、提問者是誰 — 確認卡要先檢查他能不能做） */
export type AskToolContext = { hasAttachment: boolean; canCreateCase: boolean; actor?: CardActor };

/** 不知道是誰在問 = 什麼都查不到 */
const NO_PERMS: ReadonlySet<string> = new Set();

const CaseProgressInput = z
  .object({ case_ids: z.array(z.string().uuid()).max(30).nullish() })
  .strict();

export type ToolOutcome = {
  /** 給 AI 的結果（JSON 字串） */
  content: string;
  isError: boolean;
  /** 給人看的一句話（進度顯示、稽核紀錄） */
  summary: string;
  rows?: number;
  /** propose_new_case 成功時：要畫在畫面上的建案確認卡 */
  proposal?: CaseProposal;
  /** 其他確認卡工具成功時：要畫在畫面上的卡片 */
  card?: ActionCard;
};

const TABLE_LABEL: Record<string, string> = {
  cases: "案件",
  case_work_items: "工項",
  extra_contracts: "追加合約",
  daily_logs: "施工日誌",
  log_approvals: "簽核紀錄",
  field_reports: "現場回報",
  leave_requests: "請假單",
  attendance_days: "出勤登記",
  attendance_events: "打卡紀錄",
  profiles: "帳號名單",
  employees: "員工名冊",
  tender_imports: "標單匯入紀錄",
};

/** 工具開始跑時顯示的那一句（「正在查施工日誌…」） */
export function toolStartLabel(name: string, input: unknown): string {
  const table = (input as { table?: string } | null)?.table;
  const what = table ? (TABLE_LABEL[table] ?? table) : "";
  if (name === "query_rows") return `查${what || "資料"}`;
  if (name === "aggregate") return `統計${what || "資料"}`;
  if (name === "case_progress") return "算案件進度";
  if (name === "propose_new_case") return "準備建案確認卡";
  return CARD_TOOL_LABEL[name] ?? name;
}

async function caseProgress(
  supabase: SupabaseClient,
  input: z.infer<typeof CaseProgressInput>,
): Promise<{ cases: unknown[] }> {
  let casesQ = supabase.from("cases").select("id, code, name, status, started_at, expected_end");
  casesQ = input.case_ids?.length ? casesQ.in("id", input.case_ids) : casesQ.eq("status", "active");
  const { data: cases, error } = await casesQ.order("created_at", { ascending: true }).limit(100);
  if (error) throw new AskQueryError(`查案件失敗：${error.message}`);
  const ids = (cases ?? []).map((c) => c.id as string);
  if (ids.length === 0) return { cases: [] };

  const [items, logs] = await Promise.all([
    fetchAllRows<ProgressItem>((from, to) =>
      supabase
        .from("case_work_items")
        .select("id, case_id, item_type, quantity, total_price, skipped")
        .in("case_id", ids)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<ProgressLog>((from, to) =>
      supabase
        .from("daily_logs")
        .select("id, case_id, status, work_items")
        .in("case_id", ids)
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);
  if (items.error) throw new AskQueryError(`查工項失敗：${items.error.message}`);
  if (logs.error) throw new AskQueryError(`查日誌失敗：${logs.error.message}`);

  const progress = computeCaseProgress(items.data, logs.data);
  return {
    cases: (cases ?? []).map((c) => {
      const p = progress.get(c.id as string);
      return { ...c, value_pct: p?.valuePct ?? null, item_pct: p?.itemPct ?? null };
    }),
  };
}

/**
 * 執行一個工具。輸入一律先驗證（eager_input_streaming 開著時，API 不幫忙驗，
 * SDK 的寬鬆解析可能給出被截斷的物件）。失敗不丟例外，回 isError 讓 AI 自己修正。
 */
export async function runAskTool(
  supabase: SupabaseClient,
  name: string,
  rawInput: unknown,
  ctx: AskToolContext = { hasAttachment: false, canCreateCase: false },
): Promise<ToolOutcome> {
  const fail = (message: string): ToolOutcome => ({
    content: JSON.stringify({ error: message }),
    isError: true,
    summary: `失敗：${message}`,
  });
  try {
    if (name === "query_rows") {
      const parsed = QueryRowsInput.safeParse(rawInput);
      if (!parsed.success) return fail(`參數不對：${parsed.error.issues.map((i) => i.message).join("；")}`);
      const r = await runQueryRows(supabase, parsed.data, ctx.actor?.perms ?? NO_PERMS);
      return {
        content: JSON.stringify(r),
        isError: false,
        summary: `${TABLE_LABEL[r.table] ?? r.table}：符合 ${r.total ?? "?"} 筆，取 ${r.returned} 筆`,
        rows: r.returned,
      };
    }
    if (name === "aggregate") {
      const parsed = AggregateInput.safeParse(rawInput);
      if (!parsed.success) return fail(`參數不對：${parsed.error.issues.map((i) => i.message).join("；")}`);
      const r = await runAggregate(supabase, parsed.data, ctx.actor?.perms ?? NO_PERMS);
      return {
        content: JSON.stringify(r),
        isError: false,
        summary: `${TABLE_LABEL[r.table] ?? r.table}：掃 ${r.scannedRows} 筆，分 ${r.groups.length} 組`,
        rows: r.groups.length,
      };
    }
    if (name === "case_progress") {
      const parsed = CaseProgressInput.safeParse(rawInput ?? {});
      if (!parsed.success) return fail(`參數不對：${parsed.error.issues.map((i) => i.message).join("；")}`);
      if (!ctx.actor?.perms.has("mod.cases")) return fail("這個人沒有「案件」的權限，請告訴他");
      const r = await caseProgress(supabase, parsed.data);
      return {
        content: JSON.stringify(r),
        isError: false,
        summary: `案件進度：${r.cases.length} 案`,
        rows: r.cases.length,
      };
    }
    if (name === "propose_new_case") {
      if (!ctx.canCreateCase) return fail("這個人沒有開新案的權限，請告訴他");
      if (!ctx.hasAttachment) return fail("這一題沒有附標單；請使用者按輸入框旁的迴紋針上傳標單（.xlsx）再說一次");
      const parsed = CaseProposalInput.safeParse(rawInput);
      if (!parsed.success) return fail(`參數不對：${parsed.error.issues.map((i) => i.message).join("；")}`);
      if (parsed.data.started_at && parsed.data.expected_end && parsed.data.expected_end < parsed.data.started_at) {
        return fail("預計完工日早於開工日");
      }
      return {
        content: JSON.stringify({
          shown: true,
          note: "確認卡已經顯示在畫面上，案件還沒建立。請告訴使用者看一下卡片、需要的話修改，按「建立案件」才會建立；不要說已經建好。",
        }),
        isError: false,
        summary: `建案確認卡：${parsed.data.name}`,
        proposal: parsed.data,
      };
    }
    if (name in CARD_TOOL_LABEL) {
      if (!ctx.actor) return fail("沒有提問者資訊，不能準備確認卡");
      const r = await prepareCard(supabase, ctx.actor, name, rawInput);
      if (!r.ok) return fail(r.error);
      return { content: JSON.stringify(r.aiNote), isError: false, summary: r.summary, card: r.card };
    }
    return fail(`沒有這個工具：${name}`);
  } catch (err) {
    if (err instanceof AskQueryError) return fail(err.message);
    console.error(`[ask] 工具 ${name} 例外`, err);
    return fail("查詢時發生錯誤");
  }
}
