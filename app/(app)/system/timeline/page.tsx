import Link from "next/link";
import { requireSystemAdmin } from "@/lib/monitor/access";
import {
  FootprintNotReadyError,
  MonitorNotReadyError,
  loadBlockGroups,
  loadPeople,
  loadPeopleActivity,
} from "@/lib/monitor/queries";
import { actionLabel, routeLabel } from "@/lib/monitor/labels";
import { formatTW } from "@/lib/datetime";
import { NextStepHint } from "@/components/next-step-hint";
import {
  DayPills,
  EmptyNote,
  MonitorHeader,
  NotReadyNotice,
  Section,
  StatTile,
  formatCount,
  hrefWith,
  parseDays,
  personText,
  roleText,
} from "../monitor-ui";
import { links } from "@/lib/links";

export const dynamic = "force-dynamic";

/**
 * /system/timeline — 使用足跡:這段期間誰用過、最後停在哪、被擋住幾次;點名字看他一步一步做了什麼。
 * 資料:request_logs / error_logs(migration-2.39)+ blocked_messages / feedback_reports(migration-2.47)。
 * 只有系統管理者看得到(SYSTEM_ADMIN_USERNAMES)。
 */

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const SUBTITLE = "每個人怎麼用、用到哪裡、卡在哪裡 — 點名字看他一步一步做了什麼";

const when = (iso: string) =>
  iso ? formatTW(iso, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";

/** 數字欄:0 顯示「—」,有數字且值得注意的上色 */
function Count({ n, tone }: { n: number; tone?: "amber" | "red" | "navy" }) {
  if (n === 0) return <span className="text-muted-foreground">—</span>;
  const cls =
    tone === "amber"
      ? "font-semibold text-warning-strong"
      : tone === "red"
        ? "font-semibold text-destructive"
        : tone === "navy"
          ? "font-semibold text-primary"
          : "";
  return <span className={cls}>{formatCount(n)}</span>;
}

export default async function TimelinePage({ searchParams }: { searchParams: SearchParams }) {
  await requireSystemAdmin();
  const sp = await searchParams;
  const days = parseDays(sp);

  let loaded;
  try {
    loaded = await Promise.all([loadPeopleActivity(days), loadBlockGroups(days), loadPeople()]);
  } catch (e) {
    if (e instanceof MonitorNotReadyError || e instanceof FootprintNotReadyError) {
      return (
        <div className="mx-auto max-w-6xl">
          <MonitorHeader active="timeline" subtitle={SUBTITLE} />
          <NotReadyNotice migration={e instanceof FootprintNotReadyError ? "2.47" : "2.39"} />
        </div>
      );
    }
    throw e;
  }
  const [activity, blockGroups, people] = loaded;

  const totalBlocks = activity.reduce((n, a) => n + a.blocks, 0);
  const totalErrors = activity.reduce((n, a) => n + a.errors, 0);
  const totalFeedback = activity.reduce((n, a) => n + a.feedback, 0);
  const newFeedback = activity.reduce((n, a) => n + a.feedback_new, 0);

  return (
    <div className="mx-auto max-w-6xl">
      <MonitorHeader active="timeline" subtitle={SUBTITLE} />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <DayPills basePath="/system/timeline" sp={sp} days={days} />
      </div>

      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label="有使用的人" value={formatCount(activity.length)} />
        <StatTile label="被擋住的訊息" value={formatCount(totalBlocks)} hint="跳出錯誤提示、操作沒成功" />
        <StatTile label="程式錯誤" value={formatCount(totalErrors)} hint="細節在「錯誤紀錄」" />
        <StatTile
          label="問題回報"
          value={formatCount(totalFeedback)}
          hint={newFeedback > 0 ? `其中 ${newFeedback} 則還沒看` : undefined}
        />
      </div>

      <NextStepHint className="mb-8">
        先看「被擋住」「回報」有數字的人，點名字進去，會看到他每一次來做了哪些步驟、最後停在哪一頁。
      </NextStepHint>

      <Section title="這段期間有使用的人" description="最近出現的排最上面">
        {activity.length === 0 ? (
          <EmptyNote>這段期間還沒有人使用。</EmptyNote>
        ) : (
          <div className="overflow-x-auto rounded-md border border-border bg-card">
            <table className="w-full min-w-[820px] text-sm">
              <thead>
                <tr className="border-b border-border bg-background text-left text-muted-foreground">
                  <th className="px-4 py-3 font-medium">姓名</th>
                  <th className="px-4 py-3 font-medium">最後出現</th>
                  <th className="px-4 py-3 font-medium">最後停在</th>
                  <th className="px-4 py-3 text-right font-medium">頁面</th>
                  <th className="px-4 py-3 text-right font-medium">操作</th>
                  <th className="px-4 py-3 text-right font-medium">被擋住</th>
                  <th className="px-4 py-3 text-right font-medium">錯誤</th>
                  <th className="px-4 py-3 text-right font-medium">回報</th>
                </tr>
              </thead>
              <tbody>
                {activity.map((a) => {
                  const person = people.get(a.user_id);
                  return (
                    <tr key={a.user_id} className="border-b border-border/60 last:border-0 hover:bg-surface">
                      <td className="px-4 py-2.5">
                        <Link
                          href={hrefWith(links.timeline(a.user_id), {}, { days: String(days) })}
                          className="font-medium text-primary underline-offset-4 hover:underline"
                        >
                          {personText(person, a.user_id)}
                        </Link>
                        <div className="text-xs text-muted-foreground">
                          {roleText(person?.role)}
                          {person?.username && <span className="ml-2 font-mono">{person.username}</span>}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
                        {when(a.last_at)}
                        {a.last_device && <div className="text-xs text-muted-foreground">{a.last_device}</div>}
                      </td>
                      <td className="px-4 py-2.5">{a.last_route ? routeLabel(a.last_route) : "—"}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        <Count n={a.views} />
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        <Count n={a.actions} />
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        <Count n={a.blocks} tone="amber" />
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        <Count n={a.errors} tone="red" />
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        <Count n={a.feedback} tone="navy" />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section
        title="最常擋住人的訊息"
        description="同一句話歸成一組。次數多、人數也多的，通常是畫面沒說清楚，或流程本身不順"
      >
        {blockGroups.length === 0 ? (
          <EmptyNote>這段期間沒有人被擋住。</EmptyNote>
        ) : (
          <ul className="space-y-2">
            {blockGroups.map((g) => (
              <li key={g.fingerprint} className="rounded-md border border-border bg-card px-4 py-3">
                <p className="break-words font-medium text-foreground">
                  {g.level === "warning" && (
                    <span className="mr-2 rounded-full bg-warning-soft px-2 py-0.5 text-xs font-normal text-warning-strong">
                      警告
                    </span>
                  )}
                  {g.message}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {formatCount(g.occurrences)} 次・{g.users} 人・最近 {when(g.last_at)}
                  {g.route && <>・多半在「{routeLabel(g.route)}」</>}
                  {g.action_name && <>・{actionLabel(g.action_name)}</>}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
