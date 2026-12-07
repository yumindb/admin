/**
 * 瀏覽器端:把「被擋住的訊息」送到 /api/monitor/blocked → blocked_messages。
 *
 * 兩個來源丟進同一個佇列(lib/monitor/blocked.ts 的 mergeBlockEvent 負責去重與合併):
 *   reportBlocked()          — components/blocked-message-reporter.tsx 看到錯誤 / 警告提示時呼叫
 *   installActionObserver()  — instrumentation-client.ts 啟動時呼叫一次,之後每個 server action 的回應
 *                              都會被看一眼:回來是 { ok: false, error } 就記一筆
 *
 * 鐵則:這裡的任何失敗都不能讓使用者察覺。所有進入點都包 try/catch,
 * 觀察 fetch 時原本的呼叫原封不動地回傳(只多讀一份回應的副本)。
 */
import {
  BLOCK_BATCH_MAX,
  BLOCK_MAX_PER_PAGE_LOAD,
  BLOCK_MERGE_MS,
  cleanBlockMessage,
  mergeBlockEvent,
  softFailureFromFlight,
  type BlockEvent,
  type BlockKind,
  type BlockLevel,
} from "./blocked";

const ENDPOINT = "/api/monitor/blocked";
/** 收到第一則之後等這麼久再送 — 讓「操作回沒成功」與「跳出提示」來得及合併 */
const FLUSH_DELAY_MS = 1500;
/** proxy 貼在回應上的 request id(lib/supabase/middleware.ts) */
const REQUEST_ID_HEADER = "x-ym-rid";

type State = {
  queue: BlockEvent[];
  recent: BlockEvent[];
  accepted: number;
  timer: ReturnType<typeof setTimeout> | null;
  listening: boolean;
};

const state: State = { queue: [], recent: [], accepted: 0, timer: null, listening: false };

export function reportBlocked(input: {
  kind: BlockKind;
  level: BlockLevel;
  message: string;
  shown: boolean;
  actionId?: string | null;
  requestId?: string | null;
  path?: string | null;
  at?: number;
}): void {
  try {
    if (typeof window === "undefined") return;
    const message = cleanBlockMessage(input.message);
    if (!message || state.accepted >= BLOCK_MAX_PER_PAGE_LOAD) return;

    const now = Date.now();
    const event: BlockEvent = {
      kind: input.kind,
      level: input.level,
      message,
      shown: input.shown,
      path: input.path ?? window.location.pathname,
      actionId: input.actionId ?? null,
      requestId: input.requestId ?? null,
      at: input.at ?? now,
    };
    state.recent = state.recent.filter((e) => now - e.at <= BLOCK_MERGE_MS * 2);
    const merged = mergeBlockEvent(state.queue, event, state.recent);
    if (!merged.accepted) return;
    if (merged.queue.length > state.queue.length) state.accepted += 1;
    state.queue = merged.queue;

    if (!state.timer) state.timer = setTimeout(flush, FLUSH_DELAY_MS);
    if (!state.listening) {
      state.listening = true;
      // 關分頁 / 切到別的 App 前把還沒送的送掉
      window.addEventListener("pagehide", flush);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flush();
      });
    }
  } catch {
    // 記不到就算了
  }
}

function flush(): void {
  try {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    if (state.queue.length === 0) return;
    const batch = state.queue.slice(0, BLOCK_BATCH_MAX);
    state.queue = state.queue.slice(BLOCK_BATCH_MAX);
    state.recent = [...state.recent, ...batch];

    const now = Date.now();
    const body = JSON.stringify({
      events: batch.map((e) => ({
        kind: e.kind,
        level: e.level,
        message: e.message,
        shown: e.shown,
        path: e.path,
        actionId: e.actionId,
        requestId: e.requestId,
        ageMs: Math.max(0, now - e.at),
      })),
    });
    if (navigator.sendBeacon) {
      navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }));
    } else {
      void fetch(ENDPOINT, {
        method: "POST",
        body,
        headers: { "content-type": "application/json" },
        keepalive: true,
      }).catch(() => {});
    }
    if (state.queue.length > 0) state.timer = setTimeout(flush, FLUSH_DELAY_MS);
  } catch {
    // 送不出去就算了
  }
}

/** fetch 的參數裡找 Next 的 server action header(next-action);不是 server action 回 null */
function actionIdOf(input: RequestInfo | URL, init?: RequestInit): string | null {
  const fromHeaders = (h: HeadersInit | undefined): string | null => {
    if (!h) return null;
    if (typeof Headers !== "undefined" && h instanceof Headers) return h.get("next-action");
    if (Array.isArray(h)) {
      const hit = h.find(([k]) => k.toLowerCase() === "next-action");
      return hit ? hit[1] : null;
    }
    for (const [k, v] of Object.entries(h as Record<string, string>)) {
      if (k.toLowerCase() === "next-action") return v;
    }
    return null;
  };
  const id =
    fromHeaders(init?.headers) ??
    (typeof Request !== "undefined" && input instanceof Request ? input.headers.get("next-action") : null);
  return id && /^[0-9a-f]{8,}$/i.test(id) ? id : null;
}

async function inspectActionResponse(response: Response, actionId: string, path: string, at: number) {
  try {
    if (!response.ok) return; // 500 = 真的錯誤,伺服器那邊(onRequestError)已經記了
    if (!(response.headers.get("content-type") ?? "").includes("text/x-component")) return;
    const requestId = response.headers.get(REQUEST_ID_HEADER);
    const text = await response.text();
    const message = softFailureFromFlight(text);
    if (!message) return;
    reportBlocked({ kind: "action", level: "error", message, shown: false, actionId, requestId, path, at });
  } catch {
    // 看不懂回應就當沒事
  }
}

/**
 * 觀察 server action 的回應。只包一層 window.fetch:
 *   - 不是 server action(沒有 next-action header)→ 完全不碰
 *   - 是 server action → 原本的 Promise 照樣回傳給 Next,另外對回應的「副本」(clone)讀文字
 * 同一頁只裝一次。
 */
export function installActionObserver(): void {
  try {
    if (typeof window === "undefined") return;
    const w = window as typeof window & { __ymActionObserver?: boolean };
    if (w.__ymActionObserver || typeof w.fetch !== "function") return;
    w.__ymActionObserver = true;

    const original = w.fetch;
    w.fetch = function patchedFetch(this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      const promise = original.call(this ?? w, input, init);
      try {
        const actionId = actionIdOf(input, init);
        if (actionId) {
          const path = w.location.pathname;
          const at = Date.now();
          promise
            .then((response) => {
              // clone 要在 Next 開始讀 body 之前做 — 這個 then 比 Next 的 await 先註冊,所以先跑
              let copy: Response;
              try {
                copy = response.clone();
              } catch {
                return;
              }
              void inspectActionResponse(copy, actionId, path, at);
            })
            .catch(() => {});
        }
      } catch {
        // 觀察失敗不影響原本的請求
      }
      return promise;
    } as typeof fetch;
  } catch {
    // 裝不上就算了
  }
}
