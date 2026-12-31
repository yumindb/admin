import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { tryGetActor } from "@/lib/auth/require-role";
import { AUDIT_TABLES, auditLines, auditSubject } from "@/lib/admin/audit-labels";
import { formatTW } from "@/lib/datetime";
import { loadProfileNames } from "@/lib/logs/proxy";

export const dynamic = "force-dynamic";

/**
 * /reports/audit — 操作紀錄(僅 office_staff / owner)。
 *
 * 資料是 migration-2.19 / 2.24 的 audit_logs:trigger 自動記錄
 * 人員資料、工項財務欄位、追加合約的修改/刪除,以及施工日誌的刪除。
 * 這頁只是唯讀檢視 — 在此之前只能下 SQL 查。
 * SELECT RLS 已限 office_staff / owner,直接用一般 client。
 */

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const DAY_OPTIONS = [7, 30, 90] as const;

/** 篩選鈕只放常看的幾類;其他類別在「全部」裡 */
const TABLE_FILTERS = ["profiles", "case_work_items", "extra_contracts", "daily_logs"] as const;

const tableLabel = (table: string) => AUDIT_TABLES[table]?.label ?? "其他資料";

type AuditRow = {
  id: string;
  table_name: string;
  record_id: string;
  action: "update" | "delete";
  changed_at: string;
  changed_fields: string[] | null;
  before_values: Record<string, unknown> | null;
  after_values: Record<string, unknown> | null;
  profiles: { full_name: string | null } | null;
};

export default async function AuditPage({ searchParams }: { searchParams: SearchParams }) {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  if (actor.role !== "office_staff" && actor.role !== "owner") redirect("/");

  const sp = await searchParams;
  const days = DAY_OPTIONS.includes(Number(sp.days) as (typeof DAY_OPTIONS)[number])
    ? Number(sp.days)
    : 30;
  const table = typeof sp.table === "string" && (TABLE_FILTERS as readonly string[]).includes(sp.table) ? sp.table : "";

  const supabase = await createClient();
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  let query = supabase
    .from("audit_logs")
    .select(
      "id, table_name, record_id, action, changed_at, changed_fields, before_values, after_values, profiles(full_name)",
    )
    .gte("changed_at", since)
    .order("changed_at", { ascending: false })
    .limit(200);
  if (table) query = query.eq("table_name", table);
  const { data, error } = await query;
  const rows = (data ?? []) as unknown as AuditRow[];
  // 班表、出勤這類紀錄只有人員 id,另外查名字
  const names = await loadProfileNames(
    rows.map((r) => (r.after_values ?? r.before_values)?.user_id as string | null | undefined),
  );

  const pillHref = (nextDays: number, nextTable: string) => {
    const params = new URLSearchParams();
    if (nextDays !== 30) params.set("days", String(nextDays));
    if (nextTable) params.set("table", nextTable);
    const s = params.toString();
    return s ? `/reports/audit?${s}` : "/reports/audit";
  };

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">操作紀錄</h1>
        <p className="mt-1.5 text-base text-muted-foreground">
          人員資料、工項單價、追加合約的每一次修改與刪除都自動留底，保留一年、無法竄改
        </p>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {DAY_OPTIONS.map((d) => (
          <Link
            key={d}
            href={pillHref(d, table)}
            className={`rounded-full border px-3 py-1.5 text-sm ${
              days === d
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-muted-foreground hover:border-accent"
            }`}
          >
            近 {d} 天
          </Link>
        ))}
        <span className="mx-1 h-5 w-px bg-border" />
        <Link
          href={pillHref(days, "")}
          className={`rounded-full border px-3 py-1.5 text-sm ${
            !table
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-card text-muted-foreground hover:border-accent"
          }`}
        >
          全部
        </Link>
        {TABLE_FILTERS.map((key) => (
          <Link
            key={key}
            href={pillHref(days, key)}
            className={`rounded-full border px-3 py-1.5 text-sm ${
              table === key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-muted-foreground hover:border-accent"
            }`}
          >
            {tableLabel(key)}
          </Link>
        ))}
      </div>

      {error ? (
        <p className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
          讀取操作紀錄失敗：{error.message}
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
          這段期間沒有操作紀錄 — 表示沒有人動過人員、單價或合約資料。
        </p>
      ) : (
        <div className="space-y-2.5">
          {rows.map((r) => {
            const name = auditSubject(r, (id) => names.get(id) ?? null);
            const lines = auditLines(r);
            return (
              <div key={r.id} className="rounded-lg border border-border bg-card p-4">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="whitespace-nowrap tabular-nums text-muted-foreground">
                    {formatTW(r.changed_at, {
                      month: "2-digit",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  <span className="font-medium text-primary">
                    {r.profiles?.full_name ?? "（系統）"}
                  </span>
                  {r.action === "delete" ? (
                    <span className="rounded-full bg-danger-soft px-2 py-0.5 text-xs text-destructive">
                      刪除
                    </span>
                  ) : (
                    <span className="rounded-full bg-background px-2 py-0.5 text-xs text-accent">
                      修改
                    </span>
                  )}
                  <span className="text-muted-foreground">
                    {tableLabel(r.table_name)}
                    {name && <span className="ml-1 text-foreground">「{name}」</span>}
                  </span>
                </div>
                {lines.length > 0 && (
                  <ul className="mt-2 space-y-0.5 text-sm text-muted-foreground">
                    {lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
          {rows.length >= 200 && (
            <p className="px-1 py-1 text-xs text-muted-foreground">
              僅顯示最近 200 筆，縮短天數或按類別篩選可看得更精準。
            </p>
          )}
        </div>
      )}
    </div>
  );
}
