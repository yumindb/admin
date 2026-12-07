/**
 * 瀏覽器端,在 React hydrate 之前執行 — 保持輕量:
 *   1. 沒被 error boundary 接住的錯誤(事件處理、setTimeout、Promise)回報到錯誤紀錄
 *   2. 觀察 server action 的回應:回來是「沒成功」({ ok: false, error })就記一筆被擋住的訊息
 *      (lib/monitor/blocked-client.ts;畫面跳出的提示由 components/blocked-message-reporter.tsx 記)
 */
import { reportClientError } from "@/lib/monitor/client";
import { installActionObserver } from "@/lib/monitor/blocked-client";

try {
  window.addEventListener("error", (event) => {
    const err = event.error as Error | undefined;
    reportClientError({
      kind: "window",
      message: err?.message || event.message || "",
      stack: err?.stack ?? (event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : null),
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason as { message?: string; stack?: string } | string | undefined;
    reportClientError({
      kind: "promise",
      message: typeof reason === "string" ? reason : reason?.message || String(reason ?? ""),
      stack: typeof reason === "object" ? reason?.stack ?? null : null,
    });
  });
} catch {
  // 監控掛不上不影響使用
}

installActionObserver();
