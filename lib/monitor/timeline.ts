/**
 * 使用足跡(/system/timeline/[id])的純邏輯:把一個人的四種紀錄排成步驟、切成一次次造訪。
 * 只放純函式,頁面與測試共用。
 *
 * 四種紀錄:
 *   request   request_logs      開頁面 / 站內換頁 / 按鈕操作(含耗時、有沒有出錯)
 *   error     error_logs        程式錯誤(伺服器 / 資料庫 / 瀏覽器)
 *   block     blocked_messages  被擋住時看到的訊息(錯誤提示、操作回沒成功)
 *   feedback  feedback_reports  他自己送的問題回報
 */

/** 兩個步驟相隔這麼久以上 = 另一次造訪 */
export const VISIT_GAP_MS = 30 * 60_000;
/** 兩個步驟之間停留超過這麼久,就在足跡上標出來(看得出在哪一頁想很久) */
export const DWELL_NOTE_MS = 60_000;

export type RequestEvent = {
  type: "request";
  id: string;
  at: string;
  kind: "page" | "nav" | "action";
  route: string;
  path: string | null;
  actionName: string | null;
  durationMs: number;
  status: "ok" | "error";
  device: string | null;
  requestId: string | null;
};

export type ErrorEvent = {
  type: "error";
  id: string;
  at: string;
  source: "server" | "db" | "client";
  message: string;
  route: string | null;
  path: string | null;
  actionName: string | null;
  requestId: string | null;
};

export type BlockRow = {
  type: "block";
  id: string;
  at: string;
  kind: "toast" | "action";
  level: "error" | "warning";
  shown: boolean;
  message: string;
  route: string | null;
  path: string | null;
  actionName: string | null;
  requestId: string | null;
};

export type FeedbackEvent = {
  type: "feedback";
  id: string;
  at: string;
  kind: string;
  message: string;
  route: string | null;
  path: string | null;
  status: string;
  viewport: string | null;
  device: string | null;
};

export type TimelineEvent = RequestEvent | ErrorEvent | BlockRow | FeedbackEvent;

/** 足跡上的一步:一筆主要紀錄,加上「同一個請求」帶出來的錯誤 / 擋住訊息 */
export type Step = {
  key: string;
  at: string;
  main: TimelineEvent;
  attached: (ErrorEvent | BlockRow)[];
};

export type Visit = {
  start: string;
  end: string;
  steps: Step[];
};

const time = (iso: string) => new Date(iso).getTime();

/**
 * request_logs 的 occurred_at 是「回應送完、寫進資料庫」的時間;足跡要的是「他什麼時候按的」。
 * 往回扣掉耗時就是開始時間 — 這樣「按了送出 → 跳出訊息 → 下一頁」的先後才對
 * (否則跑了 16 秒的頁面會排在它之後才發生的事情後面)。耗時不合理(負的、超過 10 分鐘)就不扣。
 */
export function requestStartedAt(occurredAt: string, durationMs: number): string {
  const end = time(occurredAt);
  if (!Number.isFinite(end)) return occurredAt;
  const d = Number.isFinite(durationMs) && durationMs > 0 && durationMs <= 10 * 60_000 ? durationMs : 0;
  return new Date(end - d).toISOString();
}

/** 同一毫秒時的先後:請求 → 錯誤 → 擋住訊息 → 回報(先有動作才有結果) */
const TYPE_ORDER: Record<TimelineEvent["type"], number> = { request: 0, error: 1, block: 2, feedback: 3 };

/**
 * 事件 → 步驟(依時間由早到晚)。
 * 錯誤與擋住訊息如果帶著 request id、而且那個請求也在這批裡,就掛在那個請求底下
 * (「按了送出 → 沒成功:請先選案場」是一步,不是兩步);對不到的自己成一步。
 */
export function buildSteps(events: readonly TimelineEvent[]): Step[] {
  const sorted = [...events]
    .filter((e) => Number.isFinite(time(e.at)))
    .sort((a, b) => time(a.at) - time(b.at) || TYPE_ORDER[a.type] - TYPE_ORDER[b.type]);

  const byRequest = new Map<string, Step>();
  const steps: Step[] = [];
  for (const e of sorted) {
    if (e.type !== "request") continue;
    const step: Step = { key: `request-${e.id}`, at: e.at, main: e, attached: [] };
    steps.push(step);
    if (e.requestId && !byRequest.has(e.requestId)) byRequest.set(e.requestId, step);
  }
  for (const e of sorted) {
    if (e.type === "request") continue;
    if ((e.type === "error" || e.type === "block") && e.requestId) {
      const owner = byRequest.get(e.requestId);
      if (owner) {
        owner.attached.push(e);
        continue;
      }
    }
    steps.push({ key: `${e.type}-${e.id}`, at: e.at, main: e, attached: [] });
  }
  return steps.sort((a, b) => time(a.at) - time(b.at) || TYPE_ORDER[a.main.type] - TYPE_ORDER[b.main.type]);
}

