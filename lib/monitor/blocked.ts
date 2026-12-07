/**
 * 「被擋住的訊息」— 使用者看到的錯誤 / 警告提示,以及操作送出後回來是「沒成功」。
 * 這裡只放純函式與常數(瀏覽器、伺服器、測試共用),不能碰 next/headers 或 DOM。
 *
 * 資料流(細節見 docs/PROJECT.md「系統監控」節):
 *   畫面跳出提示   → components/blocked-message-reporter.tsx(訂閱 sonner,不用改 100 多個 toast.error)
 *   操作回沒成功   → lib/monitor/blocked-client.ts 的 installActionObserver(看 server action 的回應)
 *   兩邊都丟進同一個佇列,同一則訊息合併成一筆 → sendBeacon → /api/monitor/blocked → blocked_messages
 *
 * 只記「系統顯示給使用者的文字」,不記使用者在表單裡輸入的內容。
 */

export type BlockKind = "toast" | "action";
export type BlockLevel = "error" | "warning";

export type BlockEvent = {
  kind: BlockKind;
  level: BlockLevel;
  message: string;
  /** 畫面上有沒有跳出這則訊息 */
  shown: boolean;
  /** 發生時的頁面路徑(不含 query) */
  path: string | null;
  /** server action 的 id(kind = action) */
  actionId: string | null;
  /** 對應 request_logs.request_id(kind = action,proxy 貼在回應 header) */
  requestId: string | null;
  /** 發生時間(epoch ms,瀏覽器時鐘 — 送出時換算成「幾毫秒前」,不直接信任) */
  at: number;
};

export const BLOCK_MESSAGE_MAX = 500;
/** 同一種(kind + 訊息)在這段時間內重複 = 同一次,不重複記(連點、同一個提示被更新) */
export const BLOCK_DEDUPE_MS = 2000;
/** 「操作回沒成功」與「畫面跳出同一句話」在這段時間內 = 同一件事,合併成一筆 */
export const BLOCK_MERGE_MS = 5000;
/** 每次載入頁面最多回報幾則(防迴圈洗版;伺服器另有每人每 10 分鐘的上限) */
export const BLOCK_MAX_PER_PAGE_LOAD = 40;
/** 一次送出最多幾則 */
export const BLOCK_BATCH_MAX = 10;
/** 伺服器端:每人每 10 分鐘最多收幾則 */
export const BLOCK_RATE_WINDOW_MS = 10 * 60_000;
export const BLOCK_RATE_MAX = 60;

export function cleanBlockMessage(message: string | null | undefined): string {
  const text = (message ?? "").replace(/\s+/g, " ").trim();
  return text.length > BLOCK_MESSAGE_MAX ? text.slice(0, BLOCK_MESSAGE_MAX) : text;
}

/**
 * 同一種訊息的分組鍵:把會變的部分(id、日期、數字)換掉。
 * 「案件 A 在 2026-12-07 已經有日誌」與「案件 B 在 2026-12-08 已經有日誌」算同一種。
 * (比錯誤紀錄的 normalizeErrorMessage 收得更寬 — 使用者訊息裡的日期、小數字也是變數)
 */
