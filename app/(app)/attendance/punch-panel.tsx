"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MapPin, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Textarea } from "@/components/ui/textarea";
import { CasePicker, type CasePickerExtraOption } from "@/components/case-picker";
import { OfflineOthersNote } from "@/components/offline-others-note";
import { PunchList } from "@/components/punch-list";
import { useGeolocation, type GeoFix } from "@/lib/use-geolocation";
import { OUT_OF_RANGE_MESSAGE, outOfRange } from "@/lib/attendance/range";
import { evaluateGeofence, formatDistance } from "@/lib/geo";
import {
  isEarlyOut,
  punchActions,
  punchStatusText,
  taipeiClock,
  taipeiDay,
  type PunchAction,
  type PunchEvent,
  type PunchSite,
} from "@/lib/attendance/punch";
import type { PunchPlace } from "@/lib/attendance/places";
import { draftLogOf, reportedBy, siteDays, type ReportSources } from "@/lib/attendance/site-report";
import { MAX_ATTEMPTS, newClientId, type NewClock, type PendingClock } from "@/lib/offline-clock-queue";
import { accountDraftKey } from "@/lib/form-draft";
import { links } from "@/lib/links";
import type { PunchRequest } from "@/lib/day-check/data";
import { ClockOutSheet, type ClockOutIntent } from "./clock-out-sheet";
import { PunchRequests, type AskFor } from "./punch-requests";
import { submitPunch } from "./send-punch";
import { usePunches } from "./use-punches";

export type CaseOption = {
  id: string;
  code: string | null;
  name: string;
  lat: number | null;
  lng: number | null;
  geofence_radius_m: number;
  status: "active" | "paused";
};

/** 選地點清單上的 key:案件用 id,固定地點加前綴,都不是用 NO_SITE */
const NO_SITE = "__none__";
const PLACE_PREFIX = "place:";

function keyOf(site: PunchSite): string {
  if (site.case_id) return site.case_id;
  return site.place_id ? PLACE_PREFIX + site.place_id : NO_SITE;
}
function siteOf(key: string): PunchSite {
  if (key.startsWith(PLACE_PREFIX)) return { case_id: null, place_id: key.slice(PLACE_PREFIX.length) };
  return { case_id: key === NO_SITE ? null : key, place_id: null };
}

type Spot = { key: string; name: string; lat: number | null; lng: number | null; radius: number };

/** 按了下班、還在回報第一個工地(卡還沒打):記在手機裡,關掉再打開還接得回來 */
const INTENT_KEY = "yumin-clockout-intent-2";
const INTENT_MAX_AGE_MS = 12 * 3_600_000;

/** 頁面開著走到別的地方,舊定位不能拿來用 */
const FIX_STALE_MS = 2 * 60_000;

