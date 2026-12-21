"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { PageTabLinks, setPageTabs, type PageTabItem, type PageTabs } from "@/components/page-tabs";
import { groupLabel, type FinanceNavItem } from "@/lib/finance/theme";

/**
 * 財務系統的畫面(Phil 的程式,放在同一個網站的 iframe 裡)＋它的分頁。
 *
 * 分頁原本在他的畫面裡面;現在收掉(lib/finance/theme.ts 的樣式),改畫在網站的導覽列第二排
 * (電腦)與這一頁最上面可以左右滑的那一條(手機)。這裡負責兩邊對起來:
 *
 *   - 有哪些分頁、哪一個亮著:看他實際畫出來的 <nav id="nav">(同一個網站,讀得到)。
 *     他換版多了分頁、或哪天依權限收掉幾個,這裡自動跟著變。
 *     畫面還沒載入前,先用伺服器從他的 index.html 讀出來的那一份(initialTabs)。
 *   - 按分頁:去按他原本的那個連結。切換的邏輯還是他的,我們沒有另外寫一套。
 *   - 網址:目前的分頁寫在網址的 # 後面(/finance#voucher),重新整理、把連結傳給別人都會回到同一個分頁。
 *
 * 高度:畫面佔滿視窗剩下的高度,捲動只在裡面(他的表格表頭會固定在上面,要靠這個)。
 */
export function FinanceFrame({
  src,
  title,
  href,
  initialTabs,
}: {
  src: string;
  title: string;
  /** 這一頁在導覽列上的網址(/finance) */
  href: string;
  initialTabs: readonly FinanceNavItem[];
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  // 跟上面標題同寬的一條看不見的尺:用它量「內容區」的左右邊在哪裡
  const rulerRef = useRef<HTMLDivElement>(null);
  const [nav, setNav] = useState<readonly FinanceNavItem[]>(initialTabs);
  // 他的畫面說「現在亮哪一個」;還沒載入前是 null
  const [liveKey, setLiveKey] = useState<string | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  // 網址的 #(伺服器不知道,進到瀏覽器才讀得到)
  const urlHash = useSyncExternalStore(subscribeHash, readHash, () => "");

  // 還不知道哪一個亮著 → 照網址,沒有就第一個
  const activeKey = useMemo(() => {
    if (liveKey) return liveKey;
    const want = hashKey(urlHash);
    if (want && nav.some((i) => i.kind === "tab" && i.key === want)) return want;
    return firstTabKey(nav);
  }, [liveKey, urlHash, nav]);

  const select = useCallback((key: string) => {
    setLiveKey(key);
    const link = navLink(frameRef.current, key);
    if (link) {
      link.click();
    } else {
      // 畫面還沒載入:先記在網址上,載入後會照著切過去
      window.history.replaceState(null, "", `#${key}`);
    }
  }, []);

  // 高度 = 視窗高度 − 上面的東西 − 最下面那一列(版號;手機上它還包含底部分頁列的高度)。
  // 左右留白:讓他的內容跟上面的標題左右切齊(扣掉他畫面自己的捲軸寬度),寬螢幕、窄螢幕都一樣。
  const measure = useCallback(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const box = frame.getBoundingClientRect();
    const top = box.top + window.scrollY;
    const footer = document.querySelector<HTMLElement>("footer")?.offsetHeight ?? 0;
    setHeight(Math.max(MIN_HEIGHT, Math.floor(window.innerHeight - top - footer)));
    const ruler = rulerRef.current?.getBoundingClientRect();
    try {
      const doc = frame.contentDocument;
      const win = frame.contentWindow;
      if (ruler && win && doc?.getElementById("nav")) {
        const bar = Math.max(0, win.innerWidth - doc.documentElement.clientWidth);
        const style = doc.documentElement.style;
        style.setProperty("--ym-max", "none");
        style.setProperty("--ym-pad-l", `${Math.max(8, Math.round(ruler.left - box.left))}px`);
        style.setProperty("--ym-pad-r", `${Math.max(8, Math.round(box.right - ruler.right - bar))}px`);
      }
    } catch {
      // 讀不到他的畫面(還沒載入)→ 用樣式裡預設的留白
    }
  }, []);

  // 跟他的畫面對起來
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let observer: MutationObserver | null = null;
    let attached: Document | null = null;

    const read = (navEl: HTMLElement) => {
      const items = readNav(navEl);
      if (items.length === 0) return;
      setNav((prev) => (sameNav(prev, items) ? prev : items));
      const on = navEl.querySelector<HTMLAnchorElement>("a.on");
      const key = on ? hashKey(on.getAttribute("href")) : null;
      if (!key) return; // 他的程式還沒跑到,先不動
      setLiveKey(key);
      // 網址跟著目前的分頁(第一次進來停在第一個分頁時不加 #)
      const want = `#${key}`;
      if (window.location.hash !== want && !(window.location.hash === "" && key === firstTabKey(items))) {
        window.history.replaceState(null, "", want);
      }
    };

    const attach = (): boolean => {
      let doc: Document | null = null;
      try {
        doc = frame.contentDocument;
      } catch {
        return false;
      }
      const navEl = doc?.getElementById("nav");
      if (!doc || !navEl) return false;
      if (attached === doc) return true;
      observer?.disconnect();
      attached = doc;
      measure();
      // 網址上指定了分頁(重新整理、別人傳來的連結)→ 讓他的畫面從那一個開始
      const want = hashKey(window.location.hash);
      const win = doc.defaultView;
      if (want && win && navEl.querySelector(`a[href="#${cssEscape(want)}"]`) && win.location.hash !== `#${want}`) {
        win.location.hash = `#${want}`;
      }
      read(navEl);
      observer = new MutationObserver(() => read(navEl));
      observer.observe(navEl, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "href", "hidden", "style"],
      });
      return true;
    };

    // 他的 <nav> 在 HTML 最前面,不用等一兩 MB 的程式載完;所以不等 load,短短地問幾次
    let tries = 0;
    const timer = window.setInterval(() => {
      if (attach() || ++tries > 300) window.clearInterval(timer);
    }, 60);
    // 畫面整個重新載入(他的程式自己重整)→ 文件換了一份,重新接上
    const onLoad = () => {
      attach();
    };
    frame.addEventListener("load", onLoad);
    // 使用者自己改了網址的 #,或按上一頁
    const onParentHash = () => {
      const key = hashKey(window.location.hash);
      if (key) navLink(frame, key)?.click();
    };
    window.addEventListener("hashchange", onParentHash);

    return () => {
      window.clearInterval(timer);
      frame.removeEventListener("load", onLoad);
      window.removeEventListener("hashchange", onParentHash);
      observer?.disconnect();
    };
  }, [measure]);

  const tabs = useMemo<PageTabs>(
    () => ({
      href,
      onSelect: select,
      items: nav.map<PageTabItem>((i) =>
        i.kind === "tab" ? { ...i, active: i.key === activeKey } : i,
      ),
    }),
    [href, nav, activeKey, select],
  );

  // 登記到導覽列第二排(畫出來之前就登記,從別頁點過來不會先閃一下舊的)
  useLayoutEffect(() => {
    setPageTabs(tabs);
  }, [tabs]);
  useLayoutEffect(() => () => setPageTabs(null), []);

  useLayoutEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    // 上面那一排分頁折成兩行、頁首換行時,畫面的位置會變
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    return () => {
      window.removeEventListener("resize", measure);
      ro.disconnect();
    };
  }, [measure]);

  return (
    <>
      {/* 手機:導覽列沒有第二排,分頁放在這裡,左右滑 */}
      <nav
        aria-label={`${title}的分頁`}
        className="-mx-4 mb-3 flex items-stretch gap-4 overflow-x-auto border-y border-border bg-card px-4 text-sm text-muted-foreground md:hidden"
      >
        <PageTabLinks
          tabs={tabs}
          itemClass="inline-flex h-11 shrink-0 items-center whitespace-nowrap border-y-2 border-t-transparent"
          activeClass="border-b-copper font-medium text-primary"
          idleClass="border-b-transparent"
          groupClass="my-auto shrink-0 text-xs tracking-[0.1em]"
          dividerClass="my-auto h-4 w-px shrink-0 bg-border"
          segmentClass="inline-flex shrink-0 items-stretch gap-4"
        />
      </nav>
      <div ref={rulerRef} aria-hidden className="mx-auto h-0 max-w-[1500px]" />
      {/* 左右貼齊視窗(裡面自己留白,跟上面的標題對齊),捲軸在視窗最右邊,看起來是同一頁 */}
      <iframe
        ref={frameRef}
        src={src}
        title={title}
        style={height ? { height } : undefined}
        className="-mx-4 -mb-8 block h-[calc(100dvh-17rem)] min-h-[320px] w-[calc(100%+2rem)] max-w-none md:-mx-8 md:-mb-10 md:h-[calc(100dvh-12rem)] md:w-[calc(100%+4rem)] lg:-mx-12 lg:w-[calc(100%+6rem)]"
      />
    </>
  );
}

