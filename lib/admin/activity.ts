import { ACTION_LABELS, BACKGROUND_ACTIONS, routeLabel } from "@/lib/monitor/labels";
import { links } from "@/lib/links";
import { moduleByKey, pageByPath } from "@/lib/modules";
import { AUDIT_TABLES, auditLines, auditSubject, type AuditInput } from "./audit-labels";

/**
 * 「網站動態」(管理員後台)的純邏輯:把幾種紀錄合成一條時間軸,再把連續的同一件事併成一列。
 *
 * 來源(都是本來就有的紀錄,這裡不另外存一份):
 *   request_logs     誰、什麼時候、按了什麼(操作)/ 看了哪一頁
 *   audit_logs       改了哪些欄位、舊值 → 新值
 *   blocked_messages 那次操作回了「沒成功」的訊息
 *   login_attempts   登入成功 / 失敗
 *
 * 同一次操作在前三張表的紀錄用 request_id 對起來(migration-2.53 起),**對不到就分開列,不用時間去猜**。
 */

export type ActivityKind = "action" | "view" | "login" | "change";

export type ActivityEvent = {
  id: string;
  at: string;
  /** 做這件事的帳號;null = 紀錄裡沒有(2.53 以前由伺服器代寫的資料) */
  userId: string | null;
  /** userId 沒有時顯示的字(登入失敗的帳號) */
  whoText?: string;
  kind: ActivityKind;
  /** 功能清單的 key;不屬於任何功能(登入)= null */
  module: string | null;
  action: string;
  /** 動到哪一筆(站內路徑;顯示時換成名稱) */
  target: string | null;
  /** target 換不出名稱時的字、或留底裡的名稱 */
  targetText: string | null;
  lines: string[];
  /** 沒成功的原因 */
  problem: string | null;
};

export type RequestRow = {
  id: number | string;
  occurred_at: string;
  request_id: string | null;
  user_id: string | null;
  kind: string;
  route: string | null;
  path: string | null;
  action_name: string | null;
  status: string | null;
  target?: string | null;
  detail?: string | null;
};

export type AuditRow = AuditInput & {
  id: string;
  changed_at: string;
  changed_by: string | null;
  request_id?: string | null;
};

export type BlockedRow = { request_id: string | null; message: string };

export type LoginRow = { id: number | string; attempted_at: string; success: boolean; userId: string | null; username: string };

/** 按了但不算「做了一件事」:背景動作、看版次紀錄;登入另外由 login_attempts 提供 */
const SKIP_ACTIONS = new Set<string>([...BACKGROUND_ACTIONS, "loadChangelogAction", "loginAction"]);

/** detail 已經把事情講完的操作:底下的欄位變化不用再列一次 */
const SELF_DESCRIBED = new Set(["setPersonPermAction", "setPunchEnabledAction", "linkEmployeeAction", "toggleActiveAction"]);

/** 一次操作最多列幾行內容(整批匯入會一次改上千筆) */
export const MAX_LINES = 40;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const TARGET_RE = new RegExp(`^/(cases|logs|approvals|leaves|field-reports|accounts|admin/people|system/timeline)/(${UUID})`, "i");

/** 畫面上點下去要到哪:人一律到他的權限頁(使用足跡只有系統管理者打得開) */
function linkOf(target: string | null): string | null {
  const ref = parseTarget(target);
  return ref?.kind === "person" ? links.adminPerson(ref.id) : target;
}

export type TargetRef = { kind: "case" | "log" | "leave" | "report" | "person"; id: string };

/** 站內路徑 → 是哪一種東西、哪一筆;看不出來回 null */
export function parseTarget(path: string | null | undefined): TargetRef | null {
  const m = path?.match(TARGET_RE);
  if (!m) return null;
  const id = m[2].toLowerCase();
  switch (m[1].toLowerCase()) {
    case "cases":
      return { kind: "case", id };
    case "logs":
    case "approvals":
      return { kind: "log", id };
    case "leaves":
      return { kind: "leave", id };
    case "field-reports":
      return { kind: "report", id };
    default:
      return { kind: "person", id };
  }
}

/** 頁面 → 屬於哪個功能 */
export function moduleOfRoute(route: string | null | undefined): string | null {
  return (route && pageByPath(route)?.module.key) || null;
}

export function moduleTitle(key: string | null): string {
  return (key && moduleByKey(key)?.title) || "—";
}

