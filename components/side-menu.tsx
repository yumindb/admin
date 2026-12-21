"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { NavBadge } from "@/components/nav-badge";
import { usePageTabs } from "@/components/page-tabs";
import { hasSideMenu, locate, SIDE_MENU_COOKIE, type NavPage, type NavZone } from "@/lib/nav-locate";
import { useBodyScrollLock, useEscToClose } from "@/lib/use-modal-behavior";

/**
 * 頁多的分區(人事、財務)的選單(2026-12-21,Evelyn 選的 A):上面選區,左邊選頁面。
 *
 *   <SideMenu>    — 電腦、平板:左邊一欄,分組列出這一區全部的頁。可以收起來(記在這台裝置)。
 *   <SideMenuBar> — 手機:標題上面一行「人事 每月薪資 ▾」,點了從下面滑出同一份選單。
 *
 * 其他分區(現場、工務、系統)頁少,照舊是導覽列第二排(components/desktop-nav.tsx 的 ZoneSubNav)。
 * 內容兩個來源:導覽列算好的頁(NavPage.group),或頁面自己登記的分頁(components/page-tabs.tsx,財務)。
 */
type MenuItem = {
  key: string;
  href: string;
  label: string;
  badge?: number;
  active: boolean;
  /** 頁面自己的分頁:不換網頁,請那一頁切過去 */
  onSelect?: () => void;
};
type MenuGroup = { label: string; items: MenuItem[] };
type Menu = { label: string; groups: MenuGroup[] };

/** 目前這一區的選單;這一區不用選單時是 null */
function useMenu(zones: NavZone[], flat: boolean): Menu | null {
  const pathname = usePathname() ?? "";
  const registered = usePageTabs();
  const here = locate(zones, pathname);
  const zone = here && zones.find((z) => z.key === here.zone);
  if (flat || !here || !zone || !hasSideMenu(zone, here.href)) return null;

  const tabs = registered?.href === here.href ? registered : null;
  // 有自己分頁的那一頁如果是這一區唯一的頁,頁名跟分區名是同一件事,不再列一次
  const showPages = zone.pages.length > 1;
  const groups: MenuGroup[] = [];
  if (showPages) {
    for (const page of zone.pages) {
      const item = pageItem(page, here.href);
      const label = page.group ?? "";
      const last = groups[groups.length - 1];
      if (last && last.label === label) last.items.push(item);
      else groups.push({ label, items: [item] });
    }
  }
  for (const group of tabs?.groups ?? []) {
    groups.push({
      label: group.label,
      items: group.tabs.map((t) => ({
        key: t.key,
        href: `#${t.key}`,
        label: t.label,
        active: t.active,
        onSelect: () => tabs?.onSelect(t.key),
      })),
    });
  }
  return { label: zone.label, groups };
}

function pageItem(page: NavPage, current: string): MenuItem {
  return {
    key: page.href,
    href: page.href,
    label: page.label,
    badge: page.badge,
    active: page.href === current,
  };
}

export function SideMenu({
  zones,
  flat,
  defaultCollapsed,
}: {
  zones: NavZone[];
  flat: boolean;
  /** 上次在這台裝置收起來了(伺服器從 cookie 讀,一進頁面就是對的,不會先展開再縮) */
  defaultCollapsed: boolean;
}) {
  const menu = useMenu(zones, flat);
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  if (!menu) return null;

  // 頁很多(財務 13 頁)時排密一點,筆電螢幕不用捲就看得完
  const dense = menu.groups.reduce((sum, g) => sum + g.items.length, 0) > 10;

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    document.cookie = `${SIDE_MENU_COOKIE}=${next ? "closed" : "open"}; path=/; max-age=31536000; samesite=lax`;
  };
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;

  return (
    <aside
      className={`relative hidden shrink-0 border-r border-border bg-card md:block print:hidden ${
        collapsed ? "w-12" : "w-44 lg:w-48 xl:w-52"
      }`}
    >
      {/* 頁面往下捲時選單留在畫面上;高度扣掉頁首,不會自己把頁面撐長 */}
      <div className="sticky top-0 max-h-[calc(100dvh-5.5rem)] min-h-12 overflow-y-auto">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={!collapsed}
          aria-label={collapsed ? "展開選單" : "收起選單"}
          title={collapsed ? "展開選單" : "收起選單"}
          className="absolute right-1.5 top-2 inline-flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-primary"
        >
          <ToggleIcon aria-hidden className="size-4" />
        </button>
        {collapsed ? (
          <div className="h-12" />
        ) : (
          <nav aria-label={`${menu.label}的頁面`} className="pb-4 pt-1">
            <MenuList groups={menu.groups} rowClass={`text-[0.9375rem] ${dense ? "min-h-8" : "min-h-9"}`} />
          </nav>
        )}
      </div>
    </aside>
  );
}

