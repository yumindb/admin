import { COUNTED_LOG_STATUS_LIST } from "@/lib/case-progress";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { tryGetActor } from "@/lib/auth/require-role";
import type {
  Case,
  CaseWorkItem,
  DailyLog,
  DailyLogExtraItem,
  DailyLogUnsignedItem,
} from "@/lib/types";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { taipeiDate } from "@/lib/leave-proxy";
import { loadProfileNames } from "@/lib/logs/proxy";
import { NextStepHint } from "@/components/next-step-hint";
import { UnsignedReportClient, type UnsignedRow } from "./client";

/**
 * /reports/unsigned — 合約外／未簽約清單,跨案件。
 *
 * 角色:office_staff / owner / site_supervisor(自己案件);field_assistant 擋掉。
 *
 * 資料有兩處:
 *  - case_work_items 的 item_type extra / unsigned — 2026-05(migration-2.13)之後主任在日誌裡新增的都在這裡
 *  - daily_logs 的 extra_items / unsigned_items jsonb — 更早的格式,只剩舊日誌
 *  - 篩選由 client side 做(日期 / 案件 / 類型)。資料量在 POC 階段不大。
 *  - 如果未來日誌量上萬,改用 SQL `jsonb_array_elements` 在 server 篩。
 */
type RawLog = Pick<
  DailyLog,
  "id" | "case_id" | "supervisor_id" | "log_date" | "extra_items" | "unsigned_items"
> & {
  cases: { name: string; code: string | null; company: string } | null;
  supervisor: { full_name: string | null } | null;
};

type RawItem = Pick<
  CaseWorkItem,
  | "id"
  | "case_id"
  | "item_type"
  | "name"
  | "unit"
  | "quantity"
  | "unit_price"
  | "total_price"
  | "brand_note"
  | "contract_note"
  | "created_by"
  | "created_at"
> & { cases: { name: string; code: string | null; company: string } | null };

