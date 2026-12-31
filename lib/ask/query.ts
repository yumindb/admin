import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { ASK_TABLE_NAMES, askTable, type CatalogTable } from "./catalog";

/**
 * AI 問答的兩個通用查詢工具：query_rows（撈列）與 aggregate（分組加總）。
 *
 * - 只接受 catalog.ts 白名單裡的表與欄位；欄位寫法只有 `欄位` 或 jsonb 的 `欄位->鍵` / `欄位->>鍵`。
 *   AI 給的東西一律先過 zod 再組查詢，不拼字串、不給 SQL。
 * - 一律用呼叫端傳進來的 Supabase client 跑 — 也就是**提問者本人的登入身分**，RLS 照常生效。
 *   這裡絕對不能拿到 service role client。
 * - 純讀取：只用 select。
 */

const COLUMN_REF = /^([a-z_]+)(?:(->>?)([a-z0-9_]+))?$/;

const Scalar = z.union([z.string().max(200), z.number(), z.boolean()]);

const FilterSchema = z
  .object({
    column: z.string().max(80),
    op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "ilike", "in", "is_null", "not_null"]),
    value: Scalar.nullish(),
    values: z.array(Scalar).max(100).nullish(),
  })
  .strict();

export const QueryRowsInput = z
  .object({
    table: z.enum(ASK_TABLE_NAMES),
    select: z.array(z.string().max(80)).min(1).max(25),
    filters: z.array(FilterSchema).max(12).nullish(),
    order: z
      .array(z.object({ column: z.string().max(80), ascending: z.boolean() }).strict())
      .max(3)
      .nullish(),
    limit: z.number().int().min(1).max(200).nullish(),
  })
  .strict();
export type QueryRowsInput = z.infer<typeof QueryRowsInput>;

const METRIC_FNS = ["count", "count_distinct", "sum", "avg", "min", "max"] as const;

export const AggregateInput = z
  .object({
    table: z.enum(ASK_TABLE_NAMES),
    filters: z.array(FilterSchema).max(12).nullish(),
    group_by: z.array(z.string().max(80)).max(2).nullish(),
    metrics: z
      .array(
        z
          .object({ fn: z.enum(METRIC_FNS), column: z.string().max(80).nullish() })
          .strict(),
      )
      .min(1)
      .max(6),
  })
  .strict();
export type AggregateInput = z.infer<typeof AggregateInput>;

/** 送回給 AI 的結果最多多大（字元）— 超過就少給幾列並標 truncated */
export const MAX_RESULT_CHARS = 60_000;
/** aggregate 最多掃幾列 */
export const AGGREGATE_MAX_ROWS = 20_000;

export class AskQueryError extends Error {}

type ColumnRef = {
  /** 原樣（PostgREST 認得的寫法） */
  raw: string;
  base: string;
  /** 結果裡的鍵名：一般欄位 = 欄位名；json 路徑 = 欄位_鍵 */
  key: string;
  /** select 裡的寫法（json 路徑加別名） */
  selectExpr: string;
};

export function parseColumnRef(table: CatalogTable, raw: string): ColumnRef {
  const m = COLUMN_REF.exec(raw.trim());
  if (!m) throw new AskQueryError(`欄位寫法不對：${raw}（只能是「欄位」或「jsonb欄位->鍵」）`);
  const [, base, arrow, jsonKey] = m;
  const col = table.columns.find((c) => c.name === base);
  if (!col) {
    throw new AskQueryError(
      `${table.name} 沒有可查的欄位 ${base}。可查的欄位：${table.columns.map((c) => c.name).join(", ")}`,
    );
  }
  if (arrow && !col.json) throw new AskQueryError(`${base} 不是 jsonb 欄位，不能用 ${arrow}`);
  const key = arrow ? `${base}_${jsonKey}` : base;
  const pathExpr = arrow ? `${base}${arrow}${jsonKey}` : base;
  return {
    raw: pathExpr,
    base,
    key,
    selectExpr: arrow ? `${key}:${pathExpr}` : base,
  };
}

function tableOrThrow(name: string, perms: ReadonlySet<string>): CatalogTable {
  const t = askTable(name);
  if (!t) throw new AskQueryError(`不能查 ${name}`);
  if (t.perms && !t.perms.some((p) => perms.has(p))) {
    throw new AskQueryError(`提問的人沒有看${t.name}的權限，請直接告訴他這部分沒有開給他的帳號`);
  }
  return t;
}

