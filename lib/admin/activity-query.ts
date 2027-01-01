import { formatDateTW } from "@/lib/datetime";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { emailToUsername } from "@/lib/auth/username";
import { loadEmployeeNames } from "@/lib/employees";
import { LEAVE_TYPE_LABEL } from "@/lib/leave";
import type { LeaveType } from "@/lib/types";
import { loadPeople, sinceIso, type Person } from "@/lib/monitor/queries";
import { createServiceClient } from "@/lib/supabase/server";
import {
  buildEvents,
  filterEvents,
  parseTarget,
  type ActivityEvent,
  type ActivityFilter,
  type AuditRow,
  type BlockedRow,
  type LoginRow,
  type RequestRow,
} from "./activity";
import { MONEY_SETTINGS, MONEY_TABLES } from "./audit-labels";

/**
 * 「網站動態」的讀取(頁面與下載 Excel 共用)。呼叫前要先驗過管理員後台的權限 — 這裡用 service role。
 *
 * 每種紀錄最多讀 MAX_ROWS 筆(新的優先);超過時 truncated = true,畫面要講出來,不能默默少列。
 */
const PAGE = 1000;
const MAX_ROWS = 5000;

type Admin = ReturnType<typeof createServiceClient>;
type QueryError = { code?: string; message: string } | null;

async function newest<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: QueryError }>,
): Promise<{ rows: T[]; error: QueryError; truncated: boolean }> {
  const rows: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) return { rows, error, truncated: false };
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return { rows, error: null, truncated: false };
  }
  return { rows, error: null, truncated: true };
}

const isMissing = (e: QueryError) =>
  !!e && (e.code === "42703" || e.code === "42P01" || e.code === "PGRST205" || e.code === "PGRST204");

const REQUEST_COLS = "id, occurred_at, request_id, user_id, kind, route, path, action_name, status";
const AUDIT_COLS =
  "id, table_name, action, changed_at, changed_by, changed_fields, before_values, after_values";

