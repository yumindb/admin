import Link from "next/link";
import { notFound } from "next/navigation";
import { groupEvents, moduleTitle, summarizeGroup } from "@/lib/admin/activity";
import { loadActivity } from "@/lib/admin/activity-query";
import { formatTW } from "@/lib/datetime";
import { MODULES } from "@/lib/modules";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { hasPerm } from "@/lib/perms/server";
import { AdminHeader, requireAdminConsole } from "../admin-ui";
import { FilterBar } from "./filter-bar";
import { PAGE_STEP, activityQuery, parseActivityParams } from "./params";

export const dynamic = "force-dynamic";

/**
 * /admin/activity — 網站動態:大家在網站上做了什麼,新的在最上面。只有系統管理者名單看得到。
 * 資料怎麼合在一起見 lib/admin/activity.ts;操作保留 90 天,資料異動的內容保留一年。
 */
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const LINES_SHOWN = 3;
const COLS = "lg:grid-cols-[6.5rem_7rem_7rem_minmax(0,1.1fr)_minmax(0,1.3fr)]";

export default async function ActivityPage({ searchParams }: { searchParams: SearchParams }) {
  const { actor, systemAdmin } = await requireAdminConsole();
  if (!systemAdmin) notFound();
  const params = parseActivityParams(await searchParams);
  const data = await loadActivity({ ...params, seesMoney: await hasPerm(actor, "payroll.money") });
  const groups = groupEvents(data.events);
  const shown = groups.slice(0, params.limit);
  const more = new URLSearchParams({ ...activityQuery(params), limit: String(params.limit + PAGE_STEP) });

  const people = [...data.people]
    .map(([id, p]) => ({ id, name: p.isActive ? p.name : `${p.name}（已停用）`, active: p.isActive }))
    .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, "zh-TW"))
    .map(({ id, name }) => ({ id, name }));

  return (
    <div className="mx-auto max-w-6xl">
      <AdminHeader active="activity" systemAdmin={systemAdmin} />
      <FilterBar
        key={params.q}
        params={params}
        modules={MODULES.map((m) => ({ key: m.key, title: m.title }))}
        people={people}
        count={`${data.events.length.toLocaleString("zh-TW")} 筆`}
      />
      {data.truncated && (
        <p className="mb-3 rounded-md border border-l-4 border-border border-l-warning bg-card px-4 py-2.5 text-sm">
          這段期間的紀錄太多，只讀到最近的一部分。縮短期間可以看完整。
        </p>
      )}
      {shown.length === 0 ? (
        <p className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
          這個條件下沒有紀錄。
        </p>
      ) : (
        <div className="overflow-hidden rounded-md border border-border bg-card">
          <div
            className={`hidden gap-4 border-b border-border bg-surface px-4 py-2.5 text-sm text-muted-foreground lg:grid ${COLS}`}
          >
            <span>時間</span>
            <span>誰</span>
            <span>功能</span>
            <span>動作／對象</span>
            <span>內容</span>
          </div>
          <ul className="divide-y divide-divider">
            {shown.map((g) => {
              const e = g.head;
              const s = summarizeGroup(g, data.nameOf);
              const first = s.targets[0];
              const role = e.userId ? data.people.get(e.userId)?.role : undefined;
              return (
                <li
                  key={e.id}
                  className={`grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 px-4 py-3 text-sm lg:gap-x-4 ${COLS}`}
                >
                  <span className="whitespace-nowrap tabular-nums text-muted-foreground">
                    {formatTW(e.at, {
                      month: "numeric",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    })}
                  </span>
                  <span className="min-w-0">
                    <span className={e.userId ? "font-medium text-primary" : "text-muted-foreground"}>
                      {data.whoOf(e)}
                    </span>
                    {role && (
                      <span className="ml-2 text-xs text-muted-foreground lg:ml-0 lg:block">
                        {ROLE_LABEL[role] ?? role}
                      </span>
                    )}
                  </span>
                  <span className="hidden text-muted-foreground lg:block">{moduleTitle(e.module)}</span>
                  <span className="col-span-2 min-w-0 break-words lg:col-span-1">
                    <span className="block text-foreground">
                      {s.actions.map((a) => (a.n > 1 ? `${a.text} ×${a.n}` : a.text)).join("、")}
                      {s.moreActions > 0 && ` 等 ${s.actions.length + s.moreActions} 種`}
                    </span>
                    {first && (
                      <span className="block text-muted-foreground">
                        {first.path && data.hasTarget(first.path) ? (
                          <Link href={first.path} className="underline-offset-4 hover:text-accent hover:underline">
                            {first.text}
                          </Link>
                        ) : (
                          first.text
                        )}
                        {s.targets.length > 1 && ` 等 ${s.targets.length} 項`}
                      </span>
                    )}
                  </span>
                  <div className="col-span-2 min-w-0 break-words lg:col-span-1">
                    {s.problems.map((p) => (
                      <p key={p} className="text-destructive">
                        沒成功：{p}
                      </p>
                    ))}
                    {s.lines.slice(0, LINES_SHOWN).map((l) => (
                      <p key={l}>{l}</p>
                    ))}
                    {s.lines.length > LINES_SHOWN && (
                      <details>
                        <summary className="cursor-pointer py-1 text-accent">
                          展開其餘 {s.lines.length - LINES_SHOWN} 行
                        </summary>
                        {s.lines.slice(LINES_SHOWN).map((l) => (
                          <p key={l}>{l}</p>
                        ))}
                      </details>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {groups.length > shown.length && (
        <div className="mt-4 text-center">
          <Link
            href={`/admin/activity?${more}`}
            scroll={false}
            className="inline-flex min-h-11 items-center rounded-md border border-border bg-card px-6 text-sm text-primary hover:bg-surface-hover"
          >
            看更早的
          </Link>
        </div>
      )}
    </div>
  );
}