/** supabase-js 的 filter builder（不同查詢型別共用的那幾個方法） */
type Filterable = {
  eq(c: string, v: unknown): Filterable;
  neq(c: string, v: unknown): Filterable;
  gt(c: string, v: unknown): Filterable;
  gte(c: string, v: unknown): Filterable;
  lt(c: string, v: unknown): Filterable;
  lte(c: string, v: unknown): Filterable;
  ilike(c: string, v: string): Filterable;
  in(c: string, v: unknown[]): Filterable;
  is(c: string, v: null): Filterable;
  not(c: string, op: string, v: unknown): Filterable;
};

function applyFilters<Q>(
  table: CatalogTable,
  query: Q,
  filters: z.infer<typeof FilterSchema>[] | null | undefined,
): Q {
  let q = query as unknown as Filterable;
  for (const f of filters ?? []) {
    const col = parseColumnRef(table, f.column).raw;
    const needsValue = !["in", "is_null", "not_null"].includes(f.op);
    if (needsValue && (f.value === undefined || f.value === null)) {
      throw new AskQueryError(`條件 ${f.column} ${f.op} 少了 value`);
    }
    switch (f.op) {
      case "eq":
        q = q.eq(col, f.value);
        break;
      case "neq":
        q = q.neq(col, f.value);
        break;
      case "gt":
        q = q.gt(col, f.value);
        break;
      case "gte":
        q = q.gte(col, f.value);
        break;
      case "lt":
        q = q.lt(col, f.value);
        break;
      case "lte":
        q = q.lte(col, f.value);
        break;
      case "ilike":
        q = q.ilike(col, String(f.value));
        break;
      case "in":
        if (!f.values || f.values.length === 0) throw new AskQueryError(`條件 ${f.column} in 少了 values`);
        q = q.in(col, f.values);
        break;
      case "is_null":
        q = q.is(col, null);
        break;
      case "not_null":
        q = q.not(col, "is", null);
        break;
    }
  }
  return q as unknown as Q;
}

function capRows(rows: unknown[]): { rows: unknown[]; cut: boolean } {
  let out = rows;
  let cut = false;
  while (out.length > 1 && JSON.stringify(out).length > MAX_RESULT_CHARS) {
    out = out.slice(0, Math.max(1, Math.floor(out.length * 0.7)));
    cut = true;
  }
  return { rows: out, cut };
}

export type QueryRowsResult = {
  table: string;
  /** 符合條件的總列數（不受 limit 影響） */
  total: number | null;
  returned: number;
  /** true = 還有更多列沒給（被 limit 或大小上限截掉） */
  truncated: boolean;
  rows: unknown[];
};

export async function runQueryRows(
  supabase: SupabaseClient,
  input: QueryRowsInput,
  perms: ReadonlySet<string>,
): Promise<QueryRowsResult> {
  const table = tableOrThrow(input.table, perms);
  const select = [...new Set(input.select.map((s) => parseColumnRef(table, s).selectExpr))].join(",");
  const limit = input.limit ?? 50;

  let q = supabase.from(table.name).select(select, { count: "exact" });
  q = applyFilters(table, q, input.filters);
  const orders = input.order?.length ? input.order : [{ column: table.defaultOrder, ascending: false }];
  for (const o of orders) q = q.order(parseColumnRef(table, o.column).raw, { ascending: o.ascending });
  const { data, error, count } = await q.limit(limit);
  if (error) throw new AskQueryError(`查詢失敗：${error.message}`);

  const all = (data ?? []) as unknown[];
  const { rows, cut } = capRows(all);
  return {
    table: table.name,
    total: count ?? null,
    returned: rows.length,
    truncated: cut || (count ?? 0) > rows.length,
    rows,
  };
}

