import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSystemAdmin } from "@/lib/monitor/access";
import {
  FootprintNotReadyError,
  MonitorNotReadyError,
  loadPeople,
  loadUserDays,
  loadUserEvents,
} from "@/lib/monitor/queries";
import { BACKGROUND_ACTIONS, actionLabel, routeLabel } from "@/lib/monitor/labels";
import { FEEDBACK_KIND_LABEL, FEEDBACK_STATUS_LABEL, type FeedbackKind, type FeedbackStatus } from "@/lib/monitor/feedback";
import {
  DWELL_NOTE_MS,
  buildSteps,
  groupIntoVisits,
  summarizeVisit,
  taipeiDayOf,
  taipeiDayRange,
  type Step,
  type Visit,
  type VisitEnding,
} from "@/lib/monitor/timeline";
import { formatTW } from "@/lib/datetime";
import { NextStepHint } from "@/components/next-step-hint";
import {
  DayPills,
  EmptyNote,
  MonitorHeader,
  NotReadyNotice,
  Pill,
  formatMs,
  hrefWith,
  parseDays,
  roleText,
} from "../../monitor-ui";
import { links } from "@/lib/links";

export const dynamic = "force-dynamic";

/**
 * /system/timeline/[id] — 一個人的使用足跡:選一天,那天的每一次造訪(相隔 30 分鐘以上算另一次)
 * 各列出一步一步做了什麼、花多久、哪裡被擋住或出錯,以及最後停在哪一頁。
 * 分段與摘要的規則在 lib/monitor/timeline.ts(有測試)。只有系統管理者看得到。
 */

type Params = Promise<{ id: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const SUBTITLE = "一步一步看他做了什麼。相隔 30 分鐘以上沒有動靜，就算另一次造訪";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const clock = (iso: string) => formatTW(iso, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const clockShort = (iso: string) => formatTW(iso, { hour: "2-digit", minute: "2-digit", hour12: false });

function dayLabel(day: string): string {
  const d = new Date(`${day}T12:00:00+08:00`);
  return formatTW(d, { month: "numeric", day: "numeric", weekday: "short" });
}

function dwellText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 60 ? `${minutes} 分鐘` : `${Math.floor(minutes / 60)} 小時 ${minutes % 60} 分`;
}

const isBackground = (step: Step) =>
  step.main.type === "request" &&
  step.main.kind === "action" &&
  BACKGROUND_ACTIONS.has(step.main.actionName ?? "") &&
  step.main.status === "ok" &&
  step.attached.length === 0;

const ENDING_TEXT: Record<VisitEnding, { text: string; cls: string } | null> = {
  blocked: { text: "最後一步被擋住，之後就沒再操作", cls: "bg-warning-soft text-warning-strong" },
  error: { text: "最後一步碰到程式錯誤", cls: "bg-danger-soft text-destructive" },
  feedback: { text: "最後送了一則問題回報", cls: "bg-info-soft text-primary" },
  normal: null,
};

export default async function PersonTimelinePage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  await requireSystemAdmin();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  if (!UUID_RE.test(id)) notFound();
  const days = parseDays(sp);
  const showBackground = sp.bg === "1";
  const focus = typeof sp.at === "string" ? sp.at : null;
  const basePath = links.timeline(id);

  const notReady = (migration: "2.39" | "2.47") => (
    <div className="mx-auto max-w-4xl">
      <MonitorHeader active="timeline" subtitle={SUBTITLE} />
      <NotReadyNotice migration={migration} />
    </div>
  );

  let activeDays;
  let people;
  try {
    [activeDays, people] = await Promise.all([loadUserDays(id, days), loadPeople()]);
  } catch (e) {
    if (e instanceof FootprintNotReadyError) return notReady("2.47");
    if (e instanceof MonitorNotReadyError) return notReady("2.39");
    throw e;
  }
  const person = people.get(id);

  // 要看哪一天:網址指定的(從問題回報跳過來時會帶)→ 沒指定就看最近有動靜的那天
  const requested = typeof sp.day === "string" && taipeiDayRange(sp.day) ? sp.day : null;
  const day = requested ?? activeDays[0]?.day ?? taipeiDayOf(new Date());
  const range = taipeiDayRange(day)!;

  let events;
  try {
    events = await loadUserEvents(id, range.from, range.to);
  } catch (e) {
    if (e instanceof FootprintNotReadyError) return notReady("2.47");
    if (e instanceof MonitorNotReadyError) return notReady("2.39");
    throw e;
  }

  const allSteps = buildSteps(events);
  // 造訪用全部步驟切(背景動作也算「人還在」),顯示時再決定要不要藏背景動作
  const visits = groupIntoVisits(allSteps).reverse();
  const hiddenBackground = allSteps.filter(isBackground).length;

  return (
    <div className="mx-auto max-w-4xl">
      <MonitorHeader active="timeline" subtitle={SUBTITLE} />

      <div className="mb-5">
        <Link
          href={hrefWith("/system/timeline", {}, { days: String(days) })}
          className="text-sm text-primary underline-offset-4 hover:underline"
        >
          ← 所有人
        </Link>
        <h1 className="mt-2 text-2xl font-semibold text-primary">
          {person?.name ?? "（已刪除的帳號）"}
          <span className="ml-3 text-base font-normal text-muted-foreground">
            {roleText(person?.role)}
            {person?.username && <span className="ml-2 font-mono text-sm">{person.username}</span>}
          </span>
        </h1>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <DayPills basePath={basePath} sp={{ ...sp, day: undefined, at: undefined }} days={days} />
      </div>

      {activeDays.length === 0 ? (
        <EmptyNote>這段期間這個人沒有使用紀錄。把上面的期間拉長看看。</EmptyNote>
      ) : (
        <>
          <div className="mb-6 flex flex-wrap items-center gap-2" aria-label="選日期">
            {activeDays.map((d) => {
              const steps = d.views + d.actions;
              const flags = [d.blocks > 0 && `擋 ${d.blocks}`, d.errors > 0 && `錯 ${d.errors}`, d.feedback > 0 && `報 ${d.feedback}`]
                .filter(Boolean)
                .join("・");
              return (
                <Pill key={d.day} href={hrefWith(basePath, sp, { day: d.day, at: null })} active={d.day === day}>
                  {dayLabel(d.day)}
                  <span className="ml-1.5 opacity-70">
                    {steps} 步{flags && `・${flags}`}
                  </span>
                </Pill>
              );
            })}
          </div>

          {visits.length === 0 ? (
            <EmptyNote>{dayLabel(day)} 這一天沒有紀錄，從上面選有動靜的日期。</EmptyNote>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">
                  {dayLabel(day)}・來了 {visits.length} 次（最近的一次在最上面，每次裡面由早到晚）
                </p>
                {hiddenBackground > 0 && (
                  <Pill href={hrefWith(basePath, sp, { bg: showBackground ? null : "1" })} active={showBackground}>
                    顯示背景動作（{hiddenBackground}）
                  </Pill>
                )}
              </div>
              <ol className="space-y-5">
                {visits.map((visit, i) => (
                  <VisitCard
                    key={visit.start}
                    visit={visit}
                    number={visits.length - i}
                    showBackground={showBackground}
                    focus={focus}
                  />
                ))}
              </ol>
            </>
          )}

          <NextStepHint tone="muted" className="mt-8">
            看得到的是：開了哪一頁、按了哪個操作、系統回了什麼訊息、他自己送的回報。
            看不到的是：他在表單裡填了什麼、畫面捲到哪裡、沒有送出的動作。
          </NextStepHint>
        </>
      )}
    </div>
  );
}

