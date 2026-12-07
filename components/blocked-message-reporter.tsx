"use client";

import { useEffect, useRef } from "react";
import { useSonner } from "sonner";
import { toastMessage } from "@/lib/monitor/blocked";
import { reportBlocked } from "@/lib/monitor/blocked-client";

/**
 * 畫面上每跳出一則錯誤 / 警告提示(toast.error / toast.warning),就記一筆「被擋住的訊息」。
 *
 * 掛在登入後的版面(app/(app)/layout.tsx)一次,訂閱 sonner 的全域狀態 —
 * 全站 100 多個 toast.error 呼叫點都不用改,以後新增的也自動涵蓋。
 * 成功、一般提示(success / info)不記。
 *
 * 只記提示上的文字(系統顯示給使用者的),不記表單內容。
 * 這個元件不畫任何東西;記錄失敗也不會有任何畫面反應。
 */
export function BlockedMessageReporter() {
  const { toasts } = useSonner();
  const seen = useRef<Set<string>>(new Set());

  useEffect(() => {
    try {
      for (const t of toasts) {
        if (t.type !== "error" && t.type !== "warning") continue;
        // 同一則提示可能先是「處理中」再變成錯誤(toast.promise)— 用 id + 類型認
        const key = `${t.id}:${t.type}`;
        if (seen.current.has(key)) continue;
        seen.current.add(key);
        if (seen.current.size > 500) seen.current.clear();
        reportBlocked({
          kind: "toast",
          level: t.type === "warning" ? "warning" : "error",
          message: toastMessage(t.title, t.description),
          shown: true,
        });
      }
    } catch {
      // 記不到就算了
    }
  }, [toasts]);

  return null;
}
