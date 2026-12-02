"use client";

import { useEffect } from "react";
import { X } from "lucide-react";

/** 薪資各頁共用的對話框:手機從底部滑上來、桌機置中;Esc 與點背景關閉 */
export function Modal({
  title,
  subtitle,
  onClose,
  children,
  footer,
  wide = false,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
}) {
  // Esc 關閉
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClick={onClose} role="dialog" aria-modal="true">
      <div
        className={`flex max-h-[92vh] w-full flex-col rounded-t-lg border border-[#E0DCD6] bg-card sm:rounded-lg ${wide ? "sm:max-w-xl" : "sm:max-w-md"}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#E0DCD6] px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-primary">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-[#8A847C]">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-muted-foreground hover:bg-[#F5F1EC]" aria-label="關閉">
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex items-center justify-between gap-2 border-t border-[#E0DCD6] px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}
