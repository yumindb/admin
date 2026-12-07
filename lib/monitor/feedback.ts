/**
 * 測試站的「回報問題」— 類型、狀態與開關。瀏覽器與伺服器共用,只放常數與純函式。
 * 資料表 feedback_reports(migration-2.47);送出走 app/(app)/feedback/actions.ts。
 */
import { supabaseTargetOf } from "@/lib/env-guard";

export const FEEDBACK_KINDS = ["stuck", "confused", "wrong_data", "idea"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const FEEDBACK_KIND_LABEL: Record<FeedbackKind, string> = {
  stuck: "卡住了",
  confused: "看不懂",
  wrong_data: "資料不對",
  idea: "想建議",
};

/** 選了類型之後,輸入框裡的提示(引導他寫出我們需要知道的事) */
export const FEEDBACK_KIND_PROMPT: Record<FeedbackKind, string> = {
  stuck: "想做什麼？按了什麼之後就不動了，或跳出什麼訊息？",
  confused: "哪一塊看不懂？原本以為它是做什麼的？",
  wrong_data: "哪個數字或哪筆資料不對？正確的應該是多少？",
  idea: "希望它變成怎樣？平常是怎麼做這件事的？",
};

export const FEEDBACK_STATUSES = ["new", "seen", "done"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_STATUS_LABEL: Record<FeedbackStatus, string> = {
  new: "新",
  seen: "已看",
  done: "已處理",
};

export const FEEDBACK_MESSAGE_MAX = 1000;
/** 每人每小時最多送幾則(防手滑連送;真的有這麼多話要說就直接找 Evelyn) */
export const FEEDBACK_RATE_MAX = 20;
export const FEEDBACK_RATE_WINDOW_MS = 60 * 60_000;

/**
 * 「回報問題」只在連到測試站資料庫時開(畫面按鈕與 server action 都看這個)。
 * 正式站要開的話改這裡,並先把 migration-2.47 套上去。
 */
export function feedbackEnabled(): boolean {
  return supabaseTargetOf(process.env.NEXT_PUBLIC_SUPABASE_URL) === "test";
}

/** 畫面大小字串只收「寬x高」(例 390x844),其他一律丟掉 */
export function cleanViewport(value: string | null | undefined): string | null {
  const m = /^(\d{2,5})x(\d{2,5})$/.exec((value ?? "").trim());
  return m ? `${m[1]}x${m[2]}` : null;
}
