"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

/** 一段可以複製去 LINE 的通知文字 */
export function NoticeText({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  }
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium text-foreground">{label}</p>
      <p className="select-all rounded-md border border-border bg-surface px-4 py-3 text-base leading-relaxed text-foreground">{text}</p>
      <button
        type="button"
        onClick={copy}
        className="mt-2 inline-flex h-11 items-center gap-2 rounded-md border border-border bg-white px-4 text-sm text-foreground hover:border-copper"
      >
        {copied === "yes" ? <Check className="size-4 text-success" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        {copied === "yes" ? "已複製" : copied === "no" ? "複製不了，請長按上面的字" : "複製"}
      </button>
    </div>
  );
}
