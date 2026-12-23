"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { claimPending, listPending, remove, type PendingClock } from "@/lib/offline-clock-queue";
import { mergePunches, punchState, type PunchEvent } from "@/lib/attendance/punch";
import type { ReportRow } from "@/lib/attendance/site-report";
import { listPendingReports } from "@/lib/offline-report-queue";
import { flushReports } from "../field-reports/send-report";
import { flushPunches } from "./send-punch";

export function pendingToEvent(p: PendingClock): PunchEvent {
  return {
    id: p.id,
    client_id: p.id,
    case_id: p.case_id,
    place_id: p.place_id ?? null,
    event_type: p.event_type,
    at: p.client_created_at,
    label: p.site_label ?? (p.case_id ? "工地" : "不在工地"),
    note: p.note,
    located: p.lat !== null,
    pending: true,
  };
}

/**
 * 打卡的現況 = 伺服器的紀錄 + 手機裡還沒送出的 — 打卡頁與首頁的打卡圖示共用。
 * 打開頁面、恢復連線、回到這個 app 時自動補送(打卡與下班回報都送)。
 */
export function usePunches({
  accountId,
  initial,
  serverNow,
}: {
  accountId: string;
  initial: PunchEvent[];
  serverNow: number;
}) {
  const router = useRouter();
  // 第一次畫用伺服器給的時間(兩邊畫出來才會一樣),之後每分鐘更新 — 頁面會一直開著過夜
  const [now, setNow] = useState(serverNow);
  const [justSent, setJustSent] = useState<PunchEvent[]>([]);
  const [pending, setPending] = useState<PendingClock[]>([]);
  /** 手機裡還沒送出的回報 — 已經寫了,不要再說他沒回報 */
  const [pendingReports, setPendingReports] = useState<ReportRow[]>([]);
  const [unclaimedIds, setUnclaimedIds] = useState<string[]>([]);
  const [othersCount, setOthersCount] = useState(0);

  const refreshPending = useCallback(async () => {
    try {
      const { mine, unclaimed, others } = await listPending(accountId);
      setPending(mine);
      setUnclaimedIds(unclaimed.map((r) => r.id));
      setOthersCount(others.length);
      const reports = await listPendingReports(accountId);
      setPendingReports(reports.mine.map((r) => ({ case_id: r.case_id, at: r.client_created_at })));
    } catch {
      // IndexedDB 不可用(無痕視窗、舊瀏覽器)→ 不能離線存,照樣能直接打卡
    }
  }, [accountId]);

  const flush = useCallback(async () => {
    try {
      const sent = await flushPunches(accountId);
      const reports = await flushReports(accountId);
      await refreshPending();
      if (sent > 0 || reports.sent > 0) router.refresh();
    } catch {
      // 同上
    }
  }, [accountId, refreshPending, router]);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      tick();
      void flush();
    };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 讀手機裡的佇列(外部系統)
    void refreshPending().then(wake);
    const timer = setInterval(tick, 60_000);
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [flush, refreshPending]);

  const events = useMemo(
    () => mergePunches(initial, justSent, pending.map(pendingToEvent)),
    [initial, justSent, pending],
  );
  // 剛按的那一張可能比 now 晚幾秒
  const state = useMemo(() => punchState(events, now), [events, now]);

  return {
    events,
    state,
    now,
    pending,
    pendingReports,
    unclaimedIds,
    othersCount,
    refreshPending,
    flush,
    addSent: (e: PunchEvent) => {
      setNow(Date.now());
      setJustSent((list) => [...list, e]);
    },
    claim: async () => {
      await claimPending(accountId, unclaimedIds);
      await refreshPending();
      await flush();
    },
    removePending: async (id: string) => {
      await remove(id);
      await refreshPending();
    },
  };
}