/** 步驟(已由早到晚)→ 造訪。相鄰兩步相隔 gapMs 以上就切開。 */
export function groupIntoVisits(steps: readonly Step[], gapMs: number = VISIT_GAP_MS): Visit[] {
  const visits: Visit[] = [];
  let current: Visit | null = null;
  for (const step of steps) {
    if (!current || time(step.at) - time(current.end) >= gapMs) {
      current = { start: step.at, end: step.at, steps: [] };
      visits.push(current);
    }
    current.steps.push(step);
    current.end = step.at;
  }
  return visits;
}

export type VisitEnding = "blocked" | "error" | "feedback" | "normal";

export type VisitSummary = {
  views: number;
  actions: number;
  errors: number;
  blocks: number;
  feedback: number;
  durationMs: number;
  /** 最後停在哪一頁(最後一個有頁面資訊的步驟) */
  lastStop: { route: string; path: string | null; at: string } | null;
  /** 這次造訪最後一步是什麼情況 — 「被擋住之後就沒再動」是最值得看的 */
  ending: VisitEnding;
  device: string | null;
};

function stepRoute(step: Step): { route: string; path: string | null } | null {
  const m = step.main;
  if (m.route) return { route: m.route, path: m.path };
  return null;
}

function stepEnding(step: Step): VisitEnding {
  const m = step.main;
  if (m.type === "feedback") return "feedback";
  if (m.type === "block" || step.attached.some((a) => a.type === "block")) return "blocked";
  if (m.type === "error" || step.attached.some((a) => a.type === "error")) return "error";
  if (m.type === "request" && m.status === "error") return "error";
  return "normal";
}

/**
 * 一次造訪的摘要。`isBackground` 用來認「使用者沒有主動按」的背景動作(更新照片連結之類):
 * 它們不算操作次數,判斷「最後一步」時也跳過。
 */
export function summarizeVisit(visit: Visit, isBackground: (step: Step) => boolean = () => false): VisitSummary {
  let views = 0;
  let actions = 0;
  let errors = 0;
  let blocks = 0;
  let feedback = 0;
  let device: string | null = null;
  let lastStop: VisitSummary["lastStop"] = null;
  let ending: VisitEnding = "normal";

  for (const step of visit.steps) {
    const m = step.main;
    const background = isBackground(step);
    if (m.type === "request") {
      if (m.kind === "action") {
        if (!background) actions += 1;
      } else {
        views += 1;
      }
      if (m.device) device = m.device;
      // 請求失敗但沒有對到錯誤明細(極少)也算一次錯誤
      if (m.status === "error" && !step.attached.some((a) => a.type === "error")) errors += 1;
    } else if (m.type === "error") {
      errors += 1;
    } else if (m.type === "block") {
      blocks += 1;
    } else {
      feedback += 1;
      if (m.device && !device) device = m.device;
    }
    for (const a of step.attached) {
      if (a.type === "error") errors += 1;
      else blocks += 1;
    }
    const where = stepRoute(step);
    if (where) lastStop = { ...where, at: step.at };
    if (!background || stepEnding(step) !== "normal") ending = stepEnding(step);
  }

  return {
    views,
    actions,
    errors,
    blocks,
    feedback,
    durationMs: Math.max(0, time(visit.end) - time(visit.start)),
    lastStop,
    ending,
    device,
  };
}

/** 台北日期(YYYY-MM-DD)的起訖(UTC ISO)。台灣沒有日光節約,固定 +08:00。 */
export function taipeiDayRange(day: string): { from: string; to: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const start = new Date(`${day}T00:00:00+08:00`);
  if (Number.isNaN(start.getTime())) return null;
  return { from: start.toISOString(), to: new Date(start.getTime() + 24 * 60 * 60_000).toISOString() };
}

/** 時間 → 台北日期字串 */
export function taipeiDayOf(iso: string | Date): string {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
}
