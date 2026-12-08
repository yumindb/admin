"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid } from "lucide-react";

/**
 * 頂部列的「全部功能」圖示鈕 — 手機與直立平板的入口(md 以上由桌機導覽列最前面那一格負責)。
 *
 * 為什麼不放手機底部:底部導覽列核定人已經 6 格、現場人員代理期間也是 6 格,再加一格字會擠到看不清楚。
 * 為什麼不改 Logo 的連結:Logo 現在是「回到我的首頁」(各角色不同),大家已經習慣,不去動它。
 * 樣子跟旁邊的鈴鐺、使用說明、我的帳號一致(36px 的圓);人在這一頁時底色填滿。
 * 手指按得到的範圍用 ::before 往外多出去,湊到 44px(跟隔壁的鈕還隔著幾 px,不會按錯)。
 * 網址與名稱由 layout 傳進來(功能清單 lib/modules.ts 不打包進瀏覽器)。
 */
export function AllModulesButton({ href, label }: { href: string; label: string }) {
  const pathname = usePathname() ?? "";
  const active = pathname === href;
  return (
    <Link
      href={href}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      title={label}
      className={`relative inline-flex size-9 items-center justify-center rounded-full border transition-colors before:absolute before:-inset-[5px] before:content-[''] md:hidden ${
        active
          ? "border-[#E8E4DE] bg-[#E8E4DE] text-primary"
          : "border-[#A07850]/40 text-[#E8E4DE] hover:bg-white/5"
      }`}
    >
      <LayoutGrid className="size-[18px]" strokeWidth={2} aria-hidden />
    </Link>
  );
}