export function PunchPanel({
  accountId,
  cases,
  places,
  initialEvents,
  serverNow,
  rangeOnly,
  initialCaseId,
  canReport,
  canWriteLog,
  sources,
  canSetPlaces,
  requests,
  askSubs,
}: {
  accountId: string;
  cases: CaseOption[];
  places: PunchPlace[];
  initialEvents: PunchEvent[];
  serverNow: number;
  /** 不在工地範圍內不能打卡(系統 → 設定) */
  rangeOnly: boolean;
  /** 從案場卡「打卡」按鈕帶進來的預選案件(?case=) */
  initialCaseId?: string;
  /** 能不能送現場回報(辦公室助理不行) */
  canReport: boolean;
  canWriteLog: boolean;
  /** 本人這幾天送過的回報、寫過的日誌 */
  sources: ReportSources;
  /** 還沒設任何打卡地點、而且這個人可以去設 */
  canSetPlaces: boolean;
  /** 最近送過的補打卡申請 */
  requests: PunchRequest[];
  /** 主任、領班的回報要記下包廠商 */
  askSubs: boolean;
}) {
  const router = useRouter();
  const geo = useGeolocation({ autoFetch: true });
  const punches = usePunches({ accountId, initial: initialEvents, serverNow });
  const { state } = punches;
  const allSources = useMemo<ReportSources>(
    () => ({ logs: sources.logs, reports: [...sources.reports, ...punches.pendingReports] }),
    [sources, punches.pendingReports],
  );
  const [picked, setPicked] = useState(() =>
    initialCaseId && cases.some((c) => c.id === initialCaseId) ? initialCaseId : "",
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [intent, setIntent] = useState<ClockOutIntent | null>(null);
  /** 還早就按了下班:先問一次 */
  const [early, setEarly] = useState<NewClock | null>(null);
  /** 這次收工有回報送到伺服器了(問完全部工地才重新整理) */
  const reportSentRef = useRef(false);
  const [ask, setAsk] = useState<AskFor | null>(null);

  // 定位放久了就重抓(人可能已經到別的工地)
  const fixTime = geo.status === "ok" ? geo.fix.timestamp : null;
  const refreshGeo = geo.refresh;
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (fixTime !== null && Date.now() - fixTime > FIX_STALE_MS) refreshGeo();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [fixTime, refreshGeo]);

  const spots = useMemo<Spot[]>(
    () => [
      ...cases.map((c) => ({ key: c.id, name: c.name, lat: c.lat, lng: c.lng, radius: c.geofence_radius_m })),
      ...places.map((p) => ({ key: PLACE_PREFIX + p.id, name: p.name, lat: p.lat, lng: p.lng, radius: p.radius_m })),
    ],
    [cases, places],
  );
  const fix = geo.status === "ok" ? geo.fix : null;
  const inRange = (key: string): boolean => {
    const s = spots.find((x) => x.key === key);
    return !!s && !!fix && evaluateGeofence({ ...s, geofence_radius_m: s.radius }, fix).withinGeofence === true;
  };

  // 人在哪個地點的範圍內(最近的那一個)
  const located = useMemo(() => {
    if (!fix) return null;
    return (
      spots
        .map((s) => ({ key: s.key, ev: evaluateGeofence({ ...s, geofence_radius_m: s.radius }, fix) }))
        .filter((x) => x.ev.withinGeofence)
        .sort((a, b) => (a.ev.distanceM ?? 0) - (b.ev.distanceM ?? 0))[0]?.key ?? null
    );
  }, [spots, fix]);

  const currentKey = state.current ? keyOf(state.current) : "";
  // 自己選的最優先;上班中而且人還在那個工地的範圍內就不要因為隔壁也有工地而跳過去
  const selectedKey =
    picked || (currentKey && inRange(currentKey) ? currentKey : (located ?? currentKey)) || "";
  const selected = selectedKey ? siteOf(selectedKey) : null;
  const actions = punchActions(state, selected);

  const nameOf = (key: string): string => {
    const c = cases.find((x) => x.id === key);
    if (c) return c.code ? `${c.code}｜${c.name}` : c.name;
    if (key.startsWith(PLACE_PREFIX)) return places.find((p) => PLACE_PREFIX + p.id === key)?.name ?? "";
    return "";
  };

  // 上次按了下班還沒送出(中途關掉、手機沒電)→ 接回來。打完卡 intent 就清掉了,所以留著的一定是沒打的
  useEffect(() => {
    try {
      const raw = localStorage.getItem(accountDraftKey(INTENT_KEY, accountId));
      if (!raw) return;
      const saved = JSON.parse(raw) as ClockOutIntent;
      if (Date.now() - Date.parse(saved.clock.client_created_at) < INTENT_MAX_AGE_MS) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- 從 localStorage 還原一次
        setIntent(saved);
      } else {
        localStorage.removeItem(accountDraftKey(INTENT_KEY, accountId));
      }
    } catch {
      // 讀不到就當沒有
    }
  }, [accountId]);

  function rememberIntent(next: ClockOutIntent | null) {
    try {
      const key = accountDraftKey(INTENT_KEY, accountId);
      if (next) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
    } catch {
      // 存不了只是關掉後接不回來,不影響打卡
    }
  }

  function buildClock(type: PunchEvent["event_type"], site: PunchSite, label: string, at: GeoFix | null): NewClock {
    return {
      id: newClientId(),
      event_type: type,
      case_id: site.case_id,
      place_id: site.place_id,
      site_label: label,
      lat: at?.lat ?? null,
      lng: at?.lng ?? null,
      accuracy_m: at?.accuracy_m ?? null,
      note: note.trim() || null,
      client_created_at: new Date().toISOString(),
    };
  }

  /** 送出一張卡。回傳 true = 已經記下來了(送到,或存在手機裡等補送) */
  async function punch(clock: NewClock, extra?: string): Promise<boolean> {
    const res = await submitPunch(accountId, clock);
    const word = clock.event_type === "clock_in" ? "上班" : "下班";
    const time = taipeiClock(clock.client_created_at);
    if (res.status === "refused" || res.status === "lost") {
      toast.error(`${word}卡沒有打到`, {
        description:
          res.status === "refused" ? res.error : "現在沒有網路，這個瀏覽器也不能先存著。請連上網路再按一次。",
      });
      return false;
    }
    await punches.refreshPending();
    if (res.status === "sent") {
      punches.addSent({
        id: res.result.eventId,
        client_id: clock.id,
        case_id: clock.case_id,
        place_id: clock.place_id ?? null,
        event_type: clock.event_type,
        at: res.result.at,
        label: clock.site_label || "不在工地",
        note: clock.note,
        distance_m: res.result.distance_m,
        within_geofence: res.result.within_geofence,
        located: clock.lat !== null,
      });
      const far = res.result.within_geofence === false && res.result.distance_m !== null;
      const lines = [
        ...(far ? [`離工地約 ${formatDistance(res.result.distance_m!)}，已經標註`] : []),
        ...(extra ? [extra] : []),
      ];
      toast.success(`${time} ${word}打卡好了`, lines.length > 0 ? { description: lines.join("。") } : undefined);
    } else {
      toast.success(`${time} ${word}卡先記在手機裡`, { description: "有網路會自動送出，時間照現在的算" });
    }
    setNote("");
    setNoteOpen(false);
    setPicked("");
    return true;
  }

  async function press(action: PunchAction) {
    if (action.site === "pick") {
      setPickerOpen(true);
      return;
    }
    const site = action.site === "current" ? state.current : selected;
    if (!site) {
      setPickerOpen(true);
      return;
    }
    const key = keyOf(site);
    if (key === NO_SITE && action.site === "selected" && !note.trim()) {
      setNoteOpen(true);
      toast.error("寫一下現在在哪裡（例：回公司的路上）");
      return;
    }
    if (rangeOnly) {
      const spot = spots.find((s) => s.key === key);
      // 不在清單上的(已結案、停用的地點)交給伺服器判斷
      if ((spot || key === NO_SITE) && outOfRange(spot ? { ...spot, geofence_radius_m: spot.radius } : null, fix)) {
        toast.error(OUT_OF_RANGE_MESSAGE);
        return;
      }
    }
    const label =
      action.site === "current" ? state.current!.label : key === NO_SITE ? note.trim() : nameOf(key);
    const clock = buildClock(action.type, { case_id: site.case_id, place_id: site.place_id }, label, fix);
    if (key === NO_SITE && !clock.note) clock.note = label;

    if (action.type === "clock_out") {
      // 收工:今天去過、還沒回報的工地一個一個問完,第一個連下班卡一起送
      const shiftDay = taipeiDay(state.current?.at ?? clock.client_created_at);
      const out: PunchEvent = {
        id: clock.id,
        client_id: clock.id,
        case_id: clock.case_id,
        place_id: clock.place_id ?? null,
        event_type: "clock_out",
        at: clock.client_created_at,
        label,
      };
      const sites = canReport
        ? siteDays([...punches.events, out], allSources).filter((s) => s.day === shiftDay && !s.reported)
        : [];
      if (sites.length > 0) {
        const next: ClockOutIntent = {
          clock,
          sites: sites.map((s) => ({ case_id: s.case_id, label: s.label, day: s.day })),
          at: 0,
        };
        reportSentRef.current = false;
        rememberIntent(next);
        setIntent(next);
        return;
      }
      if (isEarlyOut(state, Date.parse(clock.client_created_at))) {
        setEarly(clock);
        return;
      }
      await send(clock);
      return;
    }
    // 換工地:上一個工地收工時再一起回報
    const left = state.overnight ? null : state.current;
    const later =
      canReport && left?.case_id && !reportedBy(allSources, left.case_id, taipeiDay(left.at))
        ? "上一個工地下班時再一起回報"
        : undefined;
    await send(clock, later);
  }

  async function send(clock: NewClock, extra?: string) {
    setBusy(true);
    try {
      await punch(clock, extra);
    } finally {
      setBusy(false);
    }
  }

  // 沒允許定位照舊不能打(要引導他打開);抓不到位置(室內、地下室)可以打,會標「沒有定位」
  const blocked =
    geo.status === "error" && ["permission_denied", "insecure", "unsupported"].includes(geo.code);
  const waiting = geo.status === "idle" || geo.status === "locating";
  const disabled = busy || waiting || blocked;

  const extraOptions: CasePickerExtraOption[] = [
    ...places.map((p) => ({ id: PLACE_PREFIX + p.id, label: p.name })),
    ...(rangeOnly ? [] : [{ id: NO_SITE, label: "不在任何工地", description: "在路上、去買材料" }]),
  ];
  // 上班中的案件可能已經結案、地點可能已經停用,不在清單裡 → 還是要看得到名字
  if (state.current?.place_id && !places.some((p) => p.id === state.current!.place_id)) {
    extraOptions.unshift({ id: currentKey, label: state.current.label });
  }
  const pickerCases = cases.map((c) => ({
    id: c.id,
    name: `${c.name}${c.status === "paused" ? "〔暫停〕" : ""}`,
    code: c.code,
    lat: c.lat,
    lng: c.lng,
  }));
  if (state.current?.case_id && !cases.some((c) => c.id === state.current!.case_id)) {
    pickerCases.unshift({ id: state.current.case_id, name: state.current.label, code: null, lat: null, lng: null });
  }

  const today = taipeiDay(punches.now);
  // 還在上班的時候不催:收工打下班卡時會一起問
  const missing =
    canReport && state.status === "off"
      ? siteDays(punches.events, allSources).filter((s) => s.day === today && !s.reported)
      : [];
  const asking = intent?.sites[intent.at] ?? null;
  const askingDraft = asking && canWriteLog ? draftLogOf(sources.logs, asking.case_id, asking.day) : null;

  const showNote = noteOpen || (selectedKey === NO_SITE && (state.status === "off" || currentKey !== NO_SITE));

  return (
    <div className="space-y-4">
      <section className="rounded-md border border-border bg-card p-4 md:p-5">
        <p className="text-sm text-muted-foreground">今天</p>
        <p className="text-2xl font-semibold text-primary" aria-live="polite">
          {punchStatusText(state)}
        </p>
        {state.current && <p className="mt-0.5 text-base text-foreground">{state.current.label}</p>}
        {state.forgotten && (
          <p className="mt-2 border-l-4 border-warning pl-3 text-sm text-foreground">
            {formatDay(state.forgotten.at)} {taipeiClock(state.forgotten.at)} 上班後沒有打下班。{" "}
            {requests.some((r) => r.status === "pending" && r.out_at && r.work_date === taipeiDay(state.forgotten!.at)) ? (
              "補打卡送出了，等主管確認"
            ) : (
              <button
                type="button"
                onClick={() => setAsk({ missing: "out", date: taipeiDay(state.forgotten!.at) })}
                className="inline-flex min-h-11 items-center text-accent underline underline-offset-2"
              >
                申請補下班卡
              </button>
            )}
          </p>
        )}

        {!actions ? (
          <p className="mt-3 text-base text-foreground">
            下班卡一天只能打一次，今天不能再打了。真的又回來上班，做完再{" "}
            <button
              type="button"
              onClick={() => setAsk({ missing: "both", date: today })}
              className="inline-flex min-h-11 items-center text-accent underline underline-offset-2"
            >
              申請補打卡
            </button>
          </p>
        ) : (
        <>
        <div className="mt-4">
          <CasePicker
            cases={pickerCases}
            value={selectedKey}
            onChange={setPicked}
            extraOptions={extraOptions}
            placeholder="點這裡選工地"
            open={pickerOpen}
            onOpenChange={setPickerOpen}
          />
        </div>
        {canSetPlaces && (
          <Link
            href="/staff/places"
            className="mt-1 inline-flex min-h-11 items-center text-sm text-accent underline-offset-2 hover:underline"
          >
            還沒設辦公室、倉庫這些打卡地點，去設定
          </Link>
        )}
        <LocationLine geo={geo} spot={spots.find((s) => s.key === selectedKey) ?? null} rangeOnly={rangeOnly} />

        {showNote ? (
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            maxLength={500}
            aria-label="備註"
            placeholder={selectedKey === NO_SITE ? "現在在哪裡？例：回公司的路上" : "備註"}
            className="mt-3 text-base"
          />
        ) : null}

        <Button
          type="button"
          onClick={() => void press(actions.main)}
          disabled={disabled}
          className="mt-3 h-20 w-full rounded-lg text-2xl font-semibold"
        >
          {busy ? "打卡中…" : waiting ? "定位中…" : actions.main.label}
        </Button>
        {actions.others.map((a) => (
          <Button
            key={a.label}
            type="button"
            variant="outline"
            onClick={() => void press(a)}
            disabled={a.site !== "pick" && disabled}
            className="mt-3 h-auto min-h-12 w-full whitespace-normal py-2 text-base"
          >
            {a.label}
          </Button>
        ))}
        {state.status === "on" && !state.overnight && (
          <p className="mt-2 text-sm text-foreground">
            今天收工才打下班。一天只能打一次，打了今天就不能再打卡；午休、換工地都不用打。
          </p>
        )}
        {/* 放在按鈕下面:小手機上「下班打卡」才不會被底部列蓋住 */}
        {!showNote && (
          <button
            type="button"
            onClick={() => setNoteOpen(true)}
            className="mt-2 inline-flex min-h-11 items-center text-sm text-accent underline-offset-2 hover:underline"
          >
            ＋ 加備註
          </button>
        )}
        </>
        )}
      </section>

      <PendingClocks
        pending={punches.pending}
        onRetry={punches.flush}
        onRemove={async (id) => {
          await punches.removePending(id);
          toast.success("已移除");
        }}
      />
      <OfflineOthersNote
        what="打卡"
        unclaimedCount={punches.unclaimedIds.length}
        othersCount={punches.othersCount}
        onClaim={punches.claim}
      />

      {state.today.length > 0 && (
        <section className="rounded-md border border-border bg-card">
          <h2 className="border-b border-divider px-4 py-3 text-base font-semibold text-primary">今天的紀錄</h2>
          <PunchList events={state.today} />
          {missing.map((s) => (
            <div
              key={s.case_id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-l-4 border-t-divider border-l-warning px-4 py-2"
            >
              <p className="min-w-0 flex-1 basis-40 break-words text-base text-foreground">{s.label}，今天還沒回報</p>
              <Button asChild variant="outline" className="h-11">
                <Link href={links.fieldReportNew(s.case_id)}>補回報</Link>
              </Button>
            </div>
          ))}
        </section>
      )}

      <PunchRequests
        requests={requests}
        cases={cases.map((c) => ({ id: c.id, name: c.name, code: c.code, lat: c.lat, lng: c.lng }))}
        places={places}
        today={today}
        ask={ask}
        onAsk={setAsk}
      />

      <ConfirmDialog
        open={early !== null}
        title="今天要收工了嗎？"
        description="下班卡一天只能打一次，打了今天就不能再打卡。午休、換工地都不用打下班。"
        confirmText="收工，打下班"
        cancelText="還沒"
        pending={busy}
        onCancel={() => setEarly(null)}
        onConfirm={() => {
          if (early) void send(early).finally(() => setEarly(null));
        }}
      />

      {intent && asking && (
        <ClockOutSheet
          key={asking.case_id}
          accountId={accountId}
          clock={intent.clock}
          site={asking}
          nth={intent.at + 1}
          total={intent.sites.length}
          alreadyPunched={intent.at > 0}
          logHref={
            !canWriteLog
              ? null
              : askingDraft
                ? links.logEdit(askingDraft.id)
                : links.logNew({ case: asking.case_id })
          }
          logStarted={askingDraft !== null}
          askSubs={askSubs}
          logWritten={reportedBy(allSources, asking.case_id, asking.day) === "log"}
          punch={async (clock) => {
            const ok = await punch(clock);
            if (ok) rememberIntent(null);
            return ok;
          }}
          onClose={({ reportSent, openLog, stay }) => {
            rememberIntent(null);
            reportSentRef.current ||= reportSent;
            const more = !stay && !openLog && intent.at + 1 < intent.sites.length;
            setIntent(more ? { ...intent, at: intent.at + 1 } : null);
            if (more) return;
            void punches.refreshPending();
            if (openLog) {
              router.push(openLog);
              return;
            }
            // 只有回報真的送到了才重新整理(更新「還沒回報」那幾列)。
            // 沒網路時重新整理會變成瀏覽器的錯誤頁,看起來像沒打到卡
            if (reportSentRef.current) router.refresh();
          }}
        />
      )}
    </div>
  );
}