async function loadRequests(db: Admin, since: string, userId: string, withViews: boolean) {
  const run = (cols: string) =>
    newest<RequestRow>((from, to) => {
      let q = db.from("request_logs").select(cols).gte("occurred_at", since);
      if (userId) q = q.eq("user_id", userId);
      if (!withViews) q = q.eq("kind", "action");
      return q
        .order("occurred_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to) as unknown as PromiseLike<{ data: RequestRow[] | null; error: QueryError }>;
    });
  const full = await run(`${REQUEST_COLS}, target, detail`);
  // migration-2.53 還沒跑:少兩欄,其餘照常
  return isMissing(full.error) ? run(REQUEST_COLS) : full;
}

async function loadAudits(db: Admin, since: string, seesMoney: boolean) {
  const run = (cols: string) =>
    newest<AuditRow>((from, to) => {
      let q = db.from("audit_logs").select(cols).gte("changed_at", since);
      // 薪資內容:跟 audit_logs 的 RLS 同一條規則(這裡用 service role,要自己擋)
      if (!seesMoney) {
        q = q
          .not("table_name", "in", `(${MONEY_TABLES.join(",")})`)
          .or(`table_name.neq.app_settings,before_values->>key.not.in.(${MONEY_SETTINGS.map((k) => `"${k}"`).join(",")})`);
      }
      return q
        .order("changed_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to) as unknown as PromiseLike<{ data: AuditRow[] | null; error: QueryError }>;
    });
  const full = await run(`${AUDIT_COLS}, request_id`);
  return isMissing(full.error) ? run(AUDIT_COLS) : full;
}

/** 分批 .in(),網址才不會太長 */
async function byIds<T>(
  ids: readonly string[],
  run: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: QueryError }>,
): Promise<T[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  const results = await Promise.all(chunks.map(run));
  return results.flatMap((r) => r.data ?? []);
}

/** 站內路徑 → 名稱(案名、「案名 日期」、「誰的假」)。已經刪掉的查不到,就不在這張表裡 */
async function loadTargetNames(
  db: Admin,
  events: readonly ActivityEvent[],
  people: Map<string, Person>,
): Promise<Map<string, string>> {
  const ids = { case: new Set<string>(), log: new Set<string>(), leave: new Set<string>(), report: new Set<string>() };
  const refs = new Map<string, NonNullable<ReturnType<typeof parseTarget>>>();
  for (const e of events) {
    const ref = parseTarget(e.target);
    if (!ref || !e.target) continue;
    refs.set(e.target, ref);
    if (ref.kind !== "person") ids[ref.kind].add(ref.id);
  }
  type Log = { id: string; case_id: string | null; log_date: string };
  type Leave = { id: string; applicant_id: string; leave_type: LeaveType };
  type Report = { id: string; case_id: string | null; created_at: string };
  const [logs, leaves, reports] = await Promise.all([
    byIds<Log>([...ids.log], (c) => db.from("daily_logs").select("id, case_id, log_date").in("id", c)),
    byIds<Leave>([...ids.leave], (c) => db.from("leave_requests").select("id, applicant_id, leave_type").in("id", c)),
    byIds<Report>([...ids.report], (c) => db.from("field_reports").select("id, case_id, created_at").in("id", c)),
  ]);
  for (const r of [...logs, ...reports]) if (r.case_id) ids.case.add(r.case_id);
  const cases = await byIds<{ id: string; name: string }>([...ids.case], (c) =>
    db.from("cases").select("id, name").in("id", c),
  );
  const caseName = new Map(cases.map((c) => [c.id, c.name]));
  const day = (d: string) => formatDateTW(d.length === 10 ? `${d}T00:00:00+08:00` : d, { month: "numeric", day: "numeric" });
  const text = {
    case: caseName,
    log: new Map(logs.map((l) => [l.id, `${caseName.get(l.case_id ?? "") ?? "（沒有案件）"} ${day(l.log_date)} 的日誌`])),
    leave: new Map(
      leaves.map((l) => [l.id, `${people.get(l.applicant_id)?.name ?? "（已刪除的帳號）"}的${LEAVE_TYPE_LABEL[l.leave_type] ?? "假單"}`]),
    ),
    report: new Map(reports.map((r) => [r.id, `${caseName.get(r.case_id ?? "") ?? "（沒有案件）"} ${day(r.created_at)} 的回報`])),
  };
  const out = new Map<string, string>();
  for (const [path, ref] of refs) {
    const name = ref.kind === "person" ? people.get(ref.id)?.name : text[ref.kind].get(ref.id);
    if (name) out.set(path, name);
  }
  return out;
}

export type ActivityData = {
  /** 符合篩選的,新的在前 */
  events: ActivityEvent[];
  /** 有一種紀錄超過上限,只讀到最近的那些 */
  truncated: boolean;
  people: Map<string, Person>;
  nameOf: (e: ActivityEvent) => string;
  whoOf: (e: ActivityEvent) => string;
  hasTarget: (path: string | null) => boolean;
};

export async function loadActivity(
  input: ActivityFilter & { days: number; seesMoney: boolean },
): Promise<ActivityData> {
  const db = createServiceClient();
  const since = sinceIso(input.days);
  const [people, employees, requests, audits, blocked, logins] = await Promise.all([
    loadPeople(),
    // 出勤、排班、薪資的對象是員工,不一定有帳號
    loadEmployeeNames(),
    loadRequests(db, since, input.user, input.show === "all"),
    loadAudits(db, since, input.seesMoney),
    fetchAllRows<BlockedRow>((from, to) =>
      db
        .from("blocked_messages")
        .select("request_id, message")
        .gte("occurred_at", since)
        .not("request_id", "is", null)
        .order("occurred_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to),
    ),
    newest<{ id: string; email: string; attempted_at: string; success: boolean }>((from, to) =>
      db
        .from("login_attempts")
        .select("id, email, attempted_at, success")
        .gte("attempted_at", since)
        .order("attempted_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to),
    ),
  ]);
  for (const r of [requests, audits, logins]) {
    if (r.error && !isMissing(r.error)) throw new Error(`讀取網站動態失敗：${r.error.message}`);
  }

  const idByUsername = new Map<string, string>();
  for (const [id, p] of people) if (p.username) idByUsername.set(p.username.toLowerCase(), id);
  const loginRows: LoginRow[] = logins.rows.map((l) => {
    const username = emailToUsername(l.email) ?? l.email;
    return { id: l.id, attempted_at: l.attempted_at, success: l.success, username, userId: idByUsername.get(username.toLowerCase()) ?? null };
  });

  const all = buildEvents({
    requests: requests.rows,
    audits: audits.rows,
    blocked: blocked.data,
    logins: loginRows,
    personName: (id) => people.get(id)?.name ?? employees.get(id) ?? null,
  });
  const names = await loadTargetNames(db, all, people);
  const nameOf = (e: ActivityEvent) => (e.target && names.get(e.target)) || e.targetText || "";
  const whoOf = (e: ActivityEvent) =>
    e.userId ? people.get(e.userId)?.name ?? "（已刪除的帳號）" : e.whoText ?? "沒記到是誰";

  return {
    events: filterEvents(all, input, nameOf, whoOf),
    truncated: requests.truncated || audits.truncated || logins.truncated,
    people,
    nameOf,
    whoOf,
    hasTarget: (path) => !!path && names.has(path),
  };
}
