"use client";

import { Fragment } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight, Sparkles } from "lucide-react";
import { locate, type NavPage, type NavZone } from "@/lib/nav-locate";
import { PageTabLinks, usePageTabs } from "@/components/page-tabs";

/**
 * 桌機導覽(2026-12-10 改版:兩層)。內容由 lib/nav.ts 的 buildNav() 算好傳進來。
 *
 *   <DesktopNav>  — 放在深藍的頂部列裡。只放分區(現場、工務、人事…);點分區到那一區的第一頁。
 *                   頁數少的人(flat)不分層,這裡直接攤成一排頁,分區之間隔一條細線。
 *   <ZoneSubNav>  — 頂部列下面的白色那一條:列出「目前這一區」的頁。
 *                   人不在任何一區裡(全部功能、消息、我的帳號)或 flat 時不出現。
 *
 * 「現在在哪一頁」= 所有頁裡網址最貼近目前路徑的那一個(/payroll/attendance 亮「出勤登記」
 * 不亮「薪資」;/cases/123 亮「案件總覽」)。兩個元件用同一支 locate()。
 *
 * 只有一頁的分區(standalone,目前是 AI 問答):上層直接是那一頁的連結、帶圖示,
 * 跟後面的分區隔一條細線;在那一頁時沒有第二排。
 *
 * 頁面自己的分頁(2026-12-21,目前只有財務系統):頁面用 components/page-tabs.tsx 登記上來,
 * 第二排就接著畫。那一區只有這一頁時,頁名不再重複一次(「財務｜請款輸入 計價單 …」);
 * 分頁多、畫面窄的時候折成兩行,不用左右捲。
 *
 * 有分組的分區(2026-12-21,目前只有人事):第二排只放組(出勤、每月薪資、人員與設定),
 * 目前這一組的頁放在第三排;有先後順序的那一組,頁與頁之間畫箭頭。
 * 手機上也有這兩排,因為底部只放得下 4 格。
 *
 * 改版前是一排連結＋「人事 ▾」「更多 ▾」兩個下拉(每個角色各排一份)。
 */
export function DesktopNav({ zones, flat }: { zones: NavZone[]; flat: boolean }) {
  const pathname = usePathname() ?? "";
  const here = locate(zones, pathname);

  if (flat) {
    return (
      <nav
        aria-label="主要導覽"
        className="hidden items-center gap-4 text-sm text-secondary md:flex lg:gap-5 lg:text-base"
      >
        {zones.map((zone, i) => (
          <Fragment key={zone.key}>
            {i > 0 && <span aria-hidden className="h-5 w-px bg-secondary/25" />}
            {zone.pages.map((page) => (
              <TopLink
                key={page.href}
                href={page.href}
                label={page.label}
                badge={page.badge}
                active={here?.href === page.href}
                current={here?.href === page.href}
                sparkle={zone.standalone}
              />
            ))}
          </Fragment>
        ))}
      </nav>
    );
  }

  return (
    <nav
      aria-label="分區"
      className="hidden items-center gap-6 text-base text-secondary md:flex lg:gap-8 lg:text-[1.05rem]"
    >
      {zones.map((zone, i) => (
        <Fragment key={zone.key}>
          {/* 獨立一格的後面隔一條細線,看得出它不是分區 */}
          {i > 0 && zones[i - 1].standalone && (
            <span aria-hidden className="-mx-1 h-5 w-px bg-secondary/25 lg:-mx-2" />
          )}
          {zone.standalone ? (
            <TopLink
              href={zone.pages[0].href}
              label={zone.pages[0].label}
              badge={zone.pages[0].badge}
              active={here?.zone === zone.key}
              current={here?.href === zone.pages[0].href}
              sparkle
            />
          ) : (
            <TopLink
              href={zone.pages[0].href}
              label={zone.label}
              badge={zone.pages.reduce((sum, p) => sum + (p.badge ?? 0), 0)}
              active={here?.zone === zone.key}
              current={false}
            />
          )}
        </Fragment>
      ))}
    </nav>
  );
}

