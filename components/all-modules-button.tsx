"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid } from "lucide-react";

/**
 * 頂部列的「全部功能」圖示鈕 — 電腦與平板的入口(md 以上)。
 *
 * 2026-12-10 導覽列改版後:手機的入口是底部最後一格「全部」,所以這顆在手機上不出現;
 * 電腦的頂部列左邊只放分區,「全部功能」收到右邊這一排圖示裡。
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
      className={`relative inline-flex size-9 items-center justify-center rounded-full border transition-colors before:absolute before:-inset-[5px] before:content-[''] max-md:hidden ${
        active
          ? "border-border bg-secondary text-primary"
          : "border-accent/40 text-secondary hover:bg-white/5"
      }`}
    >
      <LayoutGrid className="size-[18px]" strokeWidth={2} aria-hidden />
    </Link>
  );
}
