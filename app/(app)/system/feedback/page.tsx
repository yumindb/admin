import Link from "next/link";
import { requireSystemAdmin } from "@/lib/monitor/access";
import { FootprintNotReadyError, loadFeedback, loadPeople } from "@/lib/monitor/queries";
import { routeLabel } from "@/lib/monitor/labels";
import {
  FEEDBACK_KIND_LABEL,
  FEEDBACK_STATUSES,
  FEEDBACK_STATUS_LABEL,
  feedbackEnabled,
  type FeedbackKind,
  type FeedbackStatus,
} from "@/lib/monitor/feedback";
import { taipeiDayOf } from "@/lib/monitor/timeline";
import { deviceLabel } from "@/lib/monitor/shared";
import { formatTW } from "@/lib/datetime";
import { NextStepHint } from "@/components/next-step-hint";
import { EmptyNote, MonitorHeader, NotReadyNotice, Pill, hrefWith, personText, roleText } from "../monitor-ui";
import { StatusControl } from "./status-control";
import { links } from "@/lib/links";

export const dynamic = "force-dynamic";

/**
 * /system/feedback — 問題回報清單:試用的人從畫面右側「回報問題」送出的內容,新的在最上面。
 * 每則可以改狀態(新 / 已看 / 已處理),並跳到那個人當時的使用足跡。
 * 資料:feedback_reports(migration-2.47)。只有系統管理者看得到。
 */

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const SUBTITLE = "試用的人從畫面右側「回報問題」送出的內容 — 可以跳到他當時的使用足跡對照";

const KIND_CLS: Record<string, string> = {
  stuck: "bg-warning-soft text-warning-strong",
  confused: "bg-info-soft text-primary",
  wrong_data: "bg-danger-soft text-destructive",
  idea: "bg-background text-foreground",
};

export default async function FeedbackPage({ searchParams }: { searchParams: SearchParams }) {
  await requireSystemAdmin();
  const sp = await searchParams;
  const status = (FEEDBACK_STATUSES as readonly string[]).includes(String(sp.status)) ? String(sp.status) : null;

  let loaded;
  try {
    loaded = await Promise.all([loadFeedback(status), loadPeople()]);
  } catch (e) {
    if (e instanceof FootprintNotReadyError) {
      return (
        <div className="mx-auto max-w-4xl">
          <MonitorHeader active="feedback" subtitle={SUBTITLE} />
          <NotReadyNotice migration="2.47" />
        </div>
      );
    }
    throw e;
  }
  const [{ rows, counts }, people] = loaded;
  const total = counts.new + counts.seen + counts.done;

  return (
    <div className="mx-auto max-w-4xl">
      <MonitorHeader active="feedback" subtitle={SUBTITLE} />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Pill href={hrefWith("/system/feedback", sp, { status: null })} active={!status}>
          全部（{total}）
        </Pill>
        {FEEDBACK_STATUSES.map((s) => (
          <Pill key={s} href={hrefWith("/system/feedback", sp, { status: s })} active={status === s}>
            {FEEDBACK_STATUS_LABEL[s]}（{counts[s] ?? 0}）
          </Pill>
        ))}
      </div>

      {!feedbackEnabled() && (
        <NextStepHint tone="muted" className="mb-5">
          「回報問題」的按鈕只在測試站出現，這裡（不是測試站）不會有新的回報進來。
        </NextStepHint>
      )}

      {rows.length === 0 ? (
        <EmptyNote>
          {total === 0 ? "還沒有人送過問題回報。" : `沒有「${FEEDBACK_STATUS_LABEL[status as FeedbackStatus]}」的回報。`}
        </EmptyNote>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => {
            const person = r.user_id ? people.get(r.user_id) : undefined;
            const rowStatus = (FEEDBACK_STATUSES as readonly string[]).includes(r.status)
              ? (r.status as FeedbackStatus)
              : "new";
            return (
              <li
                key={r.id}
                className={`rounded-md border bg-card p-4 ${rowStatus === "new" ? "border-accent" : "border-border"}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2.5 py-0.5 text-sm ${KIND_CLS[r.kind] ?? KIND_CLS.idea}`}>
                        {FEEDBACK_KIND_LABEL[r.kind as FeedbackKind] ?? r.kind}
                      </span>
                      <span className="font-medium text-foreground">{personText(person, r.user_id)}</span>
                      <span className="text-sm text-muted-foreground">{roleText(r.role ?? person?.role)}</span>
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      <span className="tabular-nums">
                        {formatTW(r.created_at, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })}
                      </span>
                      {r.route && <>・在「{routeLabel(r.route)}」</>}
                      ・{r.device ?? deviceLabel(r.user_agent)}
                      {r.viewport && <>・畫面 {r.viewport}</>}
                    </p>
                  </div>
                  <StatusControl id={r.id} status={rowStatus} />
                </div>

                <p className="mt-3 whitespace-pre-wrap break-words text-base leading-relaxed text-foreground">{r.message}</p>

                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  {r.user_id && (
                    <Link
                      href={`${links.timeline(r.user_id)}?days=90&day=${taipeiDayOf(r.created_at)}&at=${r.id}#fb-${r.id}`}
                      className="text-primary underline-offset-4 hover:underline"
                    >
                      看他當時的使用足跡 →
                    </Link>
                  )}
                  {r.path && <span className="break-all font-mono text-xs text-muted-foreground">{r.path}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
