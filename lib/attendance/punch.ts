/**
 * 打卡的規則(純函式,沒有 I/O)— 打卡頁、首頁的打卡圖示、我的資料、伺服器端共用。
 *
 * 打卡紀錄(attendance_events)只增不改,一筆只有「上班」或「下班」。
 * 一天跑好幾個工地:到第二個地方直接打一張新的上班卡,不用先打下班 —
 * 前一段就算到那個時間為止(isSiteChange;工時配對 lib/payroll/work-hours.ts 用同一條規則)。
 *
 * 時間:`created_at` = 按下去的時間(所有報表與計算都看它),`received_at` = 伺服器收到的時間。
 * 兩個差超過 LATE_SYNC_MS 就是「補送」(isLateSync)。
 */

export type PunchType = "clock_in" | "clock_out";

/** 打在哪裡:案件、固定地點(辦公室、倉庫),或都沒有(只有備註) */
export type PunchSite = { case_id: string | null; place_id: string | null };

export type PunchEvent = PunchSite & {
  /** 畫面用的 key:伺服器的 id,或還沒送出的本機 id */
  id: string;
  /** 手機產生的編號 — 同一次打卡重送也只會有一筆 */
  client_id: string | null;
  event_type: PunchType;
  /** 按下去的時間(ISO) */
  at: string;
  /** 地點的名字;沒選地點的用備註 */
  label: string;
  /** 還在手機裡,沒送到伺服器 */
  pending?: boolean;
  note?: string | null;
  distance_m?: number | null;
  within_geofence?: boolean | null;
  /** 有沒有定位 */
  located?: boolean;
  source?: string | null;
  received_at?: string | null;
};

const TZ = "Asia/Taipei";
const HOUR = 3_600_000;

/** 昨天的上班卡,幾小時內還算「上班中」(夜班跨過午夜);超過就當作忘了打下班 */
export const OVERNIGHT_HOURS = 12;

export function taipeiDay(at: string | number | Date): string {
  return new Date(at).toLocaleDateString("en-CA", { timeZone: TZ });
}

