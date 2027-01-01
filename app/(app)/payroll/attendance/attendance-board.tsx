"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, ChevronLeft, ChevronRight, FileText, Minus, Plus, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isoWeekday, type Holiday } from "@/lib/payroll/holidays";
import { lateMinutes } from "@/lib/payroll/late";
import { weekMark } from "@/lib/payroll/new-pay";
import { addDays } from "@/lib/payroll/schedule";
import {
  ABSENT_NOTE_PRESETS,
  DAY_VALUE_LABEL,
  buildSiteOptions,
  EVIDENCE_LABEL,
  evidenceDays,
  NOTE_PRESETS,
  NOTE_UNSCHEDULED,
  ROSTER_GROUP_LABEL,
  formatDays,
  monthTotals,
  normalizeDraft,
  normalizeOtHours,
  prefillDraft,
  suggestDays,
  rollHeadcountAt,
  rosterGroupOf,
  sameDraft,
  toDraft,
  type AttendanceDay,
  type AttendanceSite,
  type ClockDay,
  type DayDraft,
  type DayValue,
  type Evidence,
  type LogCheck,
  type ReportStatus,
  PAY_GROUPS,
  PAY_GROUP_LABEL,
  type PayGroup,
  type RosterGroup,
  type RosterRules,
  type SiteOption,
} from "@/lib/payroll/attendance-days";
import { savePayrollSettingAction } from "../actions";
import { saveDayAttendanceAction, type NeedReason } from "./actions";
import { FixList, ReasonDialog, type FixView } from "./fixes";
import { links } from "@/lib/links";
import { formatHm } from "@/lib/overtime/form";
import type { DayForm } from "@/lib/overtime/data";

/** 看得到薪制的人照薪制分組,其他人照職務分(頁面決定,一次只會是其中一套) */
export type BoardGroup = PayGroup | RosterGroup;
export type BoardPerson = { id: string; name: string; role: string; group: BoardGroup; onRoster: boolean; /** 已離職（這個月有出勤才會在名單上）*/ inactive?: boolean };
type CaseOpt = { id: string; label: string; code: string | null };
type View = "day" | "month";
type SiteOptions = { likely: SiteOption[]; others: SiteOption[] };

const WEEKDAY_CHAR = ["", "一", "二", "三", "四", "五", "六", "日"];
const ROLE_SHORT: Record<string, string> = {
  owner: "核定人",
  office_staff: "助理",
  site_supervisor: "主任",
  field_assistant: "現場",
  reviewer: "審閱",
};
/**
 * 2027-01 新制多出來的那一格:日薪 → 回報合格;月薪有加班 → 換補休(規則開了才能選給加班費)。
 * 看不到薪制的人照職務分組:工地人員都給回報合格(月薪的算薪水時不看),月薪的補休不顯示 — 不透露誰領哪一種。
 */
type RowExtra = "report" | "ot" | null;
const EXTRA_OF: Record<BoardGroup, RowExtra> = { daily: "report", site: "report", monthly: "ot", unset: null, office: null };
const GROUPS: BoardGroup[] = [...PAY_GROUPS, "site", "office"];
const GROUP_LABEL: Record<BoardGroup, string> = { ...PAY_GROUP_LABEL, ...ROSTER_GROUP_LABEL };
const key = (userId: string, date: string) => `${userId}|${date}`;

