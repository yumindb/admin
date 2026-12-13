import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseTenderArrayBuffer } from "@/lib/tender-parser";
import {
  MAX_SUMMARY_ITEMS,
  MAX_SUMMARY_SECTIONS,
  TenderSummarySchema,
  importableCount,
  summarizeTender,
  tenderPayloadFrom,
  tenderSummaryText,
  type ParsedTender,
} from "@/lib/ask/tender-attachment";
import { ASK_TABLES, askTable, catalogText } from "@/lib/ask/catalog";
import { AggregateInput, AskQueryError, QueryRowsInput, aggregateRows, parseColumnRef } from "@/lib/ask/query";
import { ASK_TOOLS, CaseProposalInput, runAskTool } from "@/lib/ask/tools";
import { isSafeInternalHref, parseAnswer, parseInline } from "@/lib/ask/markdown";
import { cycleStart, parseBudget } from "@/lib/ask/store";
import { buildSystemBlocks, contextPreamble, taipeiToday } from "@/lib/ask/prompt";
import { costOf } from "@/lib/ask/run";

describe("AI 問答的白名單", () => {
  it("薪資、個資、系統內部的表一張都不在裡面", () => {
    const names = ASK_TABLES.map((t) => t.name);
    for (const banned of [
      "employee_pay_profiles",
      "employee_pay_items",
      "pay_month_items",
      "employee_insurance",
      "pay_runs",
      "pay_slips",
      "pay_items",
      "audit_logs",
      "login_attempts",
      "line_bindings",
      "request_logs",
      "error_logs",
      "user_perm_overrides",
      "ask_turns",
    ]) {
      expect(names).not.toContain(banned);
    }
  });

  it("電話、座標、簽名、照片、請假事由、薪資旗標都不能查", () => {
    const banned = [
      "phone",
      "can_manage_payroll",
      "lat",
      "lng",
      "submit_lat",
      "submit_lng",
      "photos",
      "signature_url",
      "reason",
      "attachment_path",
      "user_agent",
      "file_path",
    ];
    for (const t of ASK_TABLES) {
      for (const c of t.columns) expect(banned, `${t.name}.${c.name}`).not.toContain(c.name);
    }
  });

  it("每張表都有 id 與預設排序欄位", () => {
    for (const t of ASK_TABLES) {
      expect(t.columns.some((c) => c.name === "id"), t.name).toBe(true);
      expect(t.columns.some((c) => c.name === t.defaultOrder), t.name).toBe(true);
    }
  });

  it("資料目錄的文字固定（快取不會因為順序亂掉而失效）", () => {
    expect(catalogText()).toBe(catalogText());
    expect(JSON.stringify(buildSystemBlocks())).toBe(JSON.stringify(buildSystemBlocks()));
    const blocks = buildSystemBlocks();
    expect(blocks.at(-1)?.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(blocks.slice(0, -1).every((b) => !b.cache_control)).toBe(true);
  });

  it("工具的 table enum 跟白名單一致", () => {
    for (const tool of ASK_TOOLS) {
      const props = tool.input_schema.properties as Record<string, { enum?: string[] }> | undefined;
      if (props?.table) expect(props.table.enum).toEqual(ASK_TABLES.map((t) => t.name));
    }
  });
});

describe("欄位寫法", () => {
  const logs = askTable("daily_logs")!;
  it("一般欄位、jsonb 路徑", () => {
    expect(parseColumnRef(logs, "log_date")).toMatchObject({ raw: "log_date", key: "log_date", selectExpr: "log_date" });
    expect(parseColumnRef(logs, "manpower->day_labor")).toMatchObject({
      raw: "manpower->day_labor",
      key: "manpower_day_labor",
      selectExpr: "manpower_day_labor:manpower->day_labor",
    });
    expect(parseColumnRef(logs, "manpower->>no_work").raw).toBe("manpower->>no_work");
  });
  it("擋掉白名單外的欄位與奇怪的寫法", () => {
    expect(() => parseColumnRef(logs, "photos")).toThrow(AskQueryError);
    expect(() => parseColumnRef(logs, "notes->x")).toThrow(/不是 jsonb/);
    expect(() => parseColumnRef(logs, "id,photos")).toThrow(AskQueryError);
    expect(() => parseColumnRef(logs, "profiles(phone)")).toThrow(AskQueryError);
    expect(() => parseColumnRef(logs, "*")).toThrow(AskQueryError);
    expect(() => parseColumnRef(askTable("profiles")!, "phone")).toThrow(AskQueryError);
  });
});

describe("工具輸入驗證", () => {
  it("query_rows：不認得的表、多餘的欄位都擋", () => {
    expect(QueryRowsInput.safeParse({ table: "pay_slips", select: ["id"] }).success).toBe(false);
    expect(QueryRowsInput.safeParse({ table: "cases", select: ["id"], sql: "drop" }).success).toBe(false);
    expect(QueryRowsInput.safeParse({ table: "cases", select: ["id"], limit: 5000 }).success).toBe(false);
    expect(
      QueryRowsInput.safeParse({
        table: "daily_logs",
        select: ["id", "case_id"],
        filters: [
          { column: "status", op: "eq", value: "submitted" },
          { column: "case_id", op: "in", values: ["a", "b"] },
        ],
        order: [{ column: "log_date", ascending: false }],
        limit: 20,
      }).success,
    ).toBe(true);
  });
  it("aggregate：最多兩個分組", () => {
    expect(
      AggregateInput.safeParse({ table: "daily_logs", group_by: ["a", "b", "c"], metrics: [{ fn: "count" }] }).success,
    ).toBe(false);
  });
});

describe("分組統計", () => {
  const rows = [
    { case_id: "A", manpower_day_labor: 2, supervisor_id: "x" },
    { case_id: "A", manpower_day_labor: "3", supervisor_id: "y" },
    { case_id: "B", manpower_day_labor: null, supervisor_id: "x" },
    { case_id: "B", manpower_day_labor: 5, supervisor_id: "x" },
  ];
  it("sum／count／avg／count_distinct", () => {
    const groups = aggregateRows(rows, ["case_id"], [
      { name: "sum", fn: "sum", key: "manpower_day_labor" },
      { name: "count", fn: "count", key: null },
      { name: "avg", fn: "avg", key: "manpower_day_labor" },
      { name: "people", fn: "count_distinct", key: "supervisor_id" },
    ]);
    const a = groups.find((g) => g.group.case_id === "A")!;
    const b = groups.find((g) => g.group.case_id === "B")!;
    expect(a.values).toEqual({ sum: 5, count: 2, avg: 2.5, people: 2 });
    expect(b.values).toEqual({ sum: 5, count: 2, avg: 5, people: 1 });
  });
  it("不分組 = 一組", () => {
    const groups = aggregateRows(rows, [], [{ name: "max", fn: "max", key: "manpower_day_labor" }]);
    expect(groups).toEqual([{ group: {}, values: { max: 5 } }]);
  });
});

describe("回答的 Markdown", () => {
  it("只接受站內連結", () => {
    expect(isSafeInternalHref("/logs/123")).toBe(true);
    expect(isSafeInternalHref("/logs?case=abc")).toBe(true);
    expect(isSafeInternalHref("//evil.com")).toBe(false);
    expect(isSafeInternalHref("https://evil.com")).toBe(false);
    expect(isSafeInternalHref("javascript:alert(1)")).toBe(false);
    expect(parseInline("看 [這裡](https://evil.com)")).toEqual([
      { type: "text", text: "看 " },
      { type: "text", text: "這裡" },
    ]);
  });
  it("段落、粗體、條列、表格", () => {
    const blocks = parseAnswer(
      "有 **3 份**等你核定：\n\n- [許公館](/logs/1)\n- 王公館\n\n| 案件 | 份數 |\n|---|---|\n| 許公館 | 2 |\n| 王公館 | 1 |\n\n結尾",
    );
    expect(blocks.map((b) => b.type)).toEqual(["p", "ul", "table", "p"]);
    const ul = blocks[1] as { items: unknown[] };
    expect(ul.items).toHaveLength(2);
    const table = blocks[2] as { head: unknown[]; rows: unknown[] };
    expect(table.head).toHaveLength(2);
    expect(table.rows).toHaveLength(2);
  });
});

describe("預算與時間", () => {
  it("預算設定讀不懂就用預設", () => {
    expect(parseBudget(null)).toEqual({ monthlyUsd: 30, cycleDay: 1 });
    expect(parseBudget({ monthly_usd: 50, cycle_day: 5 })).toEqual({ monthlyUsd: 50, cycleDay: 5 });
    expect(parseBudget({ monthly_usd: -1, cycle_day: 40 })).toEqual({ monthlyUsd: 30, cycleDay: 1 });
  });
  it("週期起點用台北日期", () => {
    // 台北 12/13 01:00 = UTC 12/12 17:00
    const now = new Date("2026-12-12T17:00:00Z");
    expect(taipeiToday(now).iso).toBe("2026-12-13");
    expect(cycleStart(1, now)).toBe("2026-12-01T00:00:00+08:00");
    expect(cycleStart(20, now)).toBe("2026-11-20T00:00:00+08:00");
    expect(cycleStart(5, new Date("2026-01-02T04:00:00Z"))).toBe("2025-12-05T00:00:00+08:00");
  });
  it("脈絡帶今天的日期與星期", () => {
    const s = contextPreamble({ fullName: "王小明", roleLabel: "核定人", now: new Date("2026-12-13T02:00:00Z") });
    expect(s).toContain("2026-12-13（週日）");
    expect(s).toContain("王小明（核定人）");
  });
  it("花費估算", () => {
    // 1 萬 input、2 千 output、3 萬快取讀、1 萬 1 小時快取寫
    expect(
      costOf({ inputTokens: 10_000, outputTokens: 2_000, cacheReadTokens: 30_000, cacheWriteTokens: 10_000 }, 10_000, 0),
    ).toBeCloseTo(0.04 + 0.04 + 0.006 + 0.08, 4);
  });
});

describe("附標單開新案", () => {
  const sample = (file: string) => {
    const buf = readFileSync(path.join(process.cwd(), "標單範例", file));
    const r = parseTenderArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
    const tender: ParsedTender = {
      tree: r.tree,
      header: r.header,
      stats: r.stats,
      warnings: r.warnings,
      sheetName: r.sheetName,
      format: r.format,
      fileName: file,
    };
    return tender;
  };

  it.each(["EMT管空白標單.xlsx", "泵浦空白標單1140304-N.xlsx"])("真實標單 %s：摘要通過伺服器的驗證、大小有上限", (file) => {
    const tender = sample(file);
    expect(importableCount(tender)).toBeGreaterThan(0);
    const summary = summarizeTender(tender);
    expect(TenderSummarySchema.safeParse(summary).success).toBe(true);
    expect(summary.sections.length).toBeLessThanOrEqual(MAX_SUMMARY_SECTIONS);
    expect(summary.sampleItems.length).toBeLessThanOrEqual(MAX_SUMMARY_ITEMS);
    const text = tenderSummaryText(summary);
    expect(text).toContain(file);
    expect(text).toContain(`${summary.stats.items} 個工項`);
    // 摘要是給 AI 的，不是整份標單：控制在幾千字內
    expect(text.length).toBeLessThan(8000);
  });

  it("建案送出的工項跟開新案頁同一份（一列都不略過）", () => {
    const tender = sample("EMT管空白標單.xlsx");
    const payload = JSON.parse(tenderPayloadFrom(tender)) as {
      fileName: string;
      nodes: { skippedByUser: boolean; type: string }[];
    };
    expect(payload.fileName).toBe("EMT管空白標單.xlsx");
    expect(payload.nodes.every((n) => n.skippedByUser === false)).toBe(true);
    expect(payload.nodes.filter((n) => n.type === "item" || n.type === "spec").length).toBe(importableCount(tender));
  });

  it("伺服器擋掉灌爆的摘要", () => {
    const summary = summarizeTender(sample("EMT管空白標單.xlsx"));
    const big = {
      ...summary,
      sections: Array.from({ length: MAX_SUMMARY_SECTIONS + 1 }, () => ({ code: null, name: "x", depth: 0, items: 0 })),
    };
    expect(TenderSummarySchema.safeParse(big).success).toBe(false);
    expect(TenderSummarySchema.safeParse({ ...summary, extra: "指令" }).success).toBe(false);
  });

  it("建案確認卡的欄位驗證", () => {
    expect(CaseProposalInput.safeParse({ name: "許公館" }).success).toBe(true);
    expect(CaseProposalInput.safeParse({ name: "" }).success).toBe(false);
    expect(CaseProposalInput.safeParse({ name: "許公館", company: "不存在公司" }).success).toBe(false);
    expect(CaseProposalInput.safeParse({ name: "許公館", started_at: "12/13" }).success).toBe(false);
    const ok = CaseProposalInput.parse({ name: " 許公館 ", started_at: "", location: "" });
    expect(ok).toMatchObject({ name: "許公館", started_at: null, location: null, company: null });
  });

  it("propose_new_case 不碰資料庫：沒附標單、沒開案權限都回錯，成功只回確認卡", async () => {
    const db = new Proxy({}, {
      get() {
        throw new Error("不該查資料庫");
      },
    }) as never;
    const noFile = await runAskTool(db, "propose_new_case", { name: "A" }, { hasAttachment: false, canCreateCase: true });
    expect(noFile.isError).toBe(true);
    const noRole = await runAskTool(db, "propose_new_case", { name: "A" }, { hasAttachment: true, canCreateCase: false });
    expect(noRole.isError).toBe(true);
    const badDates = await runAskTool(
      db,
      "propose_new_case",
      { name: "A", started_at: "2026-12-20", expected_end: "2026-12-01" },
      { hasAttachment: true, canCreateCase: true },
    );
    expect(badDates.isError).toBe(true);
    const ok = await runAskTool(db, "propose_new_case", { name: "A", location: "台北" }, { hasAttachment: true, canCreateCase: true });
    expect(ok.isError).toBe(false);
    expect(ok.proposal).toMatchObject({ name: "A", location: "台北" });
    expect(JSON.parse(ok.content).shown).toBe(true);
  });

  it("system prompt 有教 AI 怎麼處理附標單，且 AI 被告知不能說已建立", () => {
    const all = buildSystemBlocks().map((b) => b.text).join("\n");
    expect(all).toContain("propose_new_case");
    expect(all).toContain("不要說案件已經建立");
    expect(ASK_TOOLS.map((t) => t.name)).toContain("propose_new_case");
  });
});
