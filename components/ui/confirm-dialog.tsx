"use client";

/**
 * 共用站內確認對話框 — 取代 window.confirm()。
 *
 * 為什麼不用原生 confirm:
 *   - 桌機 Chrome 的 native dialog 醜、文字框小、樣式跟系統不一致
 *   - 沒辦法呈現「會影響的歷史日誌 / 工項清單」這種額外細節
 *   - 行動裝置的 UX 不一致
 *
 * 用法:
 *   <ConfirmDialog
 *     open={!!target}
 *     title="拆解追加合約「OO 合約」?"
 *     description="3 筆工項會退回「未簽約」區,合約本身會刪除。歷史日誌進度保留。"
 *     details={[{ label: "影響工項", value: "3 筆" }, { label: "歷史日誌", value: "12 筆(進度保留)" }]}
 *     confirmText="確認拆解"
 *     danger
 *     onConfirm={() => doIt()}
 *     onCancel={() => setTarget(null)}
 *   />
 */

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { useBodyScrollLock, useEscToClose } from "@/lib/use-modal-behavior";

export type ConfirmDetail = { label: string; value: string };

export function ConfirmDialog({
  open,
  title,
  description,
  details,
  confirmText = "確認",
  cancelText = "取消",
  danger = false,
  pending = false,
  confirmDisabled = false,
  children,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description?: string;
  /** 影響範圍/細節 — 顯示在 description 下方的 label/value 清單 */
  details?: ConfirmDetail[];
  confirmText?: string;
  cancelText?: string;
  /** 紅色 destructive 樣式 — 用於刪除 / 拆解等不可逆動作 */
  danger?: boolean;
  /** server action 進行中 — 鎖住兩顆按鈕避免重按 */
  pending?: boolean;
  /** 額外鎖住「確認」的條件(例:必填原因還沒填) */
  confirmDisabled?: boolean;
  /** 需要收使用者輸入(例:撤回原因)時塞在 details 下方 */
  children?: React.ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useBodyScrollLock(open);
  useEscToClose(open, onCancel, !pending);

  // 開啟時把 focus 移進 dialog(預設落在「取消」,危險操作不該預選確認),
  // 鍵盤使用者才不會 Tab 到背景元素
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) cancelRef.current?.focus();
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={pending ? undefined : onCancel}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="flex max-h-[85dvh] w-full max-w-md flex-col rounded-lg border border-border bg-card shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-border px-5 py-3">
          <h2 className="text-base font-semibold text-primary">{title}</h2>
        </div>
        <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-5 py-4 text-sm leading-relaxed text-foreground">
          {description && (
            <p className="whitespace-pre-line">{description}</p>
          )}
          {details && details.length > 0 && (
            <ul className="rounded-md border border-border bg-surface/60 divide-y divide-border">
              {details.map((d, i) => (
                <li
                  key={i}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                >
                  <span className="text-xs text-muted-foreground">{d.label}</span>
                  <span className="break-words text-right font-medium tabular-nums">
                    {d.value}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {children}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
          <Button
            ref={cancelRef}
            type="button"
            variant="outline"
            onClick={onCancel}
            disabled={pending}
            className="min-h-11 border-border"
          >
            {cancelText}
          </Button>
          <Button
            type="button"
            onClick={onConfirm}
            disabled={pending || confirmDisabled}
            className={
              danger
                ? "min-h-11 bg-destructive text-white hover:bg-danger-strong"
                : "min-h-11 bg-primary text-primary-foreground hover:bg-primary/90"
            }
          >
            {pending ? "處理中…" : confirmText}
          </Button>
        </div>
      </div>
    </div>
  );
}
