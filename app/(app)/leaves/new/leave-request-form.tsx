"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { submitLeaveAction } from "../actions";
import { LEAVE_TYPE_LABEL, compSlotHours, leaveHours, type LeaveDay } from "@/lib/leave";
import { compUsableOn, type CompLedger } from "@/lib/overtime/comp";
import type { LeaveType } from "@/lib/types";
import { links } from "@/lib/links";

const TYPES: LeaveType[] = [
  "personal",
  "sick",
  "annual",
  "official",
  "menstrual",
  "bereavement",
  "marriage",
  "other",
];

/** datetime-local 用「使用者本地時間」格式,server 端把它當台北時間(UTC+8)解析。hour 可以是 8.5 */
function setHour(d: Date, hour: number): Date {
  const r = new Date(d);
  r.setHours(Math.floor(hour), (hour % 1) * 60, 0, 0);
  return r;
}
/** 8 → 08、8.5 → 08:30 */
const hourLabel = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}${h % 1 ? ":30" : ""}`;
/** 8.5 → 08:30 */
const hm = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}:${h % 1 ? "30" : "00"}`;
function formatLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function LeaveRequestForm({
  day,
  proxyCandidates,
  comp = null,
  initialType = "personal",
}: {
  /** 這個人一天的上班時間(現場、辦公室不一樣) */
  day: LeaveDay;
  /** 工地主任才有:可以指定為代理人的現場人員(沒給 = 不顯示代理人欄) */
  proxyCandidates?: { id: string; name: string }[];
  /** 月薪人員的補休餘額;null = 沒有補休這個假別 */
  comp?: CompLedger | null;
  initialType?: LeaveType;
}) {
  const router = useRouter();
  const [leaveType, setLeaveType] = useState<LeaveType>(initialType);
  const [proxyId, setProxyId] = useState("");
  const [startAt, setStartAt] = useState(() => formatLocalInput(setHour(new Date(), day.start)));
  const [endAt, setEndAt] = useState(() => formatLocalInput(setHour(new Date(), day.end)));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const isComp = leaveType === "comp" && comp !== null;
  const compUsable = isComp && startAt ? compUsableOn(comp, startAt.slice(0, 10)) : 0;

  const hoursPreview = useMemo(() => {
    if (!startAt || !endAt) return null;
    if (leaveType === "comp") return compSlotHours(startAt, endAt, day) || null;
    // 欄位填的是台灣時間,跟 server 一樣當 +08:00 算
    const h = leaveHours(`${startAt}:00+08:00`, `${endAt}:00+08:00`, day);
    return h > 0 ? h : null;
  }, [startAt, endAt, day, leaveType]);

  function submit() {
    setError(null);
    if (!reason.trim()) {
      setError("請填請假事由");
      return;
    }
    if (hoursPreview === null) {
      setError(isComp ? "請選全天、上午或下午" : "起迄時間不對，請再看一下");
      return;
    }
    if (isComp && hoursPreview > compUsable) {
      setError(`那天可以用的補休是 ${compUsable} 小時，不夠 ${hoursPreview} 小時`);
      return;
    }
    const fd = new FormData();
    fd.set("leave_type", leaveType);
    fd.set("start_at", startAt);
    fd.set("end_at", endAt);
    fd.set("reason", reason);
    fd.set("proxy_id", proxyId);
    startTransition(async () => {
      const res = await submitLeaveAction(fd);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      router.push(links.leave(res.requestId));
    });
  }

  /** 補休一次只能一天:換假別、換日期時整個改成那一天的全天 */
  function pickType(t: LeaveType) {
    setError(null);
    setLeaveType(t);
    if (t === "comp" && !compSlotHours(startAt, endAt, day)) pickPreset("full");
  }
  function pickCompDate(date: string) {
    if (!date) return;
    setStartAt(`${date}${startAt.slice(10)}`);
    setEndAt(`${date}${endAt.slice(10)}`);
  }

  function pickPreset(preset: "half_am" | "half_pm" | "full") {
    const base = new Date(startAt);
    setStartAt(formatLocalInput(setHour(base, preset === "half_pm" ? day.lunchEnd : day.start)));
    setEndAt(formatLocalInput(setHour(base, preset === "half_am" ? day.lunchStart : day.end)));
  }

  return (
    <div className="space-y-5 lg:grid lg:grid-cols-2 lg:gap-10 lg:space-y-0 lg:rounded-md lg:border lg:border-border lg:bg-card lg:p-8">
      <div className="space-y-5">
      {/* 假別 */}
      <div>
        <label className="mb-2 block text-sm font-medium text-foreground">
          假別
        </label>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {(comp ? [...TYPES, "comp" as const] : TYPES).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => pickType(t)}
              aria-pressed={leaveType === t}
              className={`min-h-[44px] rounded-md border px-3 text-sm transition-colors ${
                leaveType === t
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-white text-foreground hover:bg-surface"
              }`}
            >
              {LEAVE_TYPE_LABEL[t]}
            </button>
          ))}
        </div>
      </div>

      {/* 快速選 */}
      <div>
        <label className="mb-2 block text-sm font-medium text-foreground">
          快速選
        </label>
        <div className="flex flex-wrap gap-2">
          <PresetButton active={isComp && endAt.slice(11) === hm(day.lunchStart)} onClick={() => pickPreset("half_am")}>
            上午（{hourLabel(day.start)}–{hourLabel(day.lunchStart)}）
          </PresetButton>
          <PresetButton active={isComp && startAt.slice(11) === hm(day.lunchEnd)} onClick={() => pickPreset("half_pm")}>
            下午（{hourLabel(day.lunchEnd)}–{hourLabel(day.end)}）
          </PresetButton>
          <PresetButton active={isComp && hoursPreview === 8} onClick={() => pickPreset("full")}>
            整天（{hourLabel(day.start)}–{hourLabel(day.end)}）
          </PresetButton>
        </div>
      </div>

      {/* 補休:選哪一天就好,全天或半天用上面的快速選 */}
      {isComp && (
        <div>
          <label htmlFor="leave-comp-date" className="mb-2 block text-sm font-medium text-foreground">
            哪一天
          </label>
          <input
            id="leave-comp-date"
            type="date"
            value={startAt.slice(0, 10)}
            onChange={(e) => pickCompDate(e.target.value)}
            className="block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
          />
        </div>
      )}

      {/* 起迄時間 */}
      {!isComp && (
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div>
          <label
            htmlFor="leave-start"
            className="mb-2 block text-sm font-medium text-foreground"
          >
            起始時間
          </label>
          <input
            id="leave-start"
            type="datetime-local"
            value={startAt}
            onChange={(e) => setStartAt(e.target.value)}
            className="block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
          />
        </div>
        <div>
          <label
            htmlFor="leave-end"
            className="mb-2 block text-sm font-medium text-foreground"
          >
            結束時間
          </label>
          <input
            id="leave-end"
            type="datetime-local"
            value={endAt}
            onChange={(e) => setEndAt(e.target.value)}
            className="block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
          />
        </div>
      </div>

      )}

      {/* 時數預覽 */}
      <div className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
        <span className="text-muted-foreground">合計時數：</span>
        <span className="ml-1 text-base font-semibold tabular-nums text-primary">
          {hoursPreview === null ? "—" : `${hoursPreview} 小時`}
        </span>
        <span className="ml-2 text-xs text-muted-foreground">
          {isComp ? `（那天可以用的補休 ${compUsable} 小時）` : "（一天 8 小時，午休 12:00–13:00 不算）"}
        </span>
      </div>

      </div>

      <div className="space-y-5">
      {/* 事由 */}
      <div>
        <label
          htmlFor="leave-reason"
          className="mb-2 block text-sm font-medium text-foreground"
        >
          請假事由
        </label>
        <textarea
          id="leave-reason"
          rows={4}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="例：回診、家中有事、子女學校活動…"
          className="block w-full resize-y rounded-md border border-border bg-white px-3 py-2.5 text-base leading-relaxed outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
        />
      </div>

      {/* 代理人(工地主任請假才有)— 請假那幾天由現場人員代寫、簽名送出施工日誌 */}
      {proxyCandidates && proxyCandidates.length > 0 && (
        <div>
          <label
            htmlFor="leave-proxy"
            className="mb-2 block text-sm font-medium text-foreground"
          >
            代理人（選填）
          </label>
          <select
            id="leave-proxy"
            value={proxyId}
            onChange={(e) => setProxyId(e.target.value)}
            className="block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
          >
            <option value="">不指定</option>
            {proxyCandidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            請假那幾天工地的施工日誌，由代理人幫你寫、簽名送出（一樣走辦公室審核）。
            送出假單就生效，不用等核准；送出後也還能改。
          </p>
        </div>
      )}

      {error && (
        <p className="rounded-md border border-border border-l-4 border-l-destructive bg-card px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <button
        type="button"
        onClick={submit}
        disabled={isPending}
        className="block h-14 w-full rounded-md bg-primary text-lg font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary/90 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {isPending ? "送出中…" : "送出申請"}
      </button>
      </div>
    </div>
  );
}

function PresetButton({
  active = false,
  onClick,
  children,
}: {
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`min-h-11 rounded-full border px-4 text-sm transition-colors ${
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-accent/40 bg-white text-foreground hover:border-accent hover:bg-surface"
      }`}
    >
      {children}
    </button>
  );
}