/** 08:02 */
export function taipeiClock(at: string | number | Date): string {
  return new Date(at).toLocaleTimeString("en-GB", {
    timeZone: TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function sameSite(a: PunchSite, b: PunchSite): boolean {
  return a.case_id === b.case_id && a.place_id === b.place_id;
}

/** 上班中又打一張上班卡:同一天、換了地方 = 轉到下一個工地,不是忘了打下班 */
export function isSiteChange(prev: PunchSite & { at: string }, next: PunchSite & { at: string }): boolean {
  return !sameSite(prev, next) && taipeiDay(prev.at) === taipeiDay(next.at);
}

export type PunchState = {
  /** on = 上班中 */
  status: "off" | "on";
  /** 上班中的那一張上班卡 */
  current: PunchEvent | null;
  /** 上班卡是昨天打的(夜班,或忘了打下班) */
  overnight: boolean;
  /** 今天的打卡,早的在前 */
  today: PunchEvent[];
  /** 今天以前最後一張是上班卡、而且已經不算上班中 = 那天忘了打下班 */
  forgotten: PunchEvent | null;
  /**
   * 今天已經收工的那一張下班卡。下班卡一天只能打一次(2026-12-27 Phil),有這張今天就不能再打;
   * 真的又回來上班,本人申請補打卡。早上下班的夜班不算,當天還可以再上班
   */
  done: PunchEvent | null;
};

/** 現在的狀態。events 給最近幾天的就好(含還沒送出的),順序不拘 */
export function punchState(events: readonly PunchEvent[], now: number): PunchState {
  const sorted = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const todayKey = taipeiDay(now);
  const today = sorted.filter((e) => taipeiDay(e.at) === todayKey);
  const last = sorted[sorted.length - 1] ?? null;
  const lastBefore = sorted.filter((e) => taipeiDay(e.at) < todayKey).pop() ?? null;

  const on =
    last?.event_type === "clock_in" &&
    (taipeiDay(last.at) === todayKey || now - Date.parse(last.at) <= OVERNIGHT_HOURS * HOUR);
  const overnight = on && taipeiDay(last.at) !== todayKey;

  // 夜班:今天的第一張是下班卡,而且離昨天那張上班卡不久 → 那是正常下班,不是忘了打
  const closedOvernight =
    lastBefore !== null &&
    today[0]?.event_type === "clock_out" &&
    Date.parse(today[0].at) - Date.parse(lastBefore.at) <= 18 * HOUR;

  return {
    status: on ? "on" : "off",
    current: on ? last : null,
    overnight,
    today,
    forgotten:
      lastBefore?.event_type === "clock_in" && !overnight && !closedOvernight ? lastBefore : null,
    done:
      last?.event_type === "clock_out" &&
      taipeiDay(last.at) === todayKey &&
      !(closedOvernight && today.length === 1)
        ? last
        : null,
  };
}

/** 按鈕要打的卡 */
export type PunchAction = {
  type: PunchType;
  label: string;
  /** 打在哪:選到的地點、上班中的那個地點,或先選地點(pick:按了打開清單) */
  site: "selected" | "current" | "pick";
};

/** 主按鈕(一顆,依狀態變)與下面的次要按鈕。selected = 畫面上選到的地點;今天收工了就沒有按鈕 */
export function punchActions(
  state: PunchState,
  selected: PunchSite | null,
): { main: PunchAction; others: PunchAction[] } | null {
  if (state.done) return null;
  if (state.status === "on" && state.current) {
    const out: PunchAction = { type: "clock_out", label: "下班打卡", site: "current" };
    if (state.overnight) {
      return {
        main: out,
        others: [{ type: "clock_in", label: "昨天忘了打下班，今天重新上班", site: "selected" }],
      };
    }
    if (selected && !sameSite(selected, state.current)) {
      return { main: { type: "clock_in", label: "到下一個工地", site: "selected" }, others: [out] };
    }
    return { main: out, others: [{ type: "clock_in", label: "到下一個工地", site: "pick" }] };
  }
  return {
    main: { type: "clock_in", label: "上班打卡", site: "selected" },
    others: [{ type: "clock_out", label: "忘了打上班卡，只打下班", site: "selected" }],
  };
}

export const DONE_MESSAGE = "今天已經打過下班卡，不能再打卡。真的又回來上班，請申請補打卡";

/** 上班不到這麼久就按下班 → 再問一次(下班卡打了,今天就不能再打) */
const EARLY_OUT_HOURS = 7;

export function isEarlyOut(state: PunchState, now: number): boolean {
  const first = state.today.find((e) => e.event_type === "clock_in");
  return !state.overnight && first !== undefined && now - Date.parse(first.at) < EARLY_OUT_HOURS * HOUR;
}

/* ------------------------------------------------------------------ */
/* 時間                                                                 */
/* ------------------------------------------------------------------ */

/** 收到的時間比按下去晚超過這麼久 = 補送 */
export const LATE_SYNC_MS = 5 * 60_000;
/** 離線的打卡最多補送幾天內的;更早的請辦公室補登 */
export const MAX_PUNCH_AGE_DAYS = 7;
/** 手機時間小誤差 */
const CLOCK_SKEW_MS = 60_000;

export function isLateSync(e: {
  created_at: string;
  received_at?: string | null;
  source?: string | null;
}): boolean {
  if (!e.received_at || e.source === "manual") return false;
  return Date.parse(e.received_at) - Date.parse(e.created_at) > LATE_SYNC_MS;
}

/**
 * 按下去的時間換成伺服器的時間。
 *
 * 不直接相信手機的時鐘(可能快或慢):手機帶「按下去」與「送出」兩個時間,
 * 相減是隔了多久,再從伺服器現在往回推。兩個都沒帶(舊頁面)= 現在。
 */
export function resolvePressedAt(
  pressedAt: string | null | undefined,
  sentAt: string | null | undefined,
  now: number,
): { ok: true; at: Date } | { ok: false; error: string } {
  if (!pressedAt && !sentAt) return { ok: true, at: new Date(now) };
  const age = Date.parse(sentAt ?? "") - Date.parse(pressedAt ?? "");
  if (Number.isNaN(age)) return { ok: false, error: "打卡時間讀不出來，請辦公室補登" };
  if (age < -CLOCK_SKEW_MS) {
    return { ok: false, error: "這筆的時間比現在還晚，手機時間可能改過，請辦公室補登" };
  }
  if (age > MAX_PUNCH_AGE_DAYS * 24 * HOUR) {
    return { ok: false, error: `已經超過 ${MAX_PUNCH_AGE_DAYS} 天，不能補送，請辦公室補登` };
  }
  return { ok: true, at: new Date(now - Math.max(0, age)) };
}

/* ------------------------------------------------------------------ */
/* 伺服器的紀錄 + 手機裡還沒送出的                                         */
/* ------------------------------------------------------------------ */

/** 同一張卡(client_id 一樣)只留先出現的那一個來源;回傳早的在前 */
export function mergePunches(...sources: readonly (readonly PunchEvent[])[]): PunchEvent[] {
  const seen = new Set<string>();
  const out: PunchEvent[] = [];
  for (const e of sources.flat()) {
    const key = e.client_id ?? e.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** 首頁打卡圖示、打卡頁最上面的那一句 */
export function punchStatusText(state: PunchState): string {
  if (state.status === "on" && state.current) {
    const time = taipeiClock(state.current.at);
    return state.overnight ? `昨天 ${time} 上班，還沒打下班` : `${time} 已上班`;
  }
  const last = state.today[state.today.length - 1];
  if (!last) return "還沒打卡";
  return `${taipeiClock(last.at)} 已下班`;
}

/* ------------------------------------------------------------------ */
/* 我的資料:一天一列                                                      */
/* ------------------------------------------------------------------ */

export type PunchDay = {
  /** YYYY-MM-DD(台北);跨日的下班卡算在上班那一天 */
  day: string;
  events: PunchEvent[];
  in: string | null;
  out: string | null;
  sites: string[];
  /** 最後一張是上班卡,而且不是正在上班 */
  missingOut: boolean;
  missingIn: boolean;
};

/** events 要早的在前;回傳新的日子在前 */
export function groupPunchDays(events: readonly PunchEvent[], now: number): PunchDay[] {
  const byDay = new Map<string, PunchEvent[]>();
  events.forEach((e, i) => {
    const prev = events[i - 1];
    const overnight =
      e.event_type === "clock_out" &&
      prev?.event_type === "clock_in" &&
      Date.parse(e.at) - Date.parse(prev.at) <= OVERNIGHT_HOURS * 3_600_000;
    const day = taipeiDay(overnight ? prev.at : e.at);
    byDay.set(day, [...(byDay.get(day) ?? []), e]);
  });
  const open = punchState(events, now).current;
  return [...byDay.entries()]
    .map(([day, list]) => {
      const firstIn = list.find((e) => e.event_type === "clock_in");
      const last = list[list.length - 1];
      return {
        day,
        events: list,
        in: firstIn?.at ?? null,
        out: last.event_type === "clock_out" ? last.at : null,
        sites: [...new Set(list.map((e) => e.label))],
        missingOut: last.event_type === "clock_in" && last.id !== open?.id,
        missingIn: list[0].event_type === "clock_out",
      };
    })
    .sort((a, b) => (a.day < b.day ? 1 : -1));
}
