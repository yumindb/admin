import { redirect } from "next/navigation";
import { ModuleCard } from "@/components/module-card";
import { NextStepHint } from "@/components/next-step-hint";
import { NavCountBadge } from "@/components/nav-counts";
import { tryGetActor } from "@/lib/auth/require-role";
import { todayLocalDate } from "@/lib/daily-log";
import { splitDelegations } from "@/lib/leave-proxy";
import { loadMyDelegations } from "@/lib/logs/proxy";
import { buildModuleCards, type ModuleCardModel } from "@/lib/module-cards";
import { moduleIcon } from "@/lib/module-icons";
import { ALL_MODULES_TITLE, permDef, usesTileHome } from "@/lib/modules";
import { isSystemAdmin } from "@/lib/monitor/access";
import { getPerms } from "@/lib/perms/server";
import { loadPunchEnabled } from "@/lib/attendance/settings";
import { TileHome } from "./tile-home";

/**
 * 全部功能(2026-12-08)— 功能清單(lib/modules.ts)畫成一張張卡片:
 * 這個人可以用的依分區排,沒開通的收在最下面(鎖頭、不能點)。
 *
 * 登入的人都看得到;每個人看到的卡片由自己的有效權限決定(lib/module-cards.ts)。
 * 現場人員、工地主任看到的是大圖示版(tile-home.tsx)— 他們登入後的首頁。
 *
 * **不要加 generateMetadata 去查登入的人**:每一頁都有連到這裡的連結,瀏覽器預先載入時會跑 metadata
 * (不受 loading 邊界擋),等於每開一頁就多查一次、使用足跡多記一筆「首頁」。
 *
 * 卡片版**不多查資料庫**:
 *   - 有效權限、請假代理:layout 本來就查,這裡是同一個 request 的 cache 命中
 *   - 待辦數字:layout 算好的那三個,經 <NavCountsProvider> 傳下來(<NavCountBadge>)
 */
export default async function AllModulesPage({ searchParams }: { searchParams: Promise<{ no?: string }> }) {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");

  // 打了沒有開給他的網址會帶著 ?no=<權限> 回到這裡(lib/perms/page.ts)
  const { no } = await searchParams;
  const blocked = permDef(no ?? "")?.label;
  const notice = blocked ? (
    <NextStepHint tone="warning" className="mb-5">
      「{blocked}」沒有開給你的帳號，需要的話請跟核定人說。
    </NextStepHint>
  ) : null;

  const [perms, delegations, punchOn] = await Promise.all([
    getPerms(actor),
    actor.role === "field_assistant" ? loadMyDelegations(actor.id) : Promise.resolve([]),
    loadPunchEnabled(),
  ]);
  const proxyActive = splitDelegations(delegations, todayLocalDate()).active.length > 0;

  const cards = buildModuleCards({
    role: actor.role,
    perms,
    systemAdmin: isSystemAdmin(actor),
    proxyActive,
    punchOn,
  });
  if (usesTileHome(actor.role)) {
    return (
      <>
        {notice && <div className="mx-auto max-w-3xl">{notice}</div>}
        <TileHome actor={actor} cards={cards} delegations={delegations} punchOn={punchOn} />
      </>
    );
  }
  const { groups, locked, openCount } = cards;

  return (
    <div className="mx-auto max-w-7xl">
      {notice}
      <header className="mb-8 md:mb-10">
        <span aria-hidden className="block h-0.5 w-10 bg-copper" />
        <h1 className="mt-4 font-serif text-3xl font-bold text-primary md:text-4xl">
          {ALL_MODULES_TITLE}
        </h1>
        <p className="mt-2.5 max-w-3xl text-base leading-relaxed text-muted-foreground">
          {openCount > 0
            ? `你的帳號現在可以用 ${openCount} 個功能。點卡片就進去；卡片下面的小按鈕直接到裡面的那一頁。`
            : "你的帳號現在還沒有開通任何功能，請跟辦公室說一聲。"}
        </p>
      </header>

      <div className="space-y-10">
        {groups.map((group) => (
          <section key={group.zone} aria-labelledby={`zone-${group.zone}`}>
            <ZoneHeading id={`zone-${group.zone}`} count={group.cards.length}>
              {group.label}
            </ZoneHeading>
            <div className="space-y-6">
              {bySubgroup(group.cards).map(({ label, cards }) => (
                <div key={label ?? ""}>
                  {label && <h3 className="mb-2.5 text-sm font-semibold text-accent!">{label}</h3>}
                  <ul className={GRID}>
                    {cards.map((card) => (
                      <li key={card.key}>
                        <Card card={card} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>
        ))}

        {locked.length > 0 && (
          <section aria-labelledby="zone-locked">
            <ZoneHeading id="zone-locked" count={locked.length}>
              還沒開通
            </ZoneHeading>
            <p className="-mt-1 mb-4 text-sm text-muted-foreground">
              下面這些系統裡有，但目前沒有開給你的帳號，所以點不進去。
            </p>
            <ul className={GRID}>
              {locked.map((card) => (
                <li key={card.key}>
                  <Card card={card} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

const GRID = "grid grid-cols-1 gap-3 md:grid-cols-2 md:gap-4 xl:grid-cols-3";

/** 分區裡再分組(人事:出勤、每月薪資、人員與設定 — 跟左側選單一樣);沒分組的整區一組 */
function bySubgroup(cards: ModuleCardModel[]) {
  const out: { label?: string; cards: ModuleCardModel[] }[] = [];
  for (const card of cards) {
    const last = out[out.length - 1];
    if (last && last.label === card.group) last.cards.push(card);
    else out.push({ label: card.group, cards: [card] });
  }
  return out;
}

function ZoneHeading({
  id,
  count,
  children,
}: {
  id: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-4 flex items-center gap-3">
      <h2 id={id} className="text-base font-semibold tracking-[0.18em] text-primary">
        {children}
      </h2>
      <span className="text-sm tabular-nums text-muted-foreground">{count}</span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  );
}

function Card({ card }: { card: ModuleCardModel }) {
  return (
    <ModuleCard
      moduleKey={card.key}
      title={card.title}
      desc={card.desc}
      icon={moduleIcon(card.icon)}
      href={card.href}
      locked={card.locked}
      links={card.links}
      moreLinks={card.moreLinks}
      badge={
        card.badge ? <NavCountBadge source={card.badge.source} label={card.badge.label} /> : undefined
      }
    />
  );
}
