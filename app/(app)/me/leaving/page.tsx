import Link from "next/link";
import { todayLocalDate } from "@/lib/daily-log";
import { loadMyLeaving } from "@/lib/leaving/data";
import { LEAVING_RULE, LEAVING_UNITS, handoverDone, type Leaving } from "@/lib/leaving/types";
import { requirePage } from "@/lib/perms/page";
import { Empty, dayText } from "../../requests/ui";
import { LeavingForm } from "./leaving-form";

export const dynamic = "force-dynamic";

/** 本人的離職申請。這裡不出現金額、天數規定(業主定的規則) */
export default async function MyLeavingPage() {
  const { actor } = await requirePage("/me/leaving");
  const { leaving, listed, missing } = await loadMyLeaving(actor.id);
  const open = leaving?.status === "open" ? leaving : null;
  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href="/me" className="hover:text-accent">
          我的資料
        </Link>
        <span className="mx-1.5">／</span>
        <span>離職申請</span>
      </nav>
      <h1 className="text-2xl font-semibold text-primary md:text-3xl">離職申請</h1>
      <p className="mb-5 mt-1.5 text-base text-muted-foreground">{LEAVING_RULE}</p>
      {missing ? (
        <Empty title="離職申請還沒啟用" text="資料庫更新後就可以用" />
      ) : !listed ? (
        <Empty title="你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上" />
      ) : open ? (
        <Mine leaving={open} />
      ) : (
        <LeavingForm accountId={actor.id} today={todayLocalDate()} />
      )}
    </div>
  );
}

function Mine({ leaving: l }: { leaving: Leaving }) {
  const units = LEAVING_UNITS.filter((u) => l.hand[u]?.items);
  return (
    <div className="max-w-xl space-y-6">
      <dl className="divide-y divide-divider rounded-lg border border-border border-l-4 border-l-warning bg-card">
        <Row label="最後上班日">
          <span className="text-xl font-semibold tabular-nums text-primary">{dayText(l.last_on)}</span>
        </Row>
        <Row label="提出日期">{dayText(l.applied_on)}</Row>
        <Row label="原因">{l.reason}</Row>
        {l.note && <Row label="說明">{l.note}</Row>}
      </dl>
      <section>
        <h2 className="mb-3 text-lg font-semibold text-primary">要移交的東西</h2>
        {units.length === 0 ? (
          <Empty title="辦公室還沒列出來" />
        ) : (
          <ul className="divide-y divide-divider rounded-lg border border-border bg-card">
            {units.map((u) => {
              const h = l.hand[u]!;
              return (
                <li key={u} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-sm text-muted-foreground">{u}</span>
                    <span className={`shrink-0 text-sm ${handoverDone(h) ? "text-success" : "text-warning-strong"}`}>
                      {handoverDone(h) ? "已移交" : "還沒移交"}
                    </span>
                  </div>
                  <p className="mt-0.5 whitespace-pre-line break-words text-base text-foreground">{h.items}</p>
                  {h.receiver && <p className="text-sm text-muted-foreground">交給 {h.receiver}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <p className="text-sm text-muted-foreground">要改日期或不離職了，請找辦公室。</p>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-4 px-4 py-3">
      <dt className="w-20 shrink-0 text-sm leading-6 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 whitespace-pre-line break-words text-base text-foreground">{children}</dd>
    </div>
  );
}