export function ZoneSubNav({ zones, flat }: { zones: NavZone[]; flat: boolean }) {
  const pathname = usePathname() ?? "";
  const here = locate(zones, pathname);
  const registered = usePageTabs();
  if (flat || !here) return null;
  const zone = zones.find((z) => z.key === here.zone);
  if (!zone || zone.standalone) return null;
  if (zone.pages.some((p) => p.group !== undefined)) {
    return <GroupedSubNav zone={zone} current={here.href} />;
  }

  // 這一頁自己登記上來的分頁(別頁登記的不畫)
  const pageTabs =
    registered && registered.href === here.href && registered.items.length > 0 ? registered : null;
  // 這一區只有這一頁:頁名跟分區名是同一件事,有分頁時就不再列一次
  const showPages = !(pageTabs && zone.pages.length === 1);
  const itemClass =
    "inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap border-y-2 border-t-transparent transition-colors hover:text-foreground";

  return (
    <nav
      aria-label={`${zone.label}的頁面`}
      className="hidden border-b border-border bg-card md:block"
    >
      <div
        className={`flex items-stretch px-4 text-sm text-muted-foreground md:px-6 lg:px-8 ${
          pageTabs
            ? "min-h-11 flex-wrap gap-x-3 xl:gap-x-3.5 2xl:gap-x-5"
            : "h-11 gap-5 overflow-x-auto lg:gap-6"
        }`}
      >
        <span
          className={`shrink-0 border-r border-border pr-5 text-xs font-semibold tracking-[0.1em] text-accent lg:pr-6 ${
            pageTabs ? "my-3.5 leading-4" : "my-auto"
          }`}
        >
          {zone.label}
        </span>
        {showPages && zone.pages.map((page) => {
          const active = page.href === here.href;
          return (
            <Link
              key={page.href}
              href={page.href}
              aria-current={active ? "page" : undefined}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-y-2 border-t-transparent transition-colors hover:text-foreground ${
                active ? "border-b-copper font-medium text-primary" : "border-b-transparent"
              }`}
            >
              <span>{page.label}</span>
              <Badge n={page.badge} />
            </Link>
          );
        })}
        {pageTabs && (
          <>
            {showPages && <span aria-hidden className="my-3.5 h-4 w-px shrink-0 bg-border" />}
            <PageTabLinks
              tabs={pageTabs}
              itemClass={itemClass}
              activeClass="border-b-copper font-medium text-primary"
              idleClass="border-b-transparent"
              groupClass="my-3.5 shrink-0 text-xs leading-4 tracking-[0.1em] text-muted-foreground"
              dividerClass="my-3.5 h-4 w-px shrink-0 bg-border"
              segmentClass="inline-flex shrink-0 items-stretch gap-x-3 xl:gap-x-3.5 2xl:gap-x-5"
            />
          </>
        )}
      </div>
    </nav>
  );
}

/** 相鄰、同一組的頁收在一起 */
function groupPages(pages: readonly NavPage[]): { label: string; pages: NavPage[] }[] {
  const out: { label: string; pages: NavPage[] }[] = [];
  for (const page of pages) {
    const label = page.group ?? "";
    const last = out[out.length - 1];
    if (last && last.label === label) last.pages.push(page);
    else out.push({ label, pages: [page] });
  }
  return out;
}

/** 分組的分區:第二排是組,第三排是目前這一組的頁(只有一頁的組沒有第三排) */
function GroupedSubNav({ zone, current }: { zone: NavZone; current: string }) {
  const groups = groupPages(zone.pages);
  const here = groups.find((g) => g.pages.some((p) => p.href === current)) ?? groups[0];

  return (
    <div className="print:hidden">
      <nav aria-label={`${zone.label}的分組`} className="border-b border-border bg-card">
        <div className="flex h-11 items-stretch gap-4 px-4 text-sm text-muted-foreground md:gap-6 md:px-6 lg:px-8">
          <span className="my-auto hidden shrink-0 border-r border-border pr-5 text-xs font-semibold tracking-[0.1em] text-accent md:block lg:pr-6">
            {zone.label}
          </span>
          {groups.map((group) => (
            <Link
              key={group.pages[0].href}
              href={group.pages[0].href}
              aria-current={group === here ? "true" : undefined}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-y-2 border-t-transparent transition-colors hover:text-foreground ${
                group === here ? "border-b-copper font-medium text-primary" : "border-b-transparent"
              }`}
            >
              <span>{group.label || group.pages[0].label}</span>
              <Badge n={group.pages.reduce((sum, p) => sum + (p.badge ?? 0), 0)} />
            </Link>
          ))}
        </div>
      </nav>
      {here.pages.length > 1 && (
        <nav aria-label={`${here.label}的頁面`} className="px-4 pt-4 md:px-8 md:pt-5 lg:px-12">
          <div className="mx-auto flex max-w-7xl items-center gap-1 text-sm">
            {here.pages.map((page, i) => {
              const active = page.href === current;
              return (
                <Fragment key={page.href}>
                  {i > 0 && page.step && <ChevronRight aria-hidden className="size-3.5 shrink-0 text-copper" />}
                  <Link
                    href={page.href}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-md px-3 transition-colors md:min-h-9 ${
                      active
                        ? "bg-secondary font-medium text-primary"
                        : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
                    }`}
                  >
                    <span>{page.label}</span>
                    <Badge n={page.badge} />
                  </Link>
                </Fragment>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}

function Badge({ n }: { n?: number }) {
  if (!n || n <= 0) return null;
  return (
    <span className="inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-destructive px-1.5 py-0 text-xs font-semibold tabular-nums leading-5 text-white">
      {n}
    </span>
  );
}

function TopLink({
  href,
  label,
  badge,
  active,
  current,
  sparkle,
}: {
  href: string;
  label: string;
  badge?: number;
  /** 前面加 AI 的星星圖示(獨立一格的 AI 問答) */
  sparkle?: boolean;
  /** 底下畫亮紅銅線 */
  active: boolean;
  /** 這個連結就是目前這一頁(分區連結不算,它指向那一區的第一頁) */
  current: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 py-1 transition-colors hover:text-white ${
        active ? "border-copper text-white" : "border-transparent"
      }`}
    >
      {sparkle && <Sparkles aria-hidden className="size-4 text-copper" />}
      <span>{label}</span>
      <Badge n={badge} />
    </Link>
  );
}
