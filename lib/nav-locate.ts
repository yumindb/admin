/**
 * 導覽列的資料形狀,以及「現在在哪一區、哪一頁」的判斷。
 * 純資料 + 純函式:lib/nav.ts(伺服器端算內容)與 components/desktop-nav.tsx(瀏覽器端畫)都用它。
 */

export type NavPage = {
  href: string;
  label: string;
  /** 紅色待辦數字;0 就不帶這個欄位 */
  badge?: number;
  /** 屬於哪一組(頁多的分區才有,目前是人事);相鄰、同名的是同一組,空字串 = 自己就是第二排的一格 */
  group?: string;
  /** 這一組有先後順序的第幾步(每月薪資:加減項 → 月結 → 薪資單) */
  step?: number;
};

export type NavZone = {
  key: string;
  /** 導覽列上的分區名稱(現場 / 工務 / 人事 / 系統) */
  label: string;
  pages: NavPage[];
  /** 自己就是一格(只有一頁):桌機上層直接連到那一頁、帶圖示,沒有第二排 */
  standalone?: true;
};

/**
 * 目前路徑落在哪一區的哪一頁 = 所有頁裡網址最貼近的那一個
 * (/payroll/attendance 是「出勤登記」不是「薪資」;/cases/123 是「案件總覽」)。
 * 都不符合(全部功能、消息、我的帳號)回 null。
 */
export function locate(
  zones: readonly NavZone[],
  pathname: string,
): { zone: string; href: string } | null {
  let best: { zone: string; href: string } | null = null;
  for (const zone of zones) {
    for (const page of zone.pages) {
      const hit = pathname === page.href || pathname.startsWith(page.href + "/");
      if (hit && (!best || page.href.length > best.href.length)) {
        best = { zone: zone.key, href: page.href };
      }
    }
  }
  return best;
}