export type AggregateGroup = { group: Record<string, unknown>; values: Record<string, number | null> };
export type AggregateResult = {
  table: string;
  scannedRows: number;
  /** true = 資料太多，只掃了前 AGGREGATE_MAX_ROWS 列 */
  truncated: boolean;
  groups: AggregateGroup[];
  /** 分組超過 200 組時只給前 200 組 */
  groupsTruncated: boolean;
};

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 分組＋算 count／sum／avg／min／max（純函式，有測試） */
export function aggregateRows(
  rows: Record<string, unknown>[],
  groupKeys: string[],
  metrics: { name: string; fn: (typeof METRIC_FNS)[number]; key: string | null }[],
): AggregateGroup[] {
  type Acc = { group: Record<string, unknown>; nums: number[][]; seen: Set<string>[]; count: number };
  const accs = new Map<string, Acc>();
  for (const row of rows) {
    const group: Record<string, unknown> = {};
    for (const k of groupKeys) group[k] = row[k] ?? null;
    const id = JSON.stringify(groupKeys.map((k) => group[k]));
    let acc = accs.get(id);
    if (!acc) {
      acc = { group, nums: metrics.map(() => []), seen: metrics.map(() => new Set()), count: 0 };
      accs.set(id, acc);
    }
    acc.count += 1;
    metrics.forEach((m, i) => {
      if (!m.key) return;
      const raw = row[m.key];
      if (m.fn === "count_distinct") {
        if (raw !== null && raw !== undefined) acc!.seen[i].add(JSON.stringify(raw));
        return;
      }
      const n = toNumber(raw);
      if (n !== null) acc!.nums[i].push(n);
    });
  }
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return [...accs.values()].map((acc) => {
    const values: Record<string, number | null> = {};
    metrics.forEach((m, i) => {
      const nums = acc.nums[i];
      switch (m.fn) {
        case "count":
          values[m.name] = m.key ? nums.length : acc.count;
          break;
        case "count_distinct":
          values[m.name] = acc.seen[i].size;
          break;
        case "sum":
          values[m.name] = round(nums.reduce((a, b) => a + b, 0));
          break;
        case "avg":
          values[m.name] = nums.length ? round(nums.reduce((a, b) => a + b, 0) / nums.length) : null;
          break;
        case "min":
          values[m.name] = nums.length ? Math.min(...nums) : null;
          break;
        case "max":
          values[m.name] = nums.length ? Math.max(...nums) : null;
          break;
      }
    });
    return { group: acc.group, values };
  });
}

export async function runAggregate(
  supabase: SupabaseClient,
  input: AggregateInput,
  perms: ReadonlySet<string>,
): Promise<AggregateResult> {
  const table = tableOrThrow(input.table, perms);
  const groupRefs = (input.group_by ?? []).map((g) => parseColumnRef(table, g));
  const metrics = input.metrics.map((m) => {
    if (m.fn !== "count" && !m.column) throw new AskQueryError(`${m.fn} 要指定 column`);
    const ref = m.column ? parseColumnRef(table, m.column) : null;
    return { name: ref ? `${m.fn}_${ref.key}` : m.fn, fn: m.fn, key: ref?.key ?? null, ref };
  });

  const selectSet = new Set<string>(["id"]);
  for (const g of groupRefs) selectSet.add(g.selectExpr);
  for (const m of metrics) if (m.ref) selectSet.add(m.ref.selectExpr);
  const select = [...selectSet].join(",");

  let scanned = 0;
  const pageSize = 1000;
  const { data, error, truncated } = await fetchAllRows<Record<string, unknown>>((from, to) => {
    if (from >= AGGREGATE_MAX_ROWS) {
      return Promise.resolve({ data: [], error: null });
    }
    let q = supabase.from(table.name).select(select);
    q = applyFilters(table, q, input.filters);
    return q
      .order(table.defaultOrder, { ascending: true })
      .order("id", { ascending: true })
      .range(from, to) as unknown as PromiseLike<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>;
  });
  if (error) throw new AskQueryError(`查詢失敗：${error.message}`);
  scanned = data.length;

  const groups = aggregateRows(
    data,
    groupRefs.map((g) => g.key),
    metrics.map(({ name, fn, key }) => ({ name, fn, key })),
  );
  const firstMetric = metrics[0].name;
  groups.sort((a, b) => (b.values[firstMetric] ?? -Infinity) - (a.values[firstMetric] ?? -Infinity));
  return {
    table: table.name,
    scannedRows: scanned,
    truncated: truncated || scanned >= AGGREGATE_MAX_ROWS - (AGGREGATE_MAX_ROWS % pageSize),
    groups: groups.slice(0, 200),
    groupsTruncated: groups.length > 200,
  };
}