export default async function UnsignedReportPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  if (actor.role === "field_assistant") redirect("/");

  const sp = await searchParams;
  const period = sp.period === "month" ? "month" : "all";

  const supabase = await createClient();

  // 分頁撈全部:PostgREST 單次查詢預設 1000 筆靜默截斷,這張報表是
  // 月底核對追加報價用的,漏掉舊項目 = 漏收錢,不能截
  const [{ data: rawLogs, truncated: logsTruncated }, { data: rawItems, truncated: itemsTruncated }] =
    await Promise.all([
      fetchAllRows((from, to) => {
        let query = supabase
          .from("daily_logs")
          .select(
            "id, case_id, supervisor_id, log_date, extra_items, unsigned_items, cases(name, code, company), supervisor:profiles!supervisor_id(full_name)",
          )
          .in("status", COUNTED_LOG_STATUS_LIST)
          .order("log_date", { ascending: false })
          // 同一天多份日誌很常見 — 分頁必須有唯一 tiebreaker,
          // 否則跨頁順序不穩會重複/漏列(fetch-all.ts 的契約)
          .order("id", { ascending: true })
          .range(from, to);
        if (actor.role === "site_supervisor") {
          query = query.eq("supervisor_id", actor.id);
        }
        return query;
      }),
      fetchAllRows((from, to) => {
        let query = supabase
          .from("case_work_items")
          .select(
            "id, case_id, item_type, name, unit, quantity, unit_price, total_price, brand_note, contract_note, created_by, created_at, cases(name, code, company)",
          )
          .in("item_type", ["extra", "unsigned"])
          .eq("skipped", false)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to);
        if (actor.role === "site_supervisor") {
          query = query.eq("created_by", actor.id);
        }
        return query;
      }),
    ]);
  const truncated = logsTruncated || itemsTruncated;
  const items = (rawItems ?? []) as unknown as RawItem[];
  // 主任讀不到別人的 profiles(RLS),名字一律另外查
  const names = await loadProfileNames(items.map((i) => i.created_by));
  const logs = (rawLogs ?? []) as unknown as RawLog[];

  // 額外案件清單(給 filter 用)— 從下面會列出來的項目裡 distinct
  const caseMap = new Map<string, Pick<Case, "id" | "name" | "code" | "company">>();
  const listedLogs = logs.filter((l) => (l.extra_items ?? []).length + (l.unsigned_items ?? []).length > 0);
  for (const l of [...listedLogs, ...items]) {
    if (l.cases && l.case_id && !caseMap.has(l.case_id)) {
      caseMap.set(l.case_id, {
        id: l.case_id,
        name: l.cases.name,
        code: l.cases.code,
        company: l.cases.company,
      });
    }
  }
  const cases = [...caseMap.values()].sort((a, b) =>
    a.name.localeCompare(b.name, "zh-Hant"),
  );

  // 展平
  const rows: UnsignedRow[] = items.map((i) => {
    const amount =
      i.total_price ?? (i.unit_price !== null && i.quantity !== null ? i.unit_price * i.quantity : null);
    return {
      key: i.id,
      state: i.item_type === "extra" ? "signed" : i.unit_price !== null ? "quoted" : "pending",
      logId: null,
      logDate: taipeiDate(i.created_at),
      caseId: i.case_id,
      caseName: i.cases?.name ?? "（已刪除）",
      caseCompany: i.cases?.company ?? "",
      personName: (i.created_by && names.get(i.created_by)) || "—",
      name: i.name,
      unit: i.unit,
      qty: i.quantity,
      headcount: null,
      location: null,
      requestedBy: null,
      category: null,
      quoteAmount: amount,
      reason: i.contract_note ?? i.brand_note,
    };
  });
  for (const l of logs) {
    const personName = l.supervisor?.full_name ?? "—";
    for (const [n, e] of ((l.extra_items ?? []) as DailyLogExtraItem[]).entries()) {
      rows.push({
        key: `${l.id}-extra-${n}`,
        state: "signed",
        logId: l.id,
        logDate: l.log_date,
        caseId: l.case_id,
        caseName: l.cases?.name ?? "（已刪除）",
        caseCompany: l.cases?.company ?? "",
        personName,
        name: e.name ?? "",
        unit: e.unit ?? null,
        qty: e.qty ?? null,
        headcount: e.headcount ?? null,
        location: e.location ?? null,
        requestedBy: e.requested_by ?? null,
        category: null,
        quoteAmount: null,
        reason: e.reason ?? null,
      });
    }
    for (const [n, u] of ((l.unsigned_items ?? []) as DailyLogUnsignedItem[]).entries()) {
      rows.push({
        key: `${l.id}-unsigned-${n}`,
        state: u.quote_amount ? "quoted" : "pending",
        logId: l.id,
        logDate: l.log_date,
        caseId: l.case_id,
        caseName: l.cases?.name ?? "（已刪除）",
        caseCompany: l.cases?.company ?? "",
        personName,
        name: u.name ?? "",
        unit: u.unit ?? null,
        qty: u.qty ?? null,
        headcount: u.headcount ?? null,
        location: null,
        requestedBy: null,
        category: u.category ?? null,
        quoteAmount: u.quote_amount ?? null,
        reason: u.reason ?? null,
      });
    }
  }
  rows.sort((a, b) => b.logDate.localeCompare(a.logDate));

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-5">
        <nav className="mb-2 text-sm text-muted-foreground">
          <Link href="/reports" className="hover:text-accent">
            報表
          </Link>
          <span className="mx-1.5">／</span>
          <span>合約外／未簽約</span>
        </nav>
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">
          合約外／未簽約
        </h1>
        <p className="mt-1.5 text-base text-muted-foreground">
          主任在日誌裡登記的臨時追加工作，月底核對報價用
        </p>
      </div>

      {truncated && (
        <NextStepHint tone="warning" className="mb-4">
          資料太多，清單只列出較新的部分，請聯絡系統管理者。
        </NextStepHint>
      )}

      <UnsignedReportClient
        rows={rows}
        cases={cases}
        initialPeriod={period}
      />
    </div>
  );
}
