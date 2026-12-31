"use client";

import { Printer } from "lucide-react";

/** 列印這一頁。選單、頁尾等不該印出來的地方各自標 print:hidden */
export function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="inline-flex h-11 items-center gap-1.5 rounded-md border border-border bg-card px-4 text-sm text-foreground transition-colors hover:border-copper hover:text-accent"
    >
      <Printer className="size-4" strokeWidth={1.75} /> 列印
    </button>
  );
}