const DAY_FMT = new Intl.DateTimeFormat("zh-TW", {
  month: "numeric",
  day: "numeric",
  weekday: "short",
  timeZone: "Asia/Taipei",
});
const formatDay = (iso: string) => DAY_FMT.format(new Date(iso));

/** 定位狀態:一行字,有問題才變成一塊 */
function LocationLine({ geo, spot, rangeOnly }: { geo: ReturnType<typeof useGeolocation>; spot: Spot | null; rangeOnly: boolean }) {
  const retry = (
    <button
      type="button"
      onClick={geo.refresh}
      className="ml-auto inline-flex min-h-11 shrink-0 items-center gap-1.5 text-sm text-accent underline-offset-2 hover:underline"
    >
      <RefreshCw className="size-4" aria-hidden />
      重新定位
    </button>
  );
  if (geo.status === "error") {
    const canPunch = geo.code === "unavailable" || geo.code === "timeout";
    return (
      <div
        className={`mt-3 rounded-md border border-border border-l-4 bg-card px-3 py-2 text-sm ${
          canPunch ? "border-l-warning" : "border-l-destructive"
        }`}
      >
        <div className="flex items-center gap-2">
          <span className="font-medium text-foreground">
            {!canPunch
              ? geo.message
              : rangeOnly
                ? "抓不到位置，還不能打卡"
                : "抓不到位置，一樣可以打卡，會標註「沒有定位」"}
          </span>
          {retry}
        </div>
        {!canPunch && <p className="pb-1 text-muted-foreground">打不開的話，請辦公室幫忙補登。</p>}
      </div>
    );
  }
  let text = "定位中…";
  if (geo.status === "ok") {
    const ev = spot ? evaluateGeofence({ ...spot, geofence_radius_m: spot.radius }, geo.fix) : null;
    text = !spot
      ? "已定位"
      : ev?.distanceM == null
        ? "這個地點還沒設座標，不會算距離"
        : ev.withinGeofence
          ? "在範圍內"
          : rangeOnly && outOfRange({ ...spot, geofence_radius_m: spot.radius }, geo.fix)
            ? `離這裡約 ${formatDistance(ev.distanceM)}，到了才能打卡`
            : `離這裡約 ${formatDistance(ev.distanceM)}，一樣可以打卡，會標註`;
  }
  return (
    <div className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
      <MapPin className="size-4 shrink-0 text-copper" aria-hidden />
      <span>{text}</span>
      {geo.status === "ok" && retry}
    </div>
  );
}