export function AttendanceBoard({
  month,
  from,
  to,
  today,
  initialDate,
  initialView,
  people,
  rows,
  cases,
  holidays,
  leaveMarks,
  evidence = {},
  clockDays = {},
  dayForms = {},
  logChecks = {},
  mismatches = {},
  roster,
  newPay = null,
  reportStatus = {},
  before = {},
  fixes = [],
  punchOn = false,
  readOnly = false,
}: {
  month: string;
  from: string;
  to: string;
  today: string;
  initialDate: string;
  initialView: View;
  people: BoardPerson[];
  rows: AttendanceDay[];
  cases: CaseOpt[];
  holidays: Holiday[];
  leaveMarks: Record<string, string>;
  /** 「人|日期」→ 施工日誌 / 現場回報 / 打卡顯示他那天在哪個工地(還沒點名的人照這個先帶好) */
  evidence?: Record<string, Evidence[]>;
  /** 「人|日期」→ 那天的打卡時間與建議加班(帶入時一起填) */
  clockDays?: Record<string, ClockDay>;
  /** 「人|日期」→ 那天的加班單(核准的,或還在簽核的) */
  dayForms?: Record<string, DayForm>;
  /** 日期 → 那天送出的施工日誌(對照出工人數) */
  logChecks?: Record<string, LogCheck[]>;
  /** 「人|日期」→ 打卡跟上工名單哪裡對不起來 */
  mismatches?: Record<string, string[]>;
  roster: RosterRules;
  /** 這個月是不是新制(null = 還沒開始、或欄位還沒建立);otPayable = 月薪的加班可以選給加班費 */
  newPay?: { otPayable: boolean } | null;
  /** 「人|日期」→ 那天去過的工地有沒有都回報 */
  reportStatus?: Record<string, ReportStatus>;
  /** 「人|日期」→ 上個月最後幾天的點名(月初那一週算休息日、例假用) */
  before?: Record<string, { days: number; note: string | null }>;
  /** 這個月改過的出勤 */
  fixes?: FixView[];
  /** 打卡上線了:只打一張卡的人不先帶好,卡補齊或會計自己點(要寫原因) */
  punchOn?: boolean;
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [view, setView] = useState<View>(initialView);
  const [date, setDate] = useState(initialDate);
  /** 剛存好、伺服器資料還沒回來前先蓋上去的值(null = 已取消點名) */
  const [overlay, setOverlay] = useState<Record<string, AttendanceDay | null>>({});
  /** 目前這一天還沒存的修改 */
  const [edits, setEdits] = useState<Record<string, DayDraft>>({});
  const [rosterOpen, setRosterOpen] = useState(false);
  const [isSaving, startSaving] = useTransition();
  /** 伺服器說要寫原因才能存的那一次 */
  const [asking, setAsking] = useState<{ list: NeedReason[]; withPrefill: boolean; after?: () => void } | null>(null);

  const dates = useMemo(() => {
    const out: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
    return out;
  }, [from, to]);

  const holidayByDate = useMemo(() => new Map(holidays.map((h) => [h.holiday_date, h])), [holidays]);
  const isOff = (d: string) => {
    const h = holidayByDate.get(d);
    return h ? !h.is_workday : isoWeekday(d) >= 6;
  };

  /** 伺服器資料 + 剛存好的值 */
  const cells = useMemo(() => {
    const m = new Map<string, AttendanceDay>();
    for (const r of rows) m.set(key(r.user_id, r.work_date), r);
    for (const [k, v] of Object.entries(overlay)) {
      if (v) m.set(k, v);
      else m.delete(k);
    }
    return m;
  }, [rows, overlay]);

  const rosterPeople = useMemo(() => people.filter((p) => p.onRoster), [people]);
  /** 進度與「都記全天」只看啟用中的人 — 離職的人不該被一鍵點成有來 */
  const activePeople = useMemo(() => rosterPeople.filter((p) => !p.inactive), [rosterPeople]);
  const byGroup = (g: BoardGroup) => rosterPeople.filter((p) => p.group === g);

  /**
   * 照打卡、日誌先帶好的(還沒點名、會計也還沒動過的人)。跟 edits 分開放:
   * 換日期會自動存檔,但只存 edits — 會計沒看過的帶入資料不能就這樣存進去。
   */
  const extraOf = useMemo(() => {
    const m = new Map(people.map((p) => [p.id, newPay ? EXTRA_OF[p.group] : null]));
    return (userId: string): RowExtra => m.get(userId) ?? null;
  }, [people, newPay]);
  const prefillOf = (userId: string): DayDraft | null => {
    const k = key(userId, date);
    if (readOnly || date > today || edits[userId] || cells.has(k)) return null;
    const clock = clockDays[k];
    if (punchOn && newPay && clock && !clock.in !== !clock.out) return null;
    return prefillDraft(evidence[k], clock, extraOf(userId) === "report" && reportStatus[k]?.ok === true);
  };
  const draftOf = (userId: string): DayDraft =>
    edits[userId] ?? prefillOf(userId) ?? toDraft(cells.get(key(userId, date)));
  const dirtyIds = Object.keys(edits).filter((id) => !sameDraft(edits[id], toDraft(cells.get(key(id, date)))));

  function patch(userId: string, change: Partial<DayDraft>) {
    if (readOnly) return;
    const next = normalizeDraft({ ...draftOf(userId), ...change });
    setEdits((prev) => ({ ...prev, [userId]: next }));
  }

  /** 每個人「上一次去的工地」— 點了出勤但還沒填工地時給一顆一鍵帶入 */
  const lastSites = useMemo(() => {
    const m = new Map<string, AttendanceSite[]>();
    for (const p of rosterPeople) {
      for (let d = addDays(date, -1); d >= from; d = addDays(d, -1)) {
        const r = cells.get(key(p.id, d));
        if (r && r.sites.length > 0) {
          m.set(p.id, r.sites);
          break;
        }
      }
    }
    return m;
  }, [rosterPeople, cells, date, from]);

  /** 案場選單的來源:這個月點過的工地、進行中的案件(每個人的排法在 buildSiteOptions) */
  const usedSites = useMemo(() => [...cells.values()].flatMap((r) => r.sites), [cells]);
  const caseSites = useMemo<AttendanceSite[]>(() => cases.map((c) => ({ case_id: c.id, label: c.label })), [cases]);

  const prefilledIds = rosterPeople.filter((p) => prefillOf(p.id)).map((p) => p.id);
  const unsaved = dirtyIds.length + prefilledIds.length;

  /** withPrefill:按「儲存」才帶上預先帶入的人;換日期的自動存檔不帶 */
  function save({ withPrefill, after, reason }: { withPrefill: boolean; after?: () => void; reason?: string }) {
    const ids = withPrefill ? [...dirtyIds, ...prefilledIds] : dirtyIds;
    if (ids.length === 0) {
      after?.();
      return;
    }
    const savingDate = date;
    const entries = ids.map((id) => {
      const d = draftOf(id);
      const extra = extraOf(id);
      return {
        userId: id,
        days: d.days,
        otHours: d.otHours,
        sites: d.sites,
        note: d.note.trim(),
        // 只送這個人看得到的那一格,其他的不動
        ...(extra === "report" ? { reported: d.reported } : {}),
        ...(extra === "ot" && newPay?.otPayable ? { otComp: d.otComp } : {}),
      };
    });
    startSaving(async () => {
      const res = await saveDayAttendanceAction({ date: savingDate, entries, ...(reason ? { reason } : {}) });
      if (!res.ok && "needReason" in res) {
        setAsking({ list: res.needReason, withPrefill, after });
        return;
      }
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setOverlay((prev) => {
        const next = { ...prev };
        for (const e of entries) {
          const before = cells.get(key(e.userId, savingDate));
          next[key(e.userId, savingDate)] =
            e.days === null
              ? null
              : {
                  user_id: e.userId,
                  work_date: savingDate,
                  days: e.days,
                  ot_hours: normalizeOtHours(e.otHours),
                  sites: e.sites,
                  note: e.note || null,
                  source: "manual",
                  reported: e.reported ?? before?.reported,
                  ot_comp: e.otComp === undefined ? before?.ot_comp : e.otComp,
                };
        }
        return next;
      });
      setAsking(null);
      // 把帶入的清掉(這個人沒來過)的留著,不然存完又會被帶回來
      setEdits((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([id, d]) => d.days === null && !ids.includes(id))),
      );
      toast.success(`已儲存 ${shortDate(savingDate)} 的點名（${entries.length} 人）`);
      router.refresh();
      after?.();
    });
  }

  /** 換日期 / 換月份 / 換檢視前,先把還沒存的存掉 */
  const leaveDay = (then: () => void) => save({ withPrefill: false, after: then });

  function pickDate(d: string) {
    if (d === date && view === "day") return;
    leaveDay(() => {
      setEdits({});
      setDate(d);
      setView("day");
    });
  }

  function goMonth(delta: number) {
    const [y, m] = month.split("-").map(Number);
    const target = new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
    leaveDay(() => router.push(links.payrollAttendance(target, view === "month" ? "month" : undefined)));
  }

  // 畫面窄、日期列要左右捲的時候,選到的那天捲到中間(月底不用自己往右找)
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const center = () => {
      const day = strip.querySelector<HTMLElement>("[aria-current=date]");
      if (day) strip.scrollLeft = day.offsetLeft - strip.offsetLeft - (strip.clientWidth - day.offsetWidth) / 2;
    };
    // 第一次開頁時這一塊可能還沒顯示(寬度 0)→ 有寬度了、或畫面改變大小時再捲一次
    const observer = new ResizeObserver(center);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [date, view]);

  // 還有沒存的修改就關分頁 → 瀏覽器先問一次
  useEffect(() => {
    if (dirtyIds.length === 0) return;
    const handler = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirtyIds.length]);

  function markRestAsFull() {
    const next = { ...edits };
    let n = 0;
    for (const p of activePeople) {
      const cur = draftOf(p.id);
      if (cur.days === null) {
        next[p.id] = { ...cur, days: 1 };
        n += 1;
      }
    }
    if (n === 0) {
      toast.info("今天每個人都點過了");
      return;
    }
    setEdits(next);
  }

  const dayLogs = logChecks[date] ?? [];
  const dayLogSites: AttendanceSite[] = dayLogs.filter((l) => !l.noWork).map((l) => ({ case_id: l.case_id, label: l.label }));

  /** 每一天的點名進度(日期列上的小橫條) */
  const progress = useMemo(() => {
    const m = new Map<string, "none" | "partial" | "full">();
    for (const d of dates) {
      let n = 0;
      for (const p of activePeople) if (cells.has(key(p.id, d))) n += 1;
      m.set(d, n === 0 ? "none" : n >= activePeople.length ? "full" : "partial");
    }
    return m;
  }, [dates, activePeople, cells]);

  const dayDrafts = rosterPeople.map((p) => draftOf(p.id));
  // 帶入還沒存的不算點過
  const isRecorded = (id: string) => !prefillOf(id) && draftOf(id).days !== null;
  const recorded = activePeople.filter((p) => isRecorded(p.id)).length;
  // 對不起來的人排最上面;存過就代表會計看過了,回到原本的位置
  const flaggedOf = (id: string) => (cells.has(key(id, date)) ? undefined : mismatches[key(id, date)]);
  const flagged = readOnly ? [] : rosterPeople.filter((p) => flaggedOf(p.id));
  const manDays = dayDrafts.reduce((s, d) => s + (d.days ?? 0), 0);
  const otSum = dayDrafts.reduce((s, d) => s + d.otHours, 0);
  const [y, mo] = month.split("-").map(Number);
  const holiday = holidayByDate.get(date);

  const weekDay = (id: string, d: string) => cells.get(key(id, d)) ?? before[key(id, d)];
  const dayOffs = new Set(holidays.filter((h) => !h.is_workday).map((h) => h.holiday_date));
  const makeupDays = new Set(holidays.filter((h) => h.is_workday).map((h) => h.holiday_date));

  const personRow = (p: BoardPerson) => {
    const k = key(p.id, date);
    const daily = p.group === "daily" || p.group === "site";
    // 請假那天不算遲到;月薪人員放假日來加班也不算
    const late = leaveMarks[k] || (!daily && isOff(date)) ? 0 : lateMinutes(clockDays[k]?.in, rosterGroupOf(p.role));
    return (
      <PersonRow
        key={`${p.id}|${date}`}
        person={p}
        draft={draftOf(p.id)}
        dirty={dirtyIds.includes(p.id)}
        prefilled={prefilledIds.includes(p.id)}
        checked={!edits[p.id] && cells.get(k)?.source === "punch"}
        problems={readOnly ? undefined : flaggedOf(p.id)}
        leaveMark={leaveMarks[k]}
        weekDayMark={
          p.group === "unset" || draftOf(p.id).days === 0
            ? null
            : weekMark({
                date,
                daily,
                worked: (d) => (weekDay(p.id, d)?.days ?? 0) > 0,
                unscheduled: (d) => (weekDay(p.id, d)?.note ?? "").includes(NOTE_UNSCHEDULED),
                holidays: dayOffs,
                makeupDays,
              })
        }
        late={late}
        evidence={evidence[k]}
        clock={clockDays[k]}
        form={dayForms[k]}
        lastSites={lastSites.get(p.id)}
        siteOptions={buildSiteOptions({
          evidence: evidence[k] ?? [],
          last: lastSites.get(p.id) ?? [],
          todayLogs: dayLogSites,
          cases: caseSites,
          used: usedSites,
        })}
        extra={extraOf(p.id)}
        otPayable={newPay?.otPayable ?? false}
        report={reportStatus[k]}
        readOnly={readOnly}
        onChange={(c) => patch(p.id, c)}
      />
    );
  };

  return (
    <div>
      {/* 標題列 */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-wide text-primary md:text-3xl">出勤登記</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">打卡和日誌的上工名單會先帶好，看過按儲存才算數。月底算薪水以這裡為準。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex h-10 items-center rounded-md border border-border bg-white">
            <button type="button" onClick={() => goMonth(-1)} className="flex h-full w-9 items-center justify-center text-muted-foreground hover:text-accent" aria-label="上個月">
              <ChevronLeft className="size-4" />
            </button>
            <span className="min-w-[6.5rem] px-1 text-center text-sm font-medium text-primary">
              {y} 年 {mo} 月
            </span>
            <button
              type="button"
              onClick={() => goMonth(1)}
              disabled={month >= today.slice(0, 7)}
              className="flex h-full w-9 items-center justify-center text-muted-foreground hover:text-accent disabled:opacity-30"
              aria-label="下個月"
            >
              <ChevronRight className="size-4" />
            </button>
          </div>
          <div className="inline-flex h-10 overflow-hidden rounded-md border border-border bg-white text-sm" role="tablist">
            {(["day", "month"] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={view === v}
                onClick={() => (v === view ? null : leaveDay(() => setView(v)))}
                className={`px-4 font-medium transition-colors ${view === v ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-background"}`}
              >
                {v === "day" ? "每日點名" : "整月總表"}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setRosterOpen(true)}
            className="inline-flex h-10 items-center gap-1.5 rounded-md border border-border bg-white px-3 text-sm text-foreground transition-colors hover:border-accent hover:text-accent"
          >
            <Users className="size-4" /> 調整名單
          </button>
        </div>
      </div>

      {view === "day" ? (
        <>
          {/* 日期列 */}
          <div ref={stripRef} className="mb-5 overflow-x-auto rounded-md border border-border bg-card px-2 py-2">
            <div className="flex min-w-[46rem] gap-0.5">
              {dates.map((d) => {
                const selected = d === date;
                const future = d > today;
                const off = isOff(d);
                const p = progress.get(d);
                return (
                  <button
                    key={d}
                    type="button"
                    disabled={future}
                    onClick={() => pickDate(d)}
                    aria-current={selected ? "date" : undefined}
                    title={holidayByDate.get(d)?.name}
                    className={`relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center rounded-md text-xs transition-colors disabled:opacity-35 ${
                      selected
                        ? "bg-primary text-primary-foreground"
                        : off
                          ? "bg-surface-hover/70 text-muted-foreground hover:bg-secondary"
                          : "text-foreground hover:bg-background"
                    } ${d === today && !selected ? "ring-1 ring-inset ring-accent" : ""}`}
                  >
                    <span className={selected ? "opacity-80" : "opacity-70"}>{WEEKDAY_CHAR[isoWeekday(d)]}</span>
                    <span className="text-sm font-semibold tabular-nums">{Number(d.slice(8))}</span>
                    <span
                      aria-hidden
                      className={`absolute bottom-1 h-[3px] w-4 rounded-full ${
                        p === "full" ? "bg-success" : p === "partial" ? "bg-warning" : "bg-transparent"
                      }`}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          {/* 當天摘要 */}
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div className="flex items-baseline gap-3">
              <h2 className="text-xl font-semibold text-primary">
                <span className="text-2xl tabular-nums">{Number(date.slice(5, 7))}</span> 月{" "}
                <span className="text-2xl tabular-nums">{Number(date.slice(8))}</span> 日
                <span className="ml-2 text-base font-normal text-muted-foreground">星期{WEEKDAY_CHAR[isoWeekday(date)]}</span>
              </h2>
              {holiday && !holiday.is_workday && (
                <span className="rounded-full border border-warning-line bg-warning-soft px-2 py-0.5 text-xs text-warning-strong">{holiday.name}</span>
              )}
              {date === today && <span className="rounded-full bg-accent/10 px-2 py-0.5 text-xs text-accent">今天</span>}
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-foreground">
              <Stat label="已點名" value={`${recorded}`} suffix={`／${activePeople.length} 人`} />
              <Stat label="出勤" value={formatDays(manDays)} suffix=" 人天" />
              <Stat label="加班" value={formatDays(otSum)} suffix=" 小時" />
              {!readOnly && activePeople.some((p) => draftOf(p.id).days === null) && (
                <button
                  type="button"
                  onClick={markRestAsFull}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-white px-3 text-sm text-primary transition-colors hover:border-accent hover:text-accent"
                >
                  <Check className="size-4" /> 還沒點的都記全天
                </button>
              )}
            </div>
          </div>

          {rosterPeople.length === 0 ? (
            <div className="rounded-md border border-dashed border-border bg-card px-6 py-12 text-center text-sm text-muted-foreground">
              名單是空的。按右上角「調整名單」把要點名的人勾起來。
            </div>
          ) : (
            <div className="space-y-6">
              {dayLogs.length > 0 && <LogCheckCard logs={dayLogs} drafts={dayDrafts} />}
              {flagged.length > 0 && (
                <section className="overflow-hidden rounded-md border border-border border-l-4 border-l-warning bg-card">
                  <header className="border-b border-border px-5 py-2.5">
                    <h3 className="text-sm font-semibold tracking-wider text-primary">
                      打卡跟上工名單對不起來（{flagged.length} 人）
                    </h3>
                  </header>
                  <ul className="divide-y divide-divider">{flagged.map(personRow)}</ul>
                </section>
              )}
              {GROUPS.map((g) => {
                const all = byGroup(g);
                const list = all.filter((p) => !flagged.includes(p));
                if (list.length === 0) return null;
                return (
                  <section key={g} className="overflow-hidden rounded-md border border-border bg-card">
                    <header className="flex items-center justify-between border-b border-border bg-surface px-5 py-2.5">
                      <h3 className="text-sm font-semibold tracking-wider text-primary">{GROUP_LABEL[g]}</h3>
                      <span className="text-xs text-muted-foreground">
                        {all.filter((p) => isRecorded(p.id)).length}／{all.length} 人已點
                      </span>
                    </header>
                    <ul className="divide-y divide-divider">
                      {list.map(personRow)}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}

          <datalist id="attendance-note-options">
            {NOTE_PRESETS.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
          <datalist id="attendance-absent-options">
            {ABSENT_NOTE_PRESETS.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>

          {/* 儲存列 */}
          {unsaved > 0 && (
            <div className="sticky bottom-20 z-30 mt-6 md:bottom-5">
              <div className="mx-auto flex max-w-xl items-center justify-between gap-3 rounded-md border border-primary/20 bg-primary px-4 py-3 text-primary-foreground shadow-[0_6px_24px_rgba(0,49,83,0.18)]">
                <span className="text-sm">
                  {[
                    prefilledIds.length > 0 ? `帶入 ${prefilledIds.length} 人` : "",
                    dirtyIds.length > 0 ? `改了 ${dirtyIds.length} 人` : "",
                  ]
                    .filter(Boolean)
                    .join("、")}
                  ，還沒儲存
                </span>
                <div className="flex items-center gap-2">
                  {dirtyIds.length > 0 && (
                    <button type="button" onClick={() => setEdits({})} className="h-11 rounded-md px-3 text-sm text-secondary hover:bg-white/10">
                      放棄修改
                    </button>
                  )}
                  <Button type="button" onClick={() => save({ withPrefill: true })} disabled={isSaving} className="h-11 bg-accent text-white hover:bg-accent/90">
                    {isSaving ? "儲存中…" : "儲存"}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </>
      ) : (
        <MonthGrid
          dates={dates}
          today={today}
          people={rosterPeople}
          cells={cells}
          isOff={isOff}
          holidayByDate={holidayByDate}
          onPickDate={pickDate}
        />
      )}
      {view === "month" && <FixList month={month} fixes={fixes} />}

      {asking && (
        <ReasonDialog
          list={asking.list}
          pending={isSaving}
          onSave={(reason) => save({ withPrefill: asking.withPrefill, after: asking.after, reason })}
          onCancel={() => setAsking(null)}
        />
      )}

      {rosterOpen && <RosterDialog people={people.filter((p) => !p.inactive)} roster={roster} onClose={() => setRosterOpen(false)} />}
    </div>
  );
}

function shortDate(d: string) {
  return `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
}

/**
 * 施工日誌對照:那天每份日誌上填的「本日出工人數」vs 點名在那個工地的人數。
 * 只是提醒 — 日誌的出工可能含外面叫來的人,數字不同不一定是錯。
 */
function LogCheckCard({ logs, drafts }: { logs: LogCheck[]; drafts: DayDraft[] }) {
  return (
    <section className="rounded-md border border-border bg-card">
      <header className="flex items-center gap-2 border-b border-divider px-5 py-2.5">
        <FileText className="size-4 text-muted-foreground" strokeWidth={1.75} />
        <h3 className="text-sm font-semibold tracking-wider text-primary">今天的施工日誌</h3>
        <span className="ml-auto text-xs text-muted-foreground">日誌寫的出工人數，對照這裡點名在那個工地的人數</span>
      </header>
      <ul className="divide-y divide-divider">
        {logs.map((l) => {
          const rolled = rollHeadcountAt(l.case_id, drafts);
          const match = l.headcount !== null && l.headcount === rolled;
          return (
            <li key={l.log_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-sm">
              <a href={links.log(l.log_id)} target="_blank" rel="noopener" className="font-medium text-primary underline-offset-4 hover:text-accent hover:underline">
                {l.label}
              </a>
              {l.supervisor && <span className="text-xs text-muted-foreground">{l.supervisor} 填</span>}
              <span className="ml-auto flex items-center gap-3 tabular-nums">
                {l.noWork ? (
                  <span className="text-muted-foreground">本日無施工</span>
                ) : (
                  <>
                    <span className="text-foreground">
                      日誌 <span className="font-semibold">{l.headcount ?? "—"}</span> 人
                    </span>
                    <span className="text-foreground">
                      點名 <span className="font-semibold">{rolled}</span> 人
                    </span>
                    {l.headcount !== null &&
                      (match ? (
                        <span className="inline-flex items-center gap-1 text-xs text-success">
                          <Check className="size-3.5" /> 相符
                        </span>
                      ) : (
                        <span className="rounded-full border border-warning-line bg-warning-soft px-2 py-0.5 text-xs text-warning-strong">
                          差 {Math.abs(l.headcount - rolled)} 人
                        </span>
                      ))}
                  </>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Stat({ label, value, suffix }: { label: string; value: string; suffix: string }) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-lg font-semibold tabular-nums text-accent">{value}</span>
      <span className="text-xs text-muted-foreground">{suffix}</span>
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* 一個人一列                                                           */
/* ------------------------------------------------------------------ */

const DAY_OPTIONS: { value: DayValue; active: string }[] = [
  { value: 1, active: "bg-primary text-primary-foreground" },
  { value: 0.5, active: "bg-accent text-white" },
  { value: 0, active: "bg-foreground text-white" },
];

function PersonRow({
  person,
  draft,
  dirty,
  prefilled,
  checked,
  problems,
  leaveMark,
  weekDayMark,
  late,
  evidence,
  clock,
  form,
  lastSites,
  siteOptions,
  extra,
  otPayable,
  report,
  readOnly,
  onChange,
}: {
  person: BoardPerson;
  draft: DayDraft;
  dirty: boolean;
  /** 照打卡、日誌先帶好的,還沒存 */
  prefilled: boolean;
  /** 主管在出工核對按過確認 */
  checked: boolean;
  /** 打卡跟上工名單哪裡對不起來 */
  problems?: string[];
  leaveMark?: string;
  /** 那天上班的話是這個人的休息日、例假 */
  weekDayMark: "rest" | "weekly" | null;
  /** 比上班時間晚幾分鐘打卡 */
  late: number;
  evidence?: Evidence[];
  clock?: ClockDay;
  form?: DayForm;
  lastSites?: AttendanceSite[];
  /** 這個人的案場選單,最可能的排前面 */
  siteOptions: SiteOptions;
  /** 新制多出來的那一格 */
  extra: RowExtra;
  /** 月薪的加班可以選給加班費 */
  otPayable: boolean;
  /** 那天去過的工地有沒有都回報 */
  report?: ReportStatus;
  readOnly: boolean;
  onChange: (c: Partial<DayDraft>) => void;
}) {
  const working = draft.days === 1 || draft.days === 0.5;
  // 開過就不收回,免得把字刪光時欄位在手上消失;換日期會重來(key 帶日期)
  const [noteOpen, setNoteOpen] = useState(false);
  const noteRef = useRef<HTMLInputElement>(null);
  const extraCell =
    !extra || (extra === "report" && !working) ? null : extra === "report" ? (
      <ReportToggle
        name={person.name}
        on={draft.reported}
        status={report}
        readOnly={readOnly}
        onChange={(reported) => onChange({ reported })}
      />
    ) : draft.otHours > 0 ? (
      <OtPayChoice
        name={person.name}
        payable={otPayable}
        comp={draft.otComp}
        readOnly={readOnly}
        onChange={(otComp) => onChange({ otComp })}
      />
    ) : null;
  // 加班單、打卡算出來的加班跟這一格不一樣:說清楚,讓會計按一下帶入(不自動改已經存的)
  const formOt = clock?.otHours ?? null;
  const otHint =
    form && !form.pending
      ? formOt === null
        ? "有核准的加班單，但打卡不完整，請自己判斷加班幾小時"
        : draft.days !== null && formOt !== draft.otHours
          ? `照加班單和打卡是 ${formOt} 小時`
          : null
      : clock?.noForm
        ? `下班後待了 ${clock.noForm} 小時，沒有加班單，先不算加班`
        : null;
  const noteShown = draft.days !== null && (noteOpen || draft.note !== "" || draft.days === 0);
  // 一鍵帶入:優先用施工日誌 / 現場回報 / 打卡的線索(還沒點名也給),其次才是「同上次」
  const hint: SiteHint | undefined =
    draft.sites.length > 0 || draft.days === 0
      ? undefined
      : evidence && evidence.length > 0
        ? {
            sites: evidence.map((e) => ({ case_id: e.case_id, label: e.label })),
            tag:
              Array.from(new Set(evidence.flatMap((e) => e.kinds))).map((k) => EVIDENCE_LABEL[k]).join("・") +
              (evidenceDays(evidence) === 0.5 ? "・半天" : ""),
            days: suggestDays(evidence, clock),
            strong: true,
          }
        : working && lastSites && lastSites.length > 0
          ? { sites: lastSites, tag: "同上次", strong: false }
          : undefined;
  return (
    <li
      // 手機:第一行「姓名 ｜ 全天・半天・沒來」、第二行「案場 ｜ 加班」(右邊那一塊在手機上 display: contents)
      className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2.5 px-5 py-3 transition-colors sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-x-4 sm:gap-y-3 sm:py-3.5 ${dirty ? "bg-surface" : ""}`}
    >
      {/* 姓名 */}
      <div className="flex min-h-10 items-center gap-2 self-start">
        <span aria-hidden className={`h-8 w-0.5 rounded-full ${dirty ? "bg-accent" : prefilled ? "bg-copper" : draft.days === null ? "bg-border" : "bg-success"}`} />
        <div className="min-w-0">
          <div className="truncate text-base font-medium text-primary">{person.name}</div>
          <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <span className="whitespace-nowrap">{ROLE_SHORT[person.role] ?? person.role}</span>
            {person.inactive && <span className="rounded-full bg-muted px-1.5">已離職</span>}
            {prefilled && <span className="whitespace-nowrap text-accent">帶入，還沒存</span>}
            {checked && <span className="whitespace-nowrap text-success">主管已確認</span>}
            {leaveMark && <span className="rounded-full bg-info/10 px-1.5 text-info">已請{leaveMark}</span>}
            {weekDayMark && (
              <span className="whitespace-nowrap rounded-full bg-copper-soft px-1.5 text-accent">{weekDayMark === "rest" ? "休息日" : "例假"}</span>
            )}
          </div>
          {clock && (
            <div
              className={`mt-0.5 whitespace-nowrap text-xs ${clock.days === null || clock.unsure ? "text-warning-strong" : "text-muted-foreground"}`}
              title={
                clock.days === null
                  ? "只有一張卡：全天或半天、有沒有加班，請自己判斷"
                  : clock.unsure
                    ? "上班時間內的時數不到半天，或超過半天但不到全天，請確認算幾天"
                    : "GPS 打卡時間"
              }
            >
              打卡 {clock.in ?? "？"}–{clock.out ?? "？"}
              {clock.unsure && `，${formatDays(Math.round((clock.hours ?? 0) * 10) / 10)} 小時`}
            </div>
          )}
          {late > 0 && <div className="whitespace-nowrap text-xs text-warning-strong">遲到 {late} 分</div>}
        </div>
      </div>

      {/* 右邊:出勤、案場、加班、備註;寬度不夠就往下折,左邊都對齊 */}
      <div className="contents sm:flex sm:min-w-0 sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-2.5">
      {/* 出勤 */}
      <div className="inline-flex h-10 w-fit justify-self-end overflow-hidden rounded-md border border-border bg-white" role="radiogroup" aria-label={`${person.name} 出勤`}>
        {DAY_OPTIONS.map((o) => {
          const selected = draft.days === o.value;
          return (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={readOnly}
              onClick={() =>
                onChange(
                  selected
                    ? { days: null }
                    : o.value === 0 && leaveMark && !draft.note
                      ? { days: 0, note: leaveMark }
                      : { days: o.value },
                )
              }
              className={`min-w-[3rem] border-l border-border px-2.5 text-sm font-medium sm:min-w-[3.75rem] sm:px-3 transition-colors first:border-l-0 ${
                selected ? (prefilled ? "bg-copper-soft text-accent" : o.active) : "text-muted-foreground hover:bg-background hover:text-foreground"
              }`}
            >
              {DAY_VALUE_LABEL[String(o.value)]}
            </button>
          );
        })}
      </div>

      {/* 案場(每個人都能選,辦公室的人也會去工地);還沒點名就選案場 = 有來,先記全天 */}
      <SiteSelect
        name={person.name}
        sites={draft.sites}
        options={siteOptions}
        disabled={readOnly || (draft.days === 0 && draft.otHours === 0)}
        onChange={(sites) => onChange(draft.days === null && sites.length > 0 ? { days: 1, sites } : { sites })}
      />

      {/* 加班;「沒來」也能填 = 那天只來加班 */}
      <OtStepper disabled={readOnly || draft.days === null} value={draft.otHours} onChange={(otHours) => onChange({ otHours })} />

      {/* 備註:平常收起來;沒來的(要填原因)和已經有寫的直接顯示。
          開不開都留同樣的寬度,上下列的案場、加班才對得齊(手機一欄一列,沒東西就不佔位) */}
      <div
        className={`col-span-2 flex w-full items-center gap-2 sm:w-auto sm:flex-1 ${extraCell ? (noteShown ? "sm:min-w-[18rem]" : "sm:min-w-fit") : "min-w-[9rem]"} ${draft.days === null || (readOnly && !draft.note && !extraCell) ? "max-sm:hidden" : ""}`}
      >
        {extraCell}
        {draft.days === null ? null : noteShown ? (
          <input
            ref={noteRef}
            type="text"
            list={draft.days === 0 ? "attendance-absent-options" : "attendance-note-options"}
            value={draft.note}
            disabled={readOnly}
            onFocus={() => setNoteOpen(true)}
            onChange={(e) => onChange({ note: e.target.value })}
            maxLength={60}
            placeholder={draft.days === 0 ? "原因：沒排班、特休、病假、曠職…" : "備註"}
            aria-label={`${person.name} 備註`}
            className="h-10 w-full min-w-0 flex-1 rounded-md border border-border bg-white px-3 text-sm text-foreground outline-none transition-colors placeholder:text-faint focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25 disabled:bg-transparent disabled:opacity-50"
          />
        ) : !readOnly ? (
          <button
            type="button"
            onClick={() => {
              flushSync(() => setNoteOpen(true));
              noteRef.current?.focus();
            }}
            aria-label={`${person.name} 加備註`}
            className="inline-flex h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            備註
          </button>
        ) : null}
      </div>

      {problems && (
        <p className="col-span-2 basis-full text-sm text-warning-strong">{problems.join("；")}</p>
      )}

      {(form || otHint) && (
        <div className="col-span-2 flex basis-full flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          {form && (
            <Link href={links.overtime(form.id)} className="tabular-nums text-muted-foreground underline underline-offset-4 hover:text-accent">
              加班單 {form.windows.map(([a, b]) => `${formatHm(a)}–${formatHm(b)}`).join("、")}
              {form.pending && "（簽核中，還不算）"}
            </Link>
          )}
          {otHint && <span className="text-warning-strong">{otHint}</span>}
          {otHint && !readOnly && form && !form.pending && formOt !== null && (
            <button
              type="button"
              onClick={() => onChange({ otHours: formOt })}
              className="inline-flex min-h-8 items-center rounded border border-accent/60 bg-accent/[0.06] px-2 text-accent hover:bg-accent/10"
            >
              改成 {formOt} 小時
            </button>
          )}
        </div>
      )}

      {/* 日誌、打卡有線索(或上次去的地方):一鍵帶入 */}
      {hint && !readOnly && (
        <div className="col-span-2 basis-full">
          <button
            type="button"
            onClick={() =>
              onChange({
                days: draft.days ?? hint.days ?? 1,
                sites: hint.sites,
                // 有完整的上下班卡、加班還沒填 → 一起帶入建議的加班時數
                ...(draft.otHours === 0 && clock?.otHours ? { otHours: clock.otHours } : {}),
                ...(hint.strong && extra === "report" && report?.ok ? { reported: true } : {}),
              })
            }
            className={`inline-flex min-h-8 max-w-full items-center gap-1 rounded border px-2 text-sm text-accent transition-colors hover:bg-accent/10 ${
              hint.strong ? "border-accent/60 bg-accent/[0.06]" : "border-dashed border-accent/50"
            }`}
          >
            <Plus className="size-3 shrink-0" />
            <span className="truncate">{hint.sites.map((s) => s.label).join("、")}</span>
            <span className="shrink-0 text-xs">（{hint.tag}）</span>
          </button>
        </div>
      )}
      </div>
    </li>
  );
}

/** 回報合格:先照打卡、回報、日誌帶好,會計可以改 */
function ReportToggle({
  name,
  on,
  status,
  readOnly,
  onChange,
}: {
  name: string;
  on: boolean;
  status?: ReportStatus;
  readOnly: boolean;
  onChange: (v: boolean) => void;
}) {
  // 存過之後才補的回報不會自己改掉已經存的,用虛線框提醒會計可以勾了
  const late = !on && !readOnly && status?.ok === true;
  const title = status?.missing.length
    ? `還沒回報：${status.missing.join("、")}`
    : status?.ok
      ? "去過的工地都有現場回報或施工日誌；整天在辦公室、倉庫的不用回報"
      : "那天沒有回報紀錄";
  return (
    <label
      title={title}
      className={`inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-sm ${
        on ? "border-border bg-white text-foreground" : late ? "border-dashed border-accent/60 text-accent" : "border-border text-muted-foreground"
      } ${readOnly ? "" : "cursor-pointer hover:border-accent"}`}
    >
      <input
        type="checkbox"
        checked={on}
        disabled={readOnly}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={`${name} 回報合格`}
        className="size-4 accent-primary"
      />
      回報合格
    </label>
  );
}

/** 月薪人員的加班:預設換補休;規則開了才能選給加班費 */
function OtPayChoice({
  name,
  payable,
  comp,
  readOnly,
  onChange,
}: {
  name: string;
  payable: boolean;
  comp: boolean | null;
  readOnly: boolean;
  onChange: (v: boolean) => void;
}) {
  if (!payable) return <span className="shrink-0 whitespace-nowrap text-sm text-muted-foreground">加班換補休</span>;
  return (
    <div
      className="inline-flex h-10 shrink-0 overflow-hidden rounded-md border border-border bg-white"
      role="radiogroup"
      aria-label={`${name} 加班怎麼算`}
    >
      {[
        { value: true, label: "換補休" },
        { value: false, label: "給加班費" },
      ].map((o) => {
        const selected = (comp ?? true) === o.value;
        return (
          <button
            key={o.label}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={readOnly}
            onClick={() => onChange(o.value)}
            className={`border-l border-border px-2.5 text-sm transition-colors first:border-l-0 ${
              selected ? "bg-secondary font-medium text-primary" : "text-muted-foreground hover:bg-background hover:text-foreground"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

type SiteHint = { sites: AttendanceSite[]; tag: string; strong: boolean; /** 還沒點名時帶入幾天 */ days?: DayValue };

const CUSTOM = "__custom__";
const KEEP = "__keep__";

/**
 * 案場選單:一個人一天選一個(2026-12-21 Evelyn;要複選等 Phil 有需要再做)。
 * 以前填過多個、或日誌顯示他那天跑了兩個案場時,照樣一起顯示與保留,改選別的才會換掉。
 */
function SiteSelect({
  name,
  sites,
  options,
  disabled,
  onChange,
}: {
  name: string;
  sites: AttendanceSite[];
  options: SiteOptions;
  disabled: boolean;
  onChange: (s: AttendanceSite[]) => void;
}) {
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const all = [...options.likely, ...options.others];
  const single = sites.length === 1 ? sites[0].label : null;
  const inList = single !== null && all.some((s) => s.label === single);
  const field =
    "h-10 w-full min-w-0 rounded-md border border-border bg-white text-sm outline-none transition-colors focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25 sm:w-auto sm:min-w-[8.5rem] sm:max-w-[15rem] sm:flex-1";

  if (typing) {
    const done = () => {
      const label = text.trim();
      if (label) onChange([all.find((s) => s.label === label) ?? { label }].map(({ case_id, label: l }) => ({ case_id, label: l })));
      setTyping(false);
      setText("");
    };
    return (
      <input
        type="text"
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // 注音選字時按 Enter 是選字,不是填好了
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            done();
          } else if (e.key === "Escape") {
            setTyping(false);
            setText("");
          }
        }}
        onBlur={done}
        maxLength={40}
        placeholder="輸入地點"
        aria-label={`${name} 案場（自己填）`}
        className={`${field} px-3`}
      />
    );
  }

  const option = (s: SiteOption) => (
    <option key={s.label} value={s.label}>
      {s.tag ? `${s.label}（${s.tag}）` : s.label}
    </option>
  );
  return (
    <select
      value={sites.length === 0 ? "" : inList ? single! : KEEP}
      disabled={disabled}
      title={sites.map((s) => s.label).join("、") || undefined}
      aria-label={`${name} 案場`}
      onChange={(e) => {
        const v = e.target.value;
        if (v === KEEP) return;
        if (v === CUSTOM) {
          setTyping(true);
          return;
        }
        const hit = all.find((s) => s.label === v);
        onChange(hit ? [{ case_id: hit.case_id, label: hit.label }] : []);
      }}
      className={`${field} truncate px-2.5 disabled:bg-transparent disabled:opacity-50 ${
        sites.length === 0 ? "text-muted-foreground" : "font-medium text-primary"
      }`}
    >
      <option value="">{disabled ? "—" : "選案場"}</option>
      {sites.length > 0 && !inList && <option value={KEEP}>{sites.map((s) => s.label).join("、")}</option>}
      {options.likely.length > 0 && <optgroup label="可能是">{options.likely.map(option)}</optgroup>}
      {options.others.length > 0 && <optgroup label="全部案場">{options.others.map(option)}</optgroup>}
      <option value={CUSTOM}>自己填…</option>
    </select>
  );
}

function OtStepper({ value, disabled, onChange }: { value: number; disabled: boolean; onChange: (n: number) => void }) {
  return (
    <div className={`inline-flex h-10 w-fit justify-self-end items-center rounded-md border ${disabled ? "border-transparent opacity-40" : "border-border bg-white"}`}>
      <span className="pl-3 pr-1 text-xs text-muted-foreground">加班</span>
      <button
        type="button"
        disabled={disabled || value <= 0}
        onClick={() => onChange(normalizeOtHours(value - 1))}
        className="flex h-full w-7 items-center justify-center text-muted-foreground hover:text-accent disabled:opacity-30"
        aria-label="加班減 1 小時"
      >
        <Minus className="size-3.5" />
      </button>
      <input
        type="number"
        inputMode="decimal"
        min={0}
        max={24}
        step={0.5}
        disabled={disabled}
        value={value === 0 ? "" : value}
        placeholder="0"
        onChange={(e) => onChange(normalizeOtHours(Number(e.target.value)))}
        aria-label="加班小時"
        className={`w-9 bg-transparent text-center text-sm font-semibold tabular-nums outline-none [appearance:textfield] placeholder:font-normal placeholder:text-faint [&::-webkit-inner-spin-button]:appearance-none ${value > 0 ? "text-accent" : ""}`}
      />
      <button
        type="button"
        disabled={disabled || value >= 24}
        onClick={() => onChange(normalizeOtHours(value + 1))}
        className="flex h-full w-7 items-center justify-center text-muted-foreground hover:text-accent disabled:opacity-30"
        aria-label="加班加 1 小時"
      >
        <Plus className="size-3.5" />
      </button>
      <span className="pr-3 text-xs text-muted-foreground">時</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 整月總表                                                            */
/* ------------------------------------------------------------------ */

function MonthGrid({
  dates,
  today,
  people,
  cells,
  isOff,
  holidayByDate,
  onPickDate,
}: {
  dates: string[];
  today: string;
  people: BoardPerson[];
  cells: Map<string, AttendanceDay>;
  isOff: (d: string) => boolean;
  holidayByDate: Map<string, Holiday>;
  onPickDate: (d: string) => void;
}) {
  const totalsById = new Map(
    people.map((p) => [p.id, monthTotals(dates.map((d) => cells.get(key(p.id, d))).filter((r): r is AttendanceDay => !!r))]),
  );
  const grandDays = people.reduce((s, p) => s + (totalsById.get(p.id)?.days ?? 0), 0);
  const grandOt = people.reduce((s, p) => s + (totalsById.get(p.id)?.otHours ?? 0), 0);
  return (
    <div>
      <div className="overflow-x-auto rounded-md border border-border bg-card">
        {/* table-fixed + colgroup:31 天平均分掉中間的寬度,桌機不用橫向捲;窄螢幕才捲 */}
        <table className="w-full min-w-[62rem] table-fixed border-collapse text-sm">
          <colgroup>
            <col className="w-[6.5rem]" />
            {dates.map((d) => (
              <col key={d} />
            ))}
            <col className="w-[4.25rem]" />
            <col className="w-[3.75rem]" />
          </colgroup>
          <thead>
            <tr className="border-b border-border bg-surface text-xs text-muted-foreground">
              <th className="sticky left-0 z-10 bg-surface px-4 py-2 text-left font-medium">姓名</th>
              {dates.map((d) => (
                <th key={d} className={`px-0 py-1.5 font-normal ${isOff(d) ? "bg-surface-hover/70" : ""}`}>
                  <button
                    type="button"
                    disabled={d > today}
                    onClick={() => onPickDate(d)}
                    title={holidayByDate.get(d)?.name ?? "點一下去這天點名"}
                    className={`flex w-full flex-col items-center leading-tight hover:text-accent disabled:opacity-40 ${d === today ? "font-semibold text-accent" : ""}`}
                  >
                    <span>{WEEKDAY_CHAR[isoWeekday(d)]}</span>
                    <span className="tabular-nums text-foreground">{Number(d.slice(8))}</span>
                  </button>
                </th>
              ))}
              <th className="border-l border-border px-3 py-2 text-right font-medium">天數</th>
              <th className="px-3 py-2 text-right font-medium">加班</th>
            </tr>
          </thead>
          {GROUPS.map((g) => {
            const list = people.filter((p) => p.group === g);
            if (list.length === 0) return null;
            return (
              <tbody key={g}>
                <tr className="border-b border-divider">
                  <td colSpan={dates.length + 3} className="sticky left-0 bg-card px-4 pb-1 pt-3 text-xs font-semibold tracking-wider text-primary">
                    {GROUP_LABEL[g]}
                  </td>
                </tr>
                {list.map((p) => {
                  const t = totalsById.get(p.id) ?? monthTotals([]);
                  return (
                    <tr key={p.id} className="group border-b border-divider last:border-b-0">
                      <td className="sticky left-0 z-10 h-11 truncate bg-card px-4 font-medium text-primary group-hover:bg-surface" title={p.name}>{p.name}</td>
                      {dates.map((d) => {
                        const r = cells.get(key(p.id, d));
                        return (
                          <td key={d} className={`relative h-11 p-0 text-center ${isOff(d) ? "bg-surface-hover/45" : ""} group-hover:bg-surface`}>
                            <button
                              type="button"
                              disabled={d > today}
                              onClick={() => onPickDate(d)}
                              title={r ? cellTitle(r) : undefined}
                              className="flex h-full w-full items-center justify-center"
                            >
                              {r ? <CellMark row={r} /> : null}
                            </button>
                          </td>
                        );
                      })}
                      <td className="border-l border-border px-3 text-right text-base font-semibold tabular-nums text-accent">
                        {t.recorded > 0 ? formatDays(t.days) : <span className="font-sans text-sm font-normal text-faint">—</span>}
                      </td>
                      <td className="px-3 text-right tabular-nums text-foreground">{t.otHours > 0 ? formatDays(t.otHours) : <span className="text-faint">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
          <tfoot>
            <tr className="border-t border-border bg-surface text-sm">
              <td className="sticky left-0 bg-surface px-4 py-2.5 font-medium text-primary">合計</td>
              <td colSpan={dates.length} />
              <td className="border-l border-border px-3 text-right text-base font-semibold tabular-nums text-primary">{formatDays(grandDays)}</td>
              <td className="px-3 text-right font-semibold tabular-nums text-primary">{formatDays(grandOt)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><FullDot /> 全天</span>
        <span className="inline-flex items-center gap-1.5"><HalfDot /> 半天</span>
        <span className="inline-flex items-center gap-1.5"><span className="text-destructive/80">特</span> 沒來（顯示原因第一個字）</span>
        <span className="inline-flex items-center gap-1.5"><span className="font-semibold text-accent">+2</span> 加班小時</span>
        <span>點任何一格可以回到那天修改</span>
      </div>
    </div>
  );
}

function cellTitle(r: AttendanceDay): string {
  const parts = [r.days === 0 && r.ot_hours > 0 ? "只來加班" : DAY_VALUE_LABEL[String(r.days)]];
  if (r.sites.length > 0) parts.push(r.sites.map((s) => s.label).join("、"));
  if (r.ot_hours > 0) parts.push(`加班 ${formatDays(r.ot_hours)} 小時`);
  if (r.reported) parts.push("回報合格");
  if (r.note) parts.push(r.note);
  if (r.source === "punch") parts.push("主管已確認");
  return parts.join("・");
}

const FullDot = () => <span className="inline-block size-2.5 rounded-full bg-primary" />;
const HalfDot = () => (
  <span className="inline-block size-2.5 rounded-full border border-primary" style={{ background: "linear-gradient(90deg, var(--primary) 50%, transparent 50%)" }} />
);

function CellMark({ row }: { row: AttendanceDay }) {
  if (row.days === 0) {
    // 只來加班的那天沒有原因,角落的加班時數就說明了
    if (row.ot_hours === 0) return <span className="text-xs text-destructive/80">{row.note ? row.note.slice(0, 1) : "✕"}</span>;
  }
  return (
    <>
      {row.days === 1 ? <FullDot /> : row.days === 0.5 ? <HalfDot /> : null}
      {row.ot_hours > 0 && (
        <span className="absolute right-0.5 top-0.5 text-[10px] font-semibold leading-none tabular-nums text-accent">+{formatDays(row.ot_hours)}</span>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 調整名單                                                            */
/* ------------------------------------------------------------------ */

function RosterDialog({ people, roster, onClose }: { people: BoardPerson[]; roster: RosterRules; onClose: () => void }) {
  const router = useRouter();
  const [checked, setChecked] = useState<Set<string>>(() => new Set(people.filter((p) => p.onRoster).map((p) => p.id)));
  const [isPending, startTransition] = useTransition();
  const defaultOn = (p: BoardPerson) => p.role !== "owner" && p.role !== "reviewer";

  function save() {
    const activeIds = new Set(people.map((p) => p.id));
    // 保留名單上「目前停用、畫面沒列」的人原本的設定
    const included = roster.included.filter((id) => !activeIds.has(id));
    const excluded = roster.excluded.filter((id) => !activeIds.has(id));
    for (const p of people) {
      const on = checked.has(p.id);
      if (on && !defaultOn(p)) included.push(p.id);
      if (!on && defaultOn(p)) excluded.push(p.id);
    }
    startTransition(async () => {
      const res = await savePayrollSettingAction({ section: "roster", value: { included, excluded } });
      if (res.ok) {
        toast.success("名單已更新");
        onClose();
        router.refresh();
      } else toast.error(res.error);
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose} role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-lg border border-border bg-card shadow-lg" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-primary">調整名單</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">勾起來的人才會出現在點名表。之前的紀錄不會被刪掉。</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-muted-foreground hover:bg-background" aria-label="關閉">
            <X className="size-4" />
          </button>
        </div>
        <div className="max-h-[60vh] overflow-y-auto px-5 py-3">
          {GROUPS.map((g) => {
            const list = people.filter((p) => p.group === g);
            if (list.length === 0) return null;
            return (
              <div key={g} className="py-2">
                <div className="mb-1 text-xs font-semibold tracking-wider text-primary">{GROUP_LABEL[g]}</div>
                {list.map((p) => (
                  <label key={p.id} className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-surface">
                    <input
                      type="checkbox"
                      checked={checked.has(p.id)}
                      onChange={(e) => {
                        const next = new Set(checked);
                        if (e.target.checked) next.add(p.id);
                        else next.delete(p.id);
                        setChecked(next);
                      }}
                      className="size-5 accent-primary"
                    />
                    <span className="flex-1 text-sm text-foreground">{p.name}</span>
                    <span className="text-xs text-muted-foreground">{ROLE_SHORT[p.role] ?? p.role}</span>
                  </label>
                ))}
              </div>
            );
          })}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border px-5 py-3">
          <span className="text-xs text-muted-foreground">已選 {checked.size} 人</span>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose} className="border-border">取消</Button>
            <Button type="button" onClick={save} disabled={isPending}>{isPending ? "儲存中…" : "儲存"}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
