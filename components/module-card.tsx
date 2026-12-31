import Link from "next/link";
import { ArrowRight, Lock, type LucideIcon } from "lucide-react";

/**
 * 功能卡片 —「全部功能」頁的一格(2026-12-08;2027-01 介面改版的首頁也用這一個)。
 *
 * 兩種樣子:
 *   - 可以用(有 href):整張卡片是一個連結;`links` 是卡片裡的小連結(子頁),各自點得到
 *   - 未開通(locked):虛線框、鎖頭、不能點。`action` 是預留的位置 —
 *     之後的「申請開通」按鈕放進來就好,卡片本身不用改
 *
 * **每張卡片一樣大**(2026-12-09):標題列、說明、最下面那一排都是固定高度,
 * 內容多寡不會把卡片撐高 — 標題太長截斷、說明最多三行(未開通的兩行)、小連結只有一排。
 * 手機是單欄、一張疊一張,不用對齊 → 說明排在圖示右邊、最多兩行,高度照內容,免得整頁很長(2026-12-21)。
 * 所以 `links` 請給兩個以內(lib/module-cards.ts 的 MAX_CARD_LINKS),其餘用 `moreLinks` 帶數字。
 *
 * 選到的時候(滑鼠移上去、鍵盤選到、手指按住):邊框變亮紅銅、微微浮起、圖示從淺紅銅底變成亮紅銅底反白、箭頭往右。
 * 圖示用紅銅(2026-12-09 Evelyn:只有深藍太單調),標題與文字維持深藍／藍黑。
 * 顏色都用 globals.css 的色名:邊框、圖示、箭頭都是 copper(亮紅銅 — 淺底上的線條與圖示用它,深銅 accent 只給字),圖示底 copper-soft。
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
  /** 沒列出來的子頁數(畫成「＋N」) */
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
        className="flex h-full flex-col rounded-2xl border border-dashed border-border-strong p-4"
      >
        <div className="flex h-9 items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border text-muted-foreground">
            <Icon className="size-[18px]" strokeWidth={1.75} aria-hidden />
          </span>
          <h3 className="min-w-0 flex-1 truncate text-base font-semibold text-foreground!">{title}</h3>
          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-border bg-white px-2 py-0.5 text-xs text-muted-foreground">
            <Lock className="size-3" strokeWidth={2} aria-hidden />
            未開通
          </span>
        </div>
        {/* 未開通的只要讓人知道那是什麼:說明固定兩行的高度 */}
        <p className="mt-2.5 line-clamp-2 text-sm md:h-12 leading-6 text-muted-foreground">{desc}</p>
        {action && <div className="mt-3 flex justify-end">{action}</div>}
      </div>
    );
  }

  return (
    <div
      data-module={moduleKey}
      data-state="open"
      className={
        "group relative grid h-full grid-cols-[2.75rem_minmax(0,1fr)_auto] items-start gap-x-3 rounded-2xl border border-border bg-card p-3.5 md:flex md:flex-col md:items-stretch md:p-5 " +
        "transition-[border-color,box-shadow,transform] duration-200 ease-out motion-reduce:transition-none " +
        // 選到:亮紅銅邊框(外面再一圈 1px,看起來是 2px 但版面不會跳)＋微微浮起
        "hover:-translate-y-0.5 hover:border-copper hover:shadow-[0_0_0_1px_var(--copper),0_14px_26px_-18px_var(--copper)] " +
        "has-[a:focus-visible]:border-copper has-[a:focus-visible]:shadow-[0_0_0_1px_var(--copper)] " +
        "active:translate-y-0 active:border-copper active:shadow-[0_0_0_1px_var(--copper)] " +
        "motion-reduce:hover:translate-y-0"
      }
    >
      {/* 標題列:桌機固定 44px;手機攤進外層的格子 */}
      <div className="contents md:flex md:h-11 md:items-center md:gap-3">
        <span className="row-span-2 flex size-11 shrink-0 items-center justify-center rounded-xl bg-copper-soft text-copper transition-colors duration-200 group-hover:bg-copper group-hover:text-white">
          <Icon className="size-[22px]" strokeWidth={1.75} aria-hidden />
        </span>
        <h3 className="min-w-0 flex-1 truncate text-base font-semibold leading-snug text-primary md:text-lg">
          {/* 連結的可點範圍用 ::after 撐滿整張卡片;小連結疊在它上面(z-10) */}
          <Link
            href={href}
            className="rounded-sm outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            {title}
          </Link>
        </h3>
        {badge}
      </div>

      {/* 說明:固定三行的高度,放不下的截斷 */}
      <p className="col-span-2 col-start-2 mt-0.5 line-clamp-2 text-sm md:mt-3 md:line-clamp-3 md:h-[4.5rem] leading-6 text-muted-foreground">{desc}</p>

      {/* 最下面一排:桌機有沒有小連結都留著 — 卡片才會一樣高;手機沒有小連結就不留 */}
      <div
        className={`col-span-2 col-start-2 mt-2 h-11 items-center gap-2 md:mt-4 md:flex md:h-9 ${links.length > 0 || moreLinks > 0 ? "flex" : "hidden"}`}
      >
        {(links.length > 0 || moreLinks > 0) && (
          <ul className="flex min-w-0 flex-1 items-center gap-2">
            {links.map((l) => (
              <li key={l.href} className="min-w-0">
                <Link
                  href={l.href}
                  className="relative z-10 flex h-11 max-w-full items-center rounded-full border border-border bg-surface px-3 text-sm text-primary transition-colors hover:border-primary/50 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9"
                >
                  <span className="truncate">{l.title}</span>
                </Link>
              </li>
            ))}
            {moreLinks > 0 && (
              <li className="shrink-0 whitespace-nowrap text-sm tabular-nums text-muted-foreground">
                <span aria-hidden>＋{moreLinks}</span>
                <span className="sr-only">另外 {moreLinks} 頁，從這個功能的主頁進去</span>
              </li>
            )}
          </ul>
        )}
        <span
          aria-hidden
          className="ml-auto flex size-6 shrink-0 items-center justify-end text-faint transition-[color,transform] duration-200 group-hover:translate-x-0.5 group-hover:text-copper motion-reduce:group-hover:translate-x-0"
        >
          <ArrowRight className="size-[18px]" strokeWidth={1.75} />
        </span>
      </div>
    </div>
  );
}