/** 還在手機裡的打卡。送得出去的只說一聲,伺服器不收的列原因、可以移除 */
function PendingClocks({
  pending,
  onRetry,
  onRemove,
}: {
  pending: PendingClock[];
  onRetry: () => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  if (pending.length === 0) return null;
  const refused = pending.filter((p) => p.last_error);
  const waiting = pending.length - refused.length;
  return (
    <section className="rounded-md border border-border border-l-4 border-l-warning bg-card p-4 text-sm">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-foreground">
          {waiting > 0 ? `${waiting} 張卡還在手機裡，有網路會自動送出。` : "有打卡送不出去"}
        </p>
        {pending.some((p) => p.attempts < MAX_ATTEMPTS) && (
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onRetry();
              setBusy(false);
            }}
          >
            {busy ? "送出中…" : "現在送"}
          </Button>
        )}
      </div>
      {refused.length > 0 && (
        <ul className="mt-2 divide-y divide-divider">
          {refused.map((p) => (
            <li key={p.id} className="flex items-center gap-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-foreground">
                  {formatDay(p.client_created_at)} {taipeiClock(p.client_created_at)}{" "}
                  {p.event_type === "clock_in" ? "上班" : "下班"}
                </span>
                <span className="block break-words text-destructive">{p.last_error}</span>
              </span>
              <Button type="button" variant="outline" className="h-11 text-destructive" onClick={() => void onRemove(p.id)}>
                移除
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