function actionText(name: string | null): string {
  if (!name) return "其他操作";
  return ACTION_LABELS[name] ?? "其他操作";
}

/** 幾張表的列 → 一條時間軸(新的在前) */
export function buildEvents(input: {
  requests: readonly RequestRow[];
  audits: readonly AuditRow[];
  blocked: readonly BlockedRow[];
  logins: readonly LoginRow[];
  personName: (id: string) => string | null;
}): ActivityEvent[] {
  const blockedBy = new Map<string, string>();
  for (const b of input.blocked) {
    if (b.request_id && !blockedBy.has(b.request_id)) blockedBy.set(b.request_id, b.message);
  }
  const auditsBy = new Map<string, AuditRow[]>();
  for (const a of input.audits) {
    if (!a.request_id) continue;
    const list = auditsBy.get(a.request_id);
    if (list) list.push(a);
    else auditsBy.set(a.request_id, [a]);
  }
  const used = new Set<string>();
  const out: ActivityEvent[] = [];

  for (const r of input.requests) {
    if (r.kind !== "action") {
      out.push({
        id: `r${r.id}`,
        at: r.occurred_at,
        userId: r.user_id,
        kind: "view",
        module: moduleOfRoute(r.route),
        action: `看「${r.route ? routeLabel(r.route) : "未知頁面"}」`,
        target: parseTarget(r.path) ? r.path : null,
        targetText: null,
        lines: [],
        problem: null,
      });
      continue;
    }
    if (r.action_name && SKIP_ACTIONS.has(r.action_name)) continue;
    const mine = (r.request_id ? auditsBy.get(r.request_id) ?? [] : []).filter(
      // 留底寫著是別人改的就不是這次操作的(不該發生,對不上就分開列)
      (a) => a.changed_by === null || a.changed_by === r.user_id,
    );
    for (const a of mine) used.add(a.id);
    const target = r.target ?? r.path;
    out.push({
      id: `r${r.id}`,
      at: r.occurred_at,
      userId: r.user_id,
      kind: "action",
      module: moduleOfRoute(r.route),
      action: actionText(r.action_name),
      target: parseTarget(target) ? target : null,
      targetText: null,
      lines: [
        ...(r.detail ? [r.detail] : []),
        ...(r.detail && SELF_DESCRIBED.has(r.action_name ?? "") ? [] : changeLines(mine, input.personName)),
      ],
      problem:
        (r.request_id && blockedBy.get(r.request_id)) || (r.status === "error" ? "系統發生錯誤" : null),
    });
  }

  for (const a of input.audits) {
    if (used.has(a.id)) continue;
    const table = AUDIT_TABLES[a.table_name];
    const updatedBy = a.after_values?.updated_by;
    out.push({
      id: `a${a.id}`,
      at: a.changed_at,
      // updated_by 是同一次寫入一起填的,可以算是誰改的;兩個都沒有就是沒記到
      userId: a.changed_by ?? (typeof updatedBy === "string" ? updatedBy : null),
      kind: "change",
      module: table?.module ?? null,
      action: `${a.action === "delete" ? "刪除" : "修改"}${table?.label ?? "資料"}`,
      target: null,
      targetText: auditSubject(a, input.personName),
      lines: auditLines(a).slice(0, MAX_LINES),
      problem: null,
    });
  }

  for (const l of input.logins) {
    out.push({
      id: `l${l.id}`,
      at: l.attempted_at,
      userId: l.userId,
      whoText: l.userId ? undefined : `帳號「${l.username}」`,
      kind: "login",
      module: null,
      action: l.success ? "登入" : "登入失敗",
      target: null,
      targetText: null,
      lines: [],
      problem: l.success ? null : l.userId ? "密碼不對" : "沒有這個帳號",
    });
  }

  return out.sort((x, y) => Date.parse(y.at) - Date.parse(x.at) || y.id.localeCompare(x.id));
}