/** 視窗很矮的時候畫面至少留這麼高(跟 iframe 的 min-h 同一個數字),這時外面的頁面會多一點捲動 */
const MIN_HEIGHT = 320;

function subscribeHash(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function readHash(): string {
  return window.location.hash;
}

function hashKey(hash: string | null | undefined): string | null {
  if (!hash) return null;
  const key = hash.startsWith("#") ? hash.slice(1) : hash;
  return /^[\w-]+$/.test(key) ? key : null;
}

function cssEscape(value: string): string {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(value) : value;
}

function firstTabKey(items: readonly FinanceNavItem[]): string | null {
  for (const i of items) if (i.kind === "tab") return i.key;
  return null;
}

/** 他的畫面裡,某個分頁原本的那個連結 */
function navLink(frame: HTMLIFrameElement | null, key: string): HTMLAnchorElement | null {
  try {
    return (
      frame?.contentDocument?.querySelector<HTMLAnchorElement>(
        `#nav a[href="#${cssEscape(key)}"]`,
      ) ?? null
    );
  } catch {
    return null;
  }
}

/** 他實際畫出來的分頁列 → 我們的格式(被他收起來的不列) */
function readNav(navEl: HTMLElement): FinanceNavItem[] {
  const items: FinanceNavItem[] = [];
  for (const el of Array.from(navEl.children) as HTMLElement[]) {
    if (el.hidden || el.style.display === "none" || el.classList.contains("hide")) continue;
    const text = (el.textContent ?? "").trim();
    if (!text) continue;
    if (el.tagName === "A") {
      const key = hashKey(el.getAttribute("href"));
      if (key) items.push({ kind: "tab", key, label: text });
    } else {
      const label = groupLabel(text);
      if (label) items.push({ kind: "group", label });
    }
  }
  return items;
}

function sameNav(a: readonly FinanceNavItem[], b: readonly FinanceNavItem[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i];
    return x.kind === y.kind && x.label === y.label && (x.kind !== "tab" || (y.kind === "tab" && x.key === y.key));
  });
}