function VisitCard({
  visit,
  number,
  showBackground,
  focus,
}: {
  visit: Visit;
  number: number;
  showBackground: boolean;
  focus: string | null;
}) {
  const summary = summarizeVisit(visit, isBackground);
  const ending = ENDING_TEXT[summary.ending];
  const steps = showBackground ? visit.steps : visit.steps.filter((s) => !isBackground(s));
  const chips = [
    `${summary.views} 頁`,
    `${summary.actions} 個操作`,
    summary.blocks > 0 && `被擋住 ${summary.blocks} 次`,
    summary.errors > 0 && `錯誤 ${summary.errors} 次`,
    summary.feedback > 0 && `回報 ${summary.feedback} 則`,
  ].filter(Boolean);

  return (
    <li className="rounded-md border border-border bg-card">
      <div className="border-b border-border bg-surface px-4 py-3">
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-base font-semibold tabular-nums text-primary">
            第 {number} 次・{clockShort(visit.start)} – {clockShort(visit.end)}
          </span>
          <span className="text-sm text-muted-foreground">
            {summary.durationMs >= 60_000 ? `約 ${dwellText(summary.durationMs)}` : "不到 1 分鐘"}
            {summary.device && `・${summary.device}`}
          </span>
        </p>
        <p className="mt-1 text-sm text-foreground">{chips.join("・")}</p>
      </div>

      <ol className="divide-y divide-border/60">
        {steps.map((step, i) => {
          const prev = steps[i - 1];
          const gap = prev ? new Date(step.at).getTime() - new Date(prev.at).getTime() : 0;
          return (
            <li key={step.key}>
              {gap >= DWELL_NOTE_MS && (
                <p className="bg-background/60 px-4 py-1 text-center text-xs text-muted-foreground">
                  停了約 {dwellText(gap)}
                </p>
              )}
              <StepRow step={step} focus={focus} />
            </li>
          );
        })}
      </ol>

      <div className="border-t border-border bg-surface px-4 py-3 text-sm">
        <span className="font-semibold text-primary">停在：</span>
        {summary.lastStop ? (
          <>
            {routeLabel(summary.lastStop.route)}
            <span className="ml-2 tabular-nums text-muted-foreground">{clockShort(summary.lastStop.at)}</span>
          </>
        ) : (
          "（不知道在哪一頁）"
        )}
        {ending && <span className={`ml-3 rounded-full px-2.5 py-0.5 text-xs ${ending.cls}`}>{ending.text}</span>}
      </div>
    </li>
  );
}