/** 一次操作改到的幾筆資料 → 內容。改到不只一筆時,每行前面寫是哪一筆 */
function changeLines(audits: readonly AuditRow[], personName: (id: string) => string | null): string[] {
  const out: string[] = [];
  let total = 0;
  for (const a of audits) {
    const subject = auditSubject(a, personName);
    const label = AUDIT_TABLES[a.table_name]?.label ?? "資料";
    const lines =
      a.action === "delete"
        ? [`刪除${label}${subject ? `：${subject}` : ""}`]
        : auditLines(a).map((l) => (audits.length > 1 && subject ? `${subject}　${l}` : l));
    total += lines.length;
    for (const l of lines) if (out.length < MAX_LINES) out.push(l);
  }
  if (total > out.length) out.push(`…還有 ${total - out.length} 行`);
  return out;
}

export type ActivityFilter = {
  /** 動作 = 按出來的事＋資料異動＋登入;all = 再加上看過的頁面 */
  show: "actions" | "all";
  module: string;
  user: string;
  q: string;
};

/** nameOf / whoOf:顯示用的名稱(對象、人),搜尋也找得到 */
export function filterEvents(
  events: readonly ActivityEvent[],
  f: ActivityFilter,
  nameOf: (e: ActivityEvent) => string,
  whoOf: (e: ActivityEvent) => string,
): ActivityEvent[] {
  // 空白隔開 = 每個字都要符合
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  return events.filter((e) => {
    if (f.show === "actions" && e.kind === "view") return false;
    if (f.module && e.module !== f.module) return false;
    if (f.user && e.userId !== f.user) return false;
    if (words.length === 0) return true;
    const hay = [whoOf(e), moduleTitle(e.module), e.action, nameOf(e), e.problem ?? "", ...e.lines]
      .join("\n")
      .toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export type ActivityGroup = {
  /** 最新的那一筆(顯示時間、連結都用它) */
  head: ActivityEvent;
  /** 新 → 舊 */
  events: ActivityEvent[];
};

/** 相隔多久以內算同一段 */
export const GROUP_GAP_MS = 10 * 60_000;

/**
 * 連續的同一件事併成一列(原始紀錄不動):同一個人、同一個功能、同一種結果,
 * 跟前一筆相隔 10 分鐘內,而且是同一個對象或同一個動作。
 * 沒記到是誰的不併 — 不能把不同人做的算在一起。
 */
export function groupEvents(events: readonly ActivityEvent[]): ActivityGroup[] {
  type Open = { group: ActivityGroup; last: number; targets: Set<string>; actions: Set<string> };
  const open = new Map<string, Open>();
  const out: ActivityGroup[] = [];
  for (const e of events) {
    const at = Date.parse(e.at);
    const target = e.target ?? e.targetText ?? "";
    const key = [e.userId, e.module ?? "", e.kind === "view" ? "v" : "a", e.problem ? "x" : ""].join("|");
    const o = e.userId ? open.get(key) : undefined;
    if (o && o.last - at <= GROUP_GAP_MS && ((target && o.targets.has(target)) || o.actions.has(e.action))) {
      o.group.events.push(e);
      o.last = at;
      if (target) o.targets.add(target);
      o.actions.add(e.action);
      continue;
    }
    const group: ActivityGroup = { head: e, events: [e] };
    out.push(group);
    if (e.userId) open.set(key, { group, last: at, targets: new Set(target ? [target] : []), actions: new Set([e.action]) });
  }
  return out;
}

export type GroupSummary = {
  /** 照發生順序,最多三種;每種做了幾次 */
  actions: { text: string; n: number }[];
  moreActions: number;
  /** 不重複的對象(新 → 舊) */
  targets: { path: string | null; text: string }[];
  lines: string[];
  problems: string[];
};

export function summarizeGroup(g: ActivityGroup, nameOf: (e: ActivityEvent) => string): GroupSummary {
  const oldestFirst = [...g.events].reverse();
  const actions = new Map<string, number>();
  const lines = new Set<string>();
  const problems = new Set<string>();
  for (const e of oldestFirst) {
    actions.set(e.action, (actions.get(e.action) ?? 0) + 1);
    for (const l of e.lines) lines.add(l);
    if (e.problem) problems.add(e.problem);
  }
  const targets = new Map<string, { path: string | null; text: string }>();
  for (const e of g.events) {
    const text = nameOf(e);
    if (text && !targets.has(text)) targets.set(text, { path: linkOf(e.target), text });
  }
  const all = [...actions].map(([text, n]) => ({ text, n }));
  return {
    actions: all.slice(0, 3),
    moreActions: Math.max(0, all.length - 3),
    targets: [...targets.values()],
    lines: [...lines],
    problems: [...problems],
  };
}
