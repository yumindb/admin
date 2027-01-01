"use client";

import { createContext, useContext } from "react";

/**
 * 導覽列上那幾個待辦數字(待審核／待核定、請假待簽、未讀消息),讓頁面裡的元件也拿得到。
 *
 * 數字是 app/(app)/layout.tsx 每次載入本來就會算的那三個 — 這裡只是把它們往下傳,
 * 頁面不用為了顯示同一個數字再查一次資料庫,也保證頁面上的數字跟導覽列的一模一樣。
 */
export type NavCounts = {
  approvals: number;
  leaves: number;
  overtime: number;
  requests: number;
  leaving: number;
  onboarding: number;
  certs: number;
  grades: number;
  /** 出工核對:還沒確認的人次+補打卡申請 */
  dayCheck: number;
  messages: number;
};

export type NavCountSource = keyof NavCounts;

const NavCountsContext = createContext<NavCounts>({ approvals: 0, leaves: 0, overtime: 0, requests: 0, leaving: 0, onboarding: 0, certs: 0, grades: 0, dayCheck: 0, messages: 0 });

export function NavCountsProvider({
  value,
  children,
}: {
  value: NavCounts;
  children: React.ReactNode;
}) {
  return <NavCountsContext.Provider value={value}>{children}</NavCountsContext.Provider>;
}

export function useNavCounts(): NavCounts {
  return useContext(NavCountsContext);
}

/** 「待審核 3」這種小標;數字是 0 就不畫 */
export function NavCountBadge({ source, label }: { source: NavCountSource; label: string }) {
  const n = useNavCounts()[source];
  if (!n || n <= 0) return null;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-destructive px-2 py-0.5 text-xs font-semibold leading-5 text-white">
      <span>{label}</span>
      <span className="tabular-nums">{n > 99 ? "99+" : n}</span>
    </span>
  );
}
