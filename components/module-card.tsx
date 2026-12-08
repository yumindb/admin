import Link from "next/link";
import { ChevronRight, Lock, type LucideIcon } from "lucide-react";

/**
 * 功能卡片 —「全部功能」頁的一格(2026-12-08;2027-01 介面改版的首頁也用這一個)。
 *
 * 兩種樣子:
 *   - 可以用(有 href):整張卡片是一個連結;`links` 是卡片裡的小連結(子頁),各自點得到
 *   - 未開通(locked):虛線框、鎖頭、不能點。`action` 是預留的位置 —
 *     之後的「申請開通」按鈕放進來就好,卡片本身不用改
 *
 * 不帶資料、不查權限:要顯示什麼由呼叫的人算好傳進來(lib/module-cards.ts)。
 * 沒有 "use client",伺服器端與瀏覽器端的元件都能用。
 */
export type ModuleCardProps = {
  /** 功能清單的 key — 寫在 data-module 上,給自動檢查對照用(lib/__tests__/live-access.test.ts) */
  moduleKey?: string;
  title: string;
  desc: string;
  icon: LucideIcon;
  /** 整張卡片連到哪;未開通的不用給 */
  href?: string | null;
  locked?: boolean;
  /** 卡片裡的小連結 */
  links?: readonly { href: string; title: string }[];
  /** 沒列出來的子頁數 */
  moreLinks?: number;
  /** 標題旁邊的小標(待辦數字) */
  badge?: React.ReactNode;
  /** 未開通卡片右下角預留的位置(之後放「申請開通」) */
  action?: React.ReactNode;
};

export function ModuleCard({
  moduleKey,
  title,
  desc,
  icon: Icon,
  href,
  locked = false,
  links = [],
  moreLinks = 0,
  badge,
  action,
}: ModuleCardProps) {
  if (locked || !href) {
    return (
      <div
        data-module={moduleKey}
        data-state="locked"
        aria-disabled="true"
        className="flex h-full flex-col rounded-md border border-dashed border-[#D6D0C7] px-4 py-3.5"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-[#E0DCD6] text-[#A39C92]">
            <Icon className="size-[18px]" strokeWidth={1.75} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3 className="text-base font-semibold text-foreground!">{title}</h3>
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#E0DCD6] bg-white px-2 py-0.5 text-xs text-muted-foreground">
                <Lock className="size-3" strokeWidth={2} aria-hidden />
                未開通
              </span>
            </div>
            {/* 未開通的只要讓人知道那是什麼:說明最多兩行 */}
            <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-muted-foreground">{desc}</p>
          </div>
        </div>
        {action && <div className="mt-3 flex justify-end">{action}</div>}
      </div>
    );
  }

  return (
    <div
      data-module={moduleKey}
      data-state="open"
      className="group relative flex h-full flex-col rounded-md border border-[#E0DCD6] bg-card p-5 transition-colors hover:border-primary/50 has-[a:focus-visible]:border-primary/50"
    >
      <div className="flex items-start gap-4">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-md bg-[#F5F1EC] text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
          <Icon className="size-[22px]" strokeWidth={1.75} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="text-lg font-semibold leading-snug text-primary">
              {/* 連結的可點範圍用 ::after 撐滿整張卡片;小連結疊在它上面(z-10) */}
              <Link
                href={href}
                className="rounded-sm outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
              >
                {title}
              </Link>
            </h3>
            {badge}
          </div>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{desc}</p>
        </div>
        <ChevronRight
          className="mt-1 size-4 shrink-0 text-[#C9C3BA] transition-colors group-hover:text-primary"
          aria-hidden
        />
      </div>

      {(links.length > 0 || moreLinks > 0) && (
        <ul className="mt-auto flex flex-wrap items-center gap-2 pt-4">
          {links.map((l) => (
            <li key={l.href}>
              <Link
                href={l.href}
                className="relative z-10 inline-flex min-h-11 items-center whitespace-nowrap rounded-md border border-[#E0DCD6] bg-[#FAF7F2] px-3 text-sm text-primary transition-colors hover:border-primary/50 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9"
              >
                {l.title}
              </Link>
            </li>
          ))}
          {moreLinks > 0 && (
            <li className="px-1 text-sm text-muted-foreground">另外 {moreLinks} 頁</li>
          )}
        </ul>
      )}
    </div>
  );
}
