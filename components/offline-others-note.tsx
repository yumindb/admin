"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * 這台裝置上「不是我的」離線資料。
 *  - 其他帳號的:只說有幾筆,要本人登入這台裝置才會補送(不然沒人知道還有東西卡在這)
 *  - 沒記是誰的(2026-12-21 更新前存下的):不自動送,本人按了才補送
 */
export function OfflineOthersNote({
  what,
  unclaimedCount,
  othersCount,
  onClaim,
  className,
}: {
  what: "打卡" | "現場回報";
  unclaimedCount: number;
  othersCount: number;
  onClaim: () => Promise<void>;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  if (unclaimedCount === 0 && othersCount === 0) return null;
  return (
    <section
      className={cn(
        "space-y-3 rounded-md border border-border border-l-4 border-l-warning bg-card p-4 text-sm text-foreground",
        className,
      )}
    >
      {unclaimedCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 basis-56">
            這台裝置有 {unclaimedCount} 筆之前沒送出的{what}，沒有記是誰的。是你的才按補送。
          </p>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onClaim();
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "補送中…" : "是我的，補送"}
          </Button>
        </div>
      )}
      {othersCount > 0 && (
        <p>
          這台裝置還有其他帳號的 {othersCount} 筆{what}沒送出，本人在這台裝置登入後才會補送。
        </p>
      )}
    </section>
  );
}