export function SideMenuBar({ zones, flat }: { zones: NavZone[]; flat: boolean }) {
  const menu = useMenu(zones, flat);
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  useBodyScrollLock(open);
  useEscToClose(open, () => setOpen(false));
  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);
  if (!menu) return null;

  const here = menu.groups.find((g) => g.items.some((i) => i.active));
  const count = menu.groups.reduce((sum, g) => sum + g.items.length, 0);

  return (
    <div className="border-b border-border bg-card md:hidden print:hidden">
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="flex h-12 w-full items-center gap-2 px-4 text-left"
      >
        <span className="text-xs font-semibold tracking-[0.1em] text-accent">{menu.label}</span>
        <span className="min-w-0 truncate font-medium text-primary">
          {here?.label || here?.items.find((i) => i.active)?.label}
        </span>
        {/* 箭頭貼著字(2026-12-21 Evelyn:原本「換頁」放在最右邊,看不出這一列可以點) */}
        <ChevronDown aria-hidden className="-ml-0.5 size-5 shrink-0 text-copper" strokeWidth={2.25} />
        <span className="sr-only">，換頁</span>
      </button>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${menu.label}的頁面`}
          className="fixed inset-0 z-50 flex items-end bg-black/40"
          onClick={() => setOpen(false)}
        >
          <div
            className="flex max-h-[88dvh] w-full flex-col rounded-t-2xl bg-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border py-1 pl-5 pr-2">
              <span className="text-lg font-semibold text-primary">{menu.label}</span>
              <button
                ref={closeRef}
                type="button"
                onClick={() => setOpen(false)}
                className="inline-flex h-11 items-center rounded-md px-3 text-sm text-muted-foreground"
              >
                關閉
              </button>
            </div>
            <nav
              aria-label={`${menu.label}的頁面`}
              className="min-h-0 overflow-y-auto overscroll-contain pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
            >
              <MenuList
                groups={menu.groups}
                rowClass="min-h-11 text-base"
                // 頁很多(財務 13 頁)排兩欄,一個畫面看得完
                twoColumns={count > 10}
                onPick={() => setOpen(false)}
              />
            </nav>
          </div>
        </div>
      )}
    </div>
  );
}

function MenuList({
  groups,
  rowClass,
  twoColumns = false,
  onPick,
}: {
  groups: MenuGroup[];
  rowClass: string;
  twoColumns?: boolean;
  onPick?: () => void;
}) {
  return groups.map((group, i) => (
    <div key={`${group.label}-${i}`} className={group.label ? undefined : i > 0 ? "mt-3 border-t border-border pt-2" : "pt-2"}>
      {group.label && (
        <p className="px-5 pb-1 pt-3 text-xs font-semibold tracking-[0.1em] text-accent">{group.label}</p>
      )}
      <div className={twoColumns ? "grid grid-cols-2" : undefined}>
        {group.items.map((item) => {
          const className = `flex items-center gap-1.5 border-l-[3px] py-1 pr-2 transition-colors ${
            twoColumns ? "pl-[17px]" : "pl-6"
          } ${rowClass} ${
            item.active
              ? "border-l-copper bg-secondary font-semibold text-primary"
              : "border-l-transparent text-foreground/80 hover:bg-secondary/60 hover:text-primary"
          }`;
          const body = (
            <>
              <span>{item.label}</span>
              <NavBadge n={item.badge} />
            </>
          );
          const onSelect = item.onSelect;
          return onSelect ? (
            <a
              key={item.key}
              href={item.href}
              aria-current={item.active ? "page" : undefined}
              onClick={(e) => {
                // 開新分頁、複製連結照瀏覽器原本的來
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                onSelect();
                onPick?.();
              }}
              className={className}
            >
              {body}
            </a>
          ) : (
            <Link
              key={item.key}
              href={item.href}
              aria-current={item.active ? "page" : undefined}
              onClick={onPick}
              className={className}
            >
              {body}
            </Link>
          );
        })}
      </div>
    </div>
  ));
}
