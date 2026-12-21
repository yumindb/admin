"use client";

import { useState, useSyncExternalStore } from "react";
import { loadChangelogAction } from "@/app/(app)/changelog-actions";
import { Button } from "@/components/ui/button";
import type { ChangelogView, SectionView } from "@/lib/changelog/view";
import { useBodyScrollLock, useEscToClose } from "@/lib/use-modal-behavior";

const SEEN_EVENT = "yumin-changelog-seen";
/** 一開始列幾版(幾天),其餘按「看更早的」 */
const FIRST_COUNT = 5;

type Tab = "test" | "live";
const TABS: { key: Tab; label: string }[] = [
  { key: "test", label: "測試站" },
  { key: "live", label: "正式站" },
];

/** 2026-12-21 → 2026/12/21（一） */
function dayLabel(date: string): string {
  const weekday = "日一二三四五六"[new Date(`${date}T00:00:00Z`).getUTCDay()];
  return `${date.replaceAll("-", "/")}（${weekday}）`;
}

function subscribe(onChange: () => void) {
  window.addEventListener(SEEN_EVENT, onChange);
  return () => window.removeEventListener(SEEN_EVENT, onChange);
}

/**
 * 每一頁最下面的版號,點開是版次紀錄(內容在 lib/changelog/notes.ts)。
 *
 * 用視窗不用獨立頁面:填表填到一半點開來看,關掉還在原地。
 * mark = 這個人看得到的最新內容(changelogMark);跟這台瀏覽器記住的不同就顯示「有更新」。
 * 記號依帳號分開存,共用手機時不會互相蓋掉。
 *
 * 測試站分兩個分頁:「測試站」照日期列每天多了什麼、「正式站」照版次。
 * 正式站沒有測試站的內容,就不出現分頁。
 */
export function ChangelogButton({
  version,
  mark,
  accountId,
}: {
  version: string;
  mark: string;
  accountId: string;
}) {
  const seenKey = `yumin-changelog-seen::${accountId}`;
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<ChangelogView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [tab, setTab] = useState<Tab>("test");

  const isNew = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return window.localStorage.getItem(seenKey) !== mark;
      } catch {
        return false; // 讀不到就不提示,免得一直亮
      }
    },
    () => false,
  );

  const close = () => setOpen(false);
  useBodyScrollLock(open);
  useEscToClose(open, close);

  const load = async () => {
    setError(null);
    try {
      const res = await loadChangelogAction();
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setView(res.view);
      try {
        window.localStorage.setItem(seenKey, mark);
        window.dispatchEvent(new Event(SEEN_EVENT));
      } catch {
        // 存不進去 → 下次還會提示,不影響使用
      }
    } catch {
      setError("現在讀不到，請確認網路後再試一次");
    }
  };

  const hasTabs = !!view && view.testDays.length > 0;
  const onTest = hasTabs && tab === "test";
  const total = !view ? 0 : onTest ? view.testDays.length : view.versions.length;
  const count = showAll ? total : Math.min(total, FIRST_COUNT);
  const hiddenCount = total - count;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          setShowAll(false);
          setTab("test");
          if (!view) void load();
        }}
        aria-haspopup="dialog"
        className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground underline-offset-4 hover:text-accent hover:underline"
      >
        <span className="tabular-nums">版次紀錄 {version}</span>
        {isNew && (
          <span className="rounded-full bg-copper-soft px-2 py-0.5 text-xs font-medium text-accent">
            有更新
          </span>
        )}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center md:p-4"
          onClick={close}
          role="dialog"
          aria-modal="true"
          aria-labelledby="changelog-title"
        >
          <div
            className="flex max-h-[85dvh] w-full max-w-xl flex-col rounded-t-md border border-border bg-card md:rounded-md"
            onClick={(e) => e.stopPropagation()}
          >
            <h2
              id="changelog-title"
              className={`px-5 pt-4 text-lg font-semibold text-primary ${
                hasTabs ? "pb-1" : "border-b border-border pb-4"
              }`}
            >
              版次紀錄
            </h2>
            {hasTabs && (
              <div role="tablist" aria-label="版次紀錄" className="flex border-b border-border px-5">
                {TABS.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    id={`changelog-tab-${t.key}`}
                    aria-selected={tab === t.key}
                    aria-controls="changelog-panel"
                    onClick={() => {
                      setTab(t.key);
                      setShowAll(false);
                    }}
                    className={`-mb-px min-h-11 flex-1 border-b-2 px-4 text-base ${
                      tab === t.key
                        ? "border-copper font-semibold text-primary"
                        : "border-transparent text-muted-foreground hover:text-primary"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}

            <div
              // 換分頁時重新掛上 → 捲動位置回到最上面
              key={onTest ? "test" : "live"}
              id="changelog-panel"
              {...(hasTabs
                ? { role: "tabpanel", "aria-labelledby": `changelog-tab-${tab}` }
                : { "aria-live": "polite" as const })}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5"
            >
              {error ? (
                <div className="py-8 text-center">
                  <p className="text-base text-foreground">{error}</p>
                  <Button type="button" variant="outline" className="mt-4 h-11" onClick={() => void load()}>
                    再試一次
                  </Button>
                </div>
              ) : !view ? (
                <p className="py-8 text-center text-base text-muted-foreground">載入中…</p>
              ) : (
                <>
                  {onTest &&
                    view.testDays.slice(0, count).map((d) => (
                      <section key={d.date} className="border-b border-border py-5 last:border-b-0">
                        <h3 className="text-base font-semibold tabular-nums text-primary">
                          {dayLabel(d.date)}
                        </h3>
                        <Sections sections={d.sections} />
                      </section>
                    ))}
                  {!onTest && view.versions.slice(0, count).map((v) => (
                    <section key={v.version} className="border-b border-border py-5 last:border-b-0">
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <h3 className="text-base font-semibold tabular-nums text-primary">{v.version}</h3>
                        <span className="text-sm tabular-nums text-muted-foreground">
                          {v.date.replaceAll("-", "/")}
                        </span>
                        {v.version === version && (
                          <span className="rounded-full bg-copper-soft px-2 py-0.5 text-xs font-medium text-accent">
                            目前版本
                          </span>
                        )}
                      </div>
                      {v.sections.length > 0 ? (
                        <Sections sections={v.sections} />
                      ) : (
                        <p className="mt-2 text-base text-muted-foreground">
                          這一版沒有跟你的功能有關的調整。
                        </p>
                      )}
                    </section>
                  ))}
                  {hiddenCount > 0 && (
                    <div className="pb-5 text-center">
                      <Button type="button" variant="outline" className="h-11" onClick={() => setShowAll(true)}>
                        看更早的 {hiddenCount} {onTest ? "天" : "版"}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-right">
              <Button type="button" className="h-11 px-6" onClick={close}>
                關閉
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Sections({ sections }: { sections: SectionView[] }) {
  return (
    <div className="mt-3 space-y-3">
      {sections.map((s) => (
        <div key={s.title}>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h4 className="text-base font-medium text-foreground">{s.title}</h4>
            {s.live && (
              <span className="rounded-full bg-secondary px-2 py-0.5 text-xs text-primary">
                已上正式站
              </span>
            )}
          </div>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-base leading-relaxed text-foreground marker:text-copper">
            {s.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