export function blockGroupKey(message: string | null | undefined): string {
  return (message ?? "")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    .replace(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/g, "<date>")
    .replace(/\d{1,2}:\d{2}(:\d{2})?/g, "<time>")
    .replace(/\d+(\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

type NodeLike = unknown;

/**
 * 把 toast 的 title / description(React node)轉成純文字。
 * 字串、數字直接用;陣列與元素往 children 走;函式(sonner 允許)呼叫一次;其他一律略過。
 */
export function textOfNode(node: NodeLike, depth = 0): string {
  if (node == null || typeof node === "boolean" || depth > 6) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (typeof node === "function") {
    try {
      return textOfNode((node as () => unknown)(), depth + 1);
    } catch {
      return "";
    }
  }
  if (Array.isArray(node)) return node.map((n) => textOfNode(n, depth + 1)).join("");
  if (typeof node === "object") {
    const props = (node as { props?: { children?: unknown } }).props;
    if (props && "children" in props) return textOfNode(props.children, depth + 1);
  }
  return "";
}

/** toast 的標題 + 說明 → 一行文字 */
export function toastMessage(title: NodeLike, description?: NodeLike): string {
  const t = cleanBlockMessage(textOfNode(title));
  const d = cleanBlockMessage(textOfNode(description));
  if (t && d) return cleanBlockMessage(`${t} — ${d}`);
  return t || d;
}

/**
 * 從 server action 的回應(React Flight 文字)找出「沒成功」的訊息。
 *
 * 本系統的 server action 一律回 `{ ok: true, … }` 或 `{ ok: false, error: "中文訊息" }`
 * (370 個回傳點,沒有共用的 helper),所以在傳輸層看一次比逐支改實際。
 *
 * Flight 的格式是一列一筆 `<id>:<JSON>`:第 0 列是 `{"a":"$@1", …}`(a = action 的回傳值,
 * `$@1` 表示「在第 1 列」),第 1 列就是回傳值本身。實際長相(2026-12-07,Next 16.2.4 開發模式):
 *   0:{"a":"$@1","f":"","q":"","i":true,"b":"development"}
 *   1:D"$2"
 *   1:{"ok":false,"error":"目前密碼不正確"}
 * 回 null = 成功、不是這種格式、或看不懂 — 看不懂一律當沒事,不猜。
 */
export function softFailureFromFlight(text: string): string | null {
  if (!text || text.length > 2_000_000 || !text.includes('"ok":false')) return null;

  const rows = new Map<string, string>();
  for (const line of text.split("\n")) {
    const m = /^([0-9a-f]+):(.*)$/.exec(line);
    // 同一個 id 可能出現不只一列:開發模式會先送一列除錯資訊(`1:D"$2"`),再送真正的值。
    // 除錯 / 提示類的列在冒號後面是一個大寫字母(D、W、I、H、T…),JSON 值不會以大寫字母開頭 — 跳過。
    if (!m || /^[A-Z]/.test(m[2])) continue;
    if (!rows.has(m[1])) rows.set(m[1], m[2]);
  }
  const parse = (raw: string | undefined): unknown => {
    if (!raw) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  };
  /** `$@1` / `$1` 這種參照 → 那一列的值(只追幾層,避免循環) */
  const resolve = (value: unknown, depth = 0): unknown => {
    if (typeof value !== "string" || depth > 3) return value;
    const ref = /^\$@?([0-9a-f]+)$/.exec(value);
    if (!ref) return value;
    return resolve(parse(rows.get(ref[1])), depth + 1);
  };

  const root = parse(rows.get("0"));
  if (!root || typeof root !== "object" || !("a" in root)) return null;
  const result = resolve((root as { a: unknown }).a);
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  const r = result as { ok?: unknown; error?: unknown; fieldErrors?: unknown };
  if (r.ok !== false) return null;

  const text0 = flightString(resolve(r.error));
  if (text0) return cleanBlockMessage(text0);

  // 沒有 error、只有欄位錯誤({ ok: false, fieldErrors: { username: ["…"] } })→ 取第一則
  const fields = resolve(r.fieldErrors);
  if (fields && typeof fields === "object") {
    for (const v of Object.values(fields as Record<string, unknown>)) {
      const first = flightString(Array.isArray(v) ? resolve(v[0]) : resolve(v));
      if (first) return cleanBlockMessage(first);
    }
  }
  return "（操作沒成功，但沒有附訊息）";
}

/** Flight 裡的字串:開頭的 `$$` 是跳脫過的 `$`;其他 `$` 開頭的是特殊值(日期、參照…)不當文字 */
function flightString(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  if (value.startsWith("$$")) return value.slice(1);
  if (value.startsWith("$")) return null;
  return value;
}

/**
 * 把新事件併進待送佇列(純函式,回傳新的佇列)。
 *   - 同一種(kind + 訊息)在 BLOCK_DEDUPE_MS 內重複 → 丟掉
 *   - 「操作回沒成功」與「跳出同一句提示」在 BLOCK_MERGE_MS 內 → 合成一筆 kind = action、shown = true
 *     (保留 action 那邊的 actionId / requestId,時間取較早的)
 * `recent` = 剛送出去的那批(已經送了不能再改,只用來擋重複)。
 */
export function mergeBlockEvent(
  queue: readonly BlockEvent[],
  incoming: BlockEvent,
  recent: readonly BlockEvent[] = [],
): { queue: BlockEvent[]; accepted: boolean } {
  const same = (a: BlockEvent) => a.message === incoming.message;

  for (const sent of recent) {
    if (!same(sent)) continue;
    const gap = Math.abs(incoming.at - sent.at);
    if (sent.kind === incoming.kind && gap <= BLOCK_DEDUPE_MS) return { queue: [...queue], accepted: false };
    // 另一半已經送出去了:同一件事,不再多記一筆
    if (sent.kind !== incoming.kind && gap <= BLOCK_MERGE_MS) return { queue: [...queue], accepted: false };
  }

  const next = [...queue];
  for (let i = next.length - 1; i >= 0; i--) {
    const pending = next[i];
    if (!same(pending)) continue;
    const gap = Math.abs(incoming.at - pending.at);
    if (pending.kind === incoming.kind) {
      if (gap <= BLOCK_DEDUPE_MS) return { queue: next, accepted: false };
      continue;
    }
    if (gap <= BLOCK_MERGE_MS) {
      const action = pending.kind === "action" ? pending : incoming;
      const toast = pending.kind === "action" ? incoming : pending;
      next[i] = {
        ...action,
        level: toast.level,
        shown: true,
        path: action.path ?? toast.path,
        at: Math.min(action.at, toast.at),
      };
      return { queue: next, accepted: true };
    }
  }
  next.push(incoming);
  return { queue: next, accepted: true };
}

/**
 * 速率上限:這個時間窗內已經有 `already` 則,這次送來 `incoming` 則,上限 `max` → 還能收幾則。
 */
export function remainingQuota(already: number, incoming: number, max: number): number {
  if (!Number.isFinite(already) || !Number.isFinite(incoming) || incoming <= 0) return 0;
  return Math.max(0, Math.min(Math.floor(incoming), max - Math.max(0, Math.floor(already))));
}