const TAG_CLS = "inline-block shrink-0 rounded-full px-2 py-0.5 text-xs";

function StepRow({ step, focus }: { step: Step; focus: string | null }) {
  const m = step.main;
  const focused = m.type === "feedback" && focus === m.id;

  let body: React.ReactNode;
  let right: React.ReactNode = null;

  if (m.type === "request") {
    const failed = m.status === "error";
    right = (
      <span className={`shrink-0 text-xs tabular-nums ${m.durationMs >= 2000 ? "font-semibold text-warning-strong" : "text-muted-foreground"}`}>
        {formatMs(m.durationMs)}
      </span>
    );
    body =
      m.kind === "action" ? (
        <>
          <span className={`${TAG_CLS} bg-primary text-primary-foreground`}>操作</span>
          <span className="font-medium text-foreground">{actionLabel(m.actionName)}</span>
          <span className="text-sm text-muted-foreground">在「{routeLabel(m.route)}」</span>
          {failed && <span className={`${TAG_CLS} bg-danger-soft text-destructive`}>出錯</span>}
        </>
      ) : (
        <>
          <span className={`${TAG_CLS} border border-border text-muted-foreground`}>
            {m.kind === "page" ? "開頁面" : "換頁"}
          </span>
          <span className="text-foreground">{routeLabel(m.route)}</span>
          {m.path && m.path !== m.route && <span className="break-all font-mono text-xs text-muted-foreground">{m.path}</span>}
          {failed && <span className={`${TAG_CLS} bg-danger-soft text-destructive`}>出錯</span>}
        </>
      );
  } else if (m.type === "block") {
    body = (
      <>
        <span className={`${TAG_CLS} bg-warning-soft text-warning-strong`}>
          {m.kind === "action" ? "操作沒成功" : m.level === "warning" ? "跳出警告" : "跳出錯誤提示"}
        </span>
        <span className="break-words font-medium text-warning-strong">{m.message}</span>
        <span className="text-sm text-muted-foreground">
          {m.actionName && <>{actionLabel(m.actionName)}・</>}
          {m.route && <>在「{routeLabel(m.route)}」</>}
        </span>
      </>
    );
  } else if (m.type === "error") {
    body = (
      <>
        <span className={`${TAG_CLS} bg-danger-soft text-destructive`}>
          程式錯誤{m.source === "client" ? "（瀏覽器）" : m.source === "db" ? "（資料庫）" : ""}
        </span>
        <span className="break-words font-medium text-danger-strong">{m.message}</span>
        <span className="text-sm text-muted-foreground">{m.route && <>在「{routeLabel(m.route)}」</>}</span>
      </>
    );
  } else {
    body = (
      <>
        <span className={`${TAG_CLS} bg-info-soft text-primary`}>
          問題回報・{FEEDBACK_KIND_LABEL[m.kind as FeedbackKind] ?? m.kind}
        </span>
        <span className="w-full whitespace-pre-wrap break-words text-foreground">{m.message}</span>
        <span className="text-sm text-muted-foreground">
          {m.route && <>在「{routeLabel(m.route)}」</>}
          {m.viewport && <>・畫面 {m.viewport}</>}・{FEEDBACK_STATUS_LABEL[m.status as FeedbackStatus] ?? m.status}
        </span>
      </>
    );
  }

  return (
    <div
      id={m.type === "feedback" ? `fb-${m.id}` : undefined}
      className={`flex scroll-mt-24 gap-3 px-4 py-2.5 ${focused ? "bg-info-soft outline outline-2 -outline-offset-2 outline-primary" : ""}`}
    >
      <span className="w-[4.5rem] shrink-0 pt-0.5 text-sm tabular-nums text-muted-foreground">{clock(step.at)}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">{body}</div>
        {step.attached.map((a) => (
          <p
            key={`${a.type}-${a.id}`}
            className={`mt-1.5 rounded-md px-3 py-1.5 text-sm ${
              a.type === "block" ? "bg-warning-soft text-warning-strong" : "bg-danger-soft text-danger-strong"
            }`}
          >
            <span className="font-semibold">
              {a.type === "block" ? (a.kind === "action" ? "沒成功：" : "跳出提示：") : "程式錯誤："}
            </span>
            <span className="break-words">{a.message}</span>
            {a.type === "block" && a.kind === "action" && !a.shown && (
              <span className="ml-2 text-xs opacity-75">（沒有跳出提示，訊息可能顯示在表單裡）</span>
            )}
          </p>
        ))}
      </div>
      {right}
    </div>
  );
}
