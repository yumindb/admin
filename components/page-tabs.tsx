"use client";

import { useSyncExternalStore } from "react";

/**
 * 「這一頁自己的分頁」放到導覽列第二排(白色那一條)的管道。
 *
 * 導覽列是 layout 畫的,不知道某一頁裡面還有哪些分頁;頁面是另外一棵元件,碰不到導覽列。
 * 所以中間放一個很小的佈告欄:頁面把分頁登記上來(setPageTabs),<ZoneSubNav> 訂閱著看(usePageTabs)。
 *
 * 目前只有財務系統在用(它的分頁原本在嵌進來的畫面裡,2026-12-21 搬到上面)。
 * 薪資、報表頁面裡自己的那一排分頁還是各畫各的;之後要收進來就照這個做。
 */
export type PageTabItem =
  | { kind: "tab"; key: string; label: string; active?: boolean }
  /** 分組的小標(前面畫一條細線),例:管理用 */
  | { kind: "group"; label: string };

export type PageTabs = {
  /** 哪一頁的分頁(導覽列上那一頁的網址,例 /finance);人不在那一頁時不畫 */
  href: string;
  items: readonly PageTabItem[];
  onSelect: (key: string) => void;
};

let current: PageTabs | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 頁面登記(或換掉)自己的分頁;離開頁面時傳 null */
export function setPageTabs(next: PageTabs | null): void {
  current = next;
  for (const l of listeners) l();
}

export function usePageTabs(): PageTabs | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}

/**
 * 把分頁畫成一串連結。樣式由用的地方給(導覽列第二排與手機上的那一條長得不一樣)。
 * 連結是 #代號:按中鍵或複製連結,拿到的是「這一頁的這個分頁」。
 */
export function PageTabLinks({
  tabs,
  itemClass,
  activeClass,
  idleClass,
  groupClass,
  dividerClass,
  segmentClass,
}: {
  tabs: PageTabs;
  itemClass: string;
  activeClass: string;
  idleClass: string;
  groupClass: string;
  dividerClass: string;
  /** 一組(細線＋小標＋它底下的分頁)的外框:折行時整組一起下去,小標不會自己留在上一行的最後 */
  segmentClass: string;
}) {
  type Tab = Extract<PageTabItem, { kind: "tab" }>;
  const head: Tab[] = [];
  const segments: { label: string; tabs: Tab[] }[] = [];
  for (const item of tabs.items) {
    if (item.kind === "group") segments.push({ label: item.label, tabs: [] });
    else if (segments.length > 0) segments[segments.length - 1].tabs.push(item);
    else head.push(item);
  }

  const link = (item: Tab) => (
    <a
      key={item.key}
      href={`#${item.key}`}
      aria-current={item.active ? "page" : undefined}
      onClick={(e) => {
        // 開新分頁、複製連結照瀏覽器原本的來
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        tabs.onSelect(item.key);
      }}
      className={`${itemClass} ${item.active ? activeClass : idleClass}`}
    >
      {item.label}
    </a>
  );

  return (
    <>
      {head.map(link)}
      {segments.map((seg, i) => (
        <span key={`g${i}`} className={segmentClass}>
          <span aria-hidden className={dividerClass} />
          <span className={groupClass}>{seg.label}</span>
          {seg.tabs.map(link)}
        </span>
      ))}
    </>
  );
}
