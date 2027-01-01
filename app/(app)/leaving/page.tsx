import Link from "next/link";
import { redirect } from "next/navigation";
import { todayLocalDate } from "@/lib/daily-log";
import { canHandleLeaving } from "@/lib/leaving/access";
import { loadAllLeavings, loadAwolPeople, loadLeavingsByIds, loadNoShowPeople, loadWaitingLeavingIds } from "@/lib/leaving/data";
import { closeDueLeavings } from "@/lib/leaving/settle";
import { requirePage } from "@/lib/perms/page";
import { Empty } from "../requests/ui";
import { AwolCard, NoShowCard } from "./awol-card";
import { LeavingCards, hasLeftovers } from "./ui";

export const dynamic = "force-dynamic";

/** 離職:等我簽收、交接中、已離職;曠職的人在另一個分頁 */
export default async function LeavingPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { actor } = await requirePage("/leaving");
  const handles = await canHandleLeaving(actor);
  const awolView = (await searchParams).view === "awol";
  if (awolView && !handles) redirect("/leaving");
  if (handles) await closeDueLeavings(); // 最後上班日過了的先結清,清單才是現在的
  const today = todayLocalDate();
  const [awol, noShows] = handles ? await Promise.all([loadAwolPeople(undefined, today), loadNoShowPeople(undefined, today)]) : [[], []];
  const due = awol.filter((p) => p.hit).length + noShows.length;
  const tabs = [
    { key: "leaving", label: "離職", href: "/leaving", count: 0 },
    { key: "awol", label: "曠職", href: "/leaving?view=awol", count: due },
  ];

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">離職</h1>
        {handles && (
          <Link
            href="/leaving/new"
            className="inline-flex h-11 items-center rounded-md border border-border bg-card px-5 text-sm text-primary hover:border-copper"
          >
            登記紙本離職單
          </Link>
        )}
      </div>
      {handles && (
        <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-border" aria-label="離職的分頁">
          {tabs.map((t) => {
            const on = (t.key === "awol") === awolView;
            return (
              <Link
                key={t.key}
                href={t.href}
                aria-current={on ? "page" : undefined}
                className={`inline-flex min-h-11 items-center gap-2 whitespace-nowrap border-b-2 px-4 text-sm ${
                  on ? "border-accent font-semibold text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {t.label}
                {t.count > 0 && (
                  <span
                    aria-label={`${t.count} 人要處理`}
                    className="inline-flex min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-xs font-semibold tabular-nums text-white"
                  >
                    {t.count}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
      )}
      {awolView ? (
        awol.length + noShows.length === 0 ? (
          <Empty title="近 30 天沒有人曠職" />
        ) : (
          <div className="space-y-8">
            {noShows.length > 0 && (
              <section>
                <h2 className="mb-3 text-lg font-semibold text-primary">沒來、也沒請假，先聯絡本人</h2>
                <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {noShows.map((p) => (
                    <li key={p.id}>
                      <NoShowCard person={p} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {awol.length > 0 && (
              <section>
                {noShows.length > 0 && <h2 className="mb-3 text-lg font-semibold text-primary">已經記成曠職</h2>}
                <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {awol.map((p) => (
                    <li key={p.id}>
                      <AwolCard person={p} today={today} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )
      ) : (
        <LeavingLists userId={actor.id} handles={handles} />
      )}
    </div>
  );
}

async function LeavingLists({ userId, handles }: { userId: string; handles: boolean }) {
  const [waiting, all] = await Promise.all([
    loadWaitingLeavingIds(userId).then(loadLeavingsByIds),
    handles ? loadAllLeavings() : { list: [], missing: false },
  ]);
  if (all.missing) return <Empty title="離職還沒啟用" text="資料庫更新後就可以用" />;
  const mine = new Set(waiting.map((l) => l.id));
  const rest = all.list.filter((l) => !mine.has(l.id));
  const groups = [
    { title: "待我簽收", list: waiting, highlight: true },
    { title: "交接中", list: rest.filter((l) => l.status === "open") },
    { title: "已離職，還有事沒辦完", list: rest.filter(hasLeftovers) },
  ].filter((g) => g.list.length > 0);
  const ended = rest.filter((l) => l.status !== "open" && !hasLeftovers(l));
  if (groups.length === 0 && ended.length === 0) {
    return <Empty title={handles ? "目前沒有人辦離職" : "目前沒有等你簽收的離職單"} />;
  }
  return (
    <div className="space-y-9">
      {groups.map((g) => (
        <section key={g.title}>
          <h2 className="mb-3 text-lg font-semibold text-primary">
            {g.title}
            <span className="ml-2 text-sm font-normal tabular-nums text-muted-foreground">{g.list.length} 張</span>
          </h2>
          <LeavingCards list={g.list} highlight={g.highlight} />
        </section>
      ))}
      {ended.length > 0 && (
        <details open={groups.length === 0}>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm text-muted-foreground hover:text-foreground">
            已結束的 {ended.length} 張
          </summary>
          <div className="mt-2">
            <LeavingCards list={ended} />
          </div>
        </details>
      )}
    </div>
  );
}
