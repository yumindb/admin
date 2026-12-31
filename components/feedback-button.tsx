"use client";

import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { NextStepHint } from "@/components/next-step-hint";
import { useBodyScrollLock, useEscToClose } from "@/lib/use-modal-behavior";
import {
  FEEDBACK_KINDS,
  FEEDBACK_KIND_LABEL,
  FEEDBACK_KIND_PROMPT,
  FEEDBACK_MESSAGE_MAX,
  type FeedbackKind,
} from "@/lib/monitor/feedback";
import { submitFeedbackAction } from "@/app/(app)/feedback/actions";

/**
 * 測試站的「回報問題」— 只在連到測試站資料庫時由 app/(app)/layout.tsx 掛上。
 *
 * 位置(電腦):貼在畫面右緣、高度大約六成的地方的直式小標籤。
 * 位置(手機):放在最上面的測試站色條右邊(色條在手機固定不捲走,components/env-ribbon.tsx)。
 *   直式標籤在手機會蓋住清單右側的按鈕,2026-12-21 改掉。
 *   - 不放右下角:那裡有「新增日誌 / 新增回報」的圓鈕、表單的送出列、手機底部分頁列
 *   - 不放頂端:頁首會跟著捲走,填到一半卡住時看不到
 *   標籤本身寬 36px,左邊多 8px 的透明感應區 → 觸控目標 44px。層級在對話框之下。
 *
 * 送出時自動附上現在的頁面與畫面大小(角色、裝置、時間由伺服器補),不含表單內容、沒有截圖。
 */
export function FeedbackButton() {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<FeedbackKind>("stuck");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const textRef = useRef<HTMLTextAreaElement>(null);

  const close = () => {
    if (!pending) setOpen(false);
  };
  useBodyScrollLock(open);
  useEscToClose(open, close, !pending);

  const submit = () => {
    const text = message.trim();
    if (!text) {
      toast.error("請寫一下碰到什麼狀況");
      textRef.current?.focus();
      return;
    }
    startTransition(async () => {
      try {
        const res = await submitFeedbackAction({
          kind,
          message: text,
          path: window.location.pathname,
          viewport: `${window.innerWidth}x${window.innerHeight}`,
        });
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        toast.success("收到了，謝謝！");
        setMessage("");
        setKind("stuck");
        setOpen(false);
      } catch {
        toast.error("現在送不出去，請確認網路後再試一次");
      }
    });
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="fixed right-0 top-0 z-30 flex h-11 items-center justify-center border-l border-copper-line bg-copper-soft px-4 text-sm font-semibold text-accent transition-colors md:top-[58%] md:h-auto md:min-h-[6.5rem] md:w-9 md:-translate-y-1/2 md:rounded-l-md md:border md:border-r-0 md:px-0 md:tracking-[0.2em] md:[writing-mode:vertical-rl] md:before:absolute md:before:inset-y-0 md:before:-left-2 md:before:w-2 md:before:content-[''] hover:border-copper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent print:hidden"
      >
        回報問題
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center md:p-4"
          onClick={close}
          role="dialog"
          aria-modal="true"
          aria-labelledby="feedback-title"
        >
          <div
            className="flex max-h-[90dvh] w-full max-w-md flex-col rounded-t-md border border-border bg-card md:rounded-md"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="border-b border-border px-5 py-3">
              <h2 id="feedback-title" className="text-base font-semibold text-primary">
                回報問題
              </h2>
              <p className="mt-0.5 text-sm text-muted-foreground">哪裡不順、看不懂、想改，都可以直接寫。</p>
            </div>

            <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-5 py-4">
              <div>
                <p className="mb-2 text-sm font-medium text-foreground">是哪一種狀況？</p>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="狀況類型">
                  {FEEDBACK_KINDS.map((k) => (
                    <button
                      key={k}
                      type="button"
                      role="radio"
                      aria-checked={kind === k}
                      onClick={() => setKind(k)}
                      className={`min-h-11 rounded-md border px-3 text-base transition-colors ${
                        kind === k
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-card text-foreground hover:border-accent"
                      }`}
                    >
                      {FEEDBACK_KIND_LABEL[k]}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="feedback-message" className="mb-2 block text-sm font-medium text-foreground">
                  說明一下
                </label>
                <textarea
                  id="feedback-message"
                  ref={textRef}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={FEEDBACK_MESSAGE_MAX}
                  rows={5}
                  placeholder={FEEDBACK_KIND_PROMPT[kind]}
                  className="w-full rounded-md border border-border bg-white px-3 py-2.5 text-base leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                />
              </div>

              <NextStepHint tone="muted">
                送出時會一起附上你現在在哪一頁、用什麼裝置，方便對照問題；不會附上表單裡填的內容，也沒有截圖。
              </NextStepHint>
            </div>

            <div className="flex gap-3 border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <Button type="button" variant="outline" size="xl" className="flex-1" onClick={close} disabled={pending}>
                取消
              </Button>
              <Button type="button" size="xl" className="flex-1" onClick={submit} disabled={pending}>
                {pending ? "送出中…" : "送出"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
