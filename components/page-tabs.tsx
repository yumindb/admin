"use client";

import { useSyncExternalStore } from "react";

/**
 * 「這一頁自己的分頁」放進左側選單(手機是「換頁」選單)的管道。
 *
 * 選單是 layout 畫的,不知道某一頁裡面還有哪些分頁;頁面是另外一棵元件,碰不到選單。
 * 所以中間放一個很小的佈告欄:頁面把分頁登記上來(setPageTabs),components/side-menu.tsx 訂閱著看(usePageTabs)。
 *
 * 目前只有財務系統在用(它的分頁原本在嵌進來的畫面裡)。別的頁要用:登記上來,
 * 再把網址加進 lib/nav-locate.ts 的 PAGES_WITH_TABS(選單的位置才會一開始就留好)。
 */
export type PageTab = { key: string; label: string; active: boolean };

export type PageTabs = {
  /** 哪一頁的分頁(導覽列上那一頁的網址,例 /finance);人不在那一頁時不畫 */
  href: string;
  groups: readonly { label: string; tabs: readonly PageTab[] }[];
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
