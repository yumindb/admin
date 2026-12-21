"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { setPunchEnabledAction } from "../actions";

/** 打卡功能:開 / 關 — 選了先確認再存,存了全公司立刻生效 */
export function PunchSwitch({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState<boolean | null>(null);

  const save = (to: boolean) =>
    start(async () => {
      const res = await setPunchEnabledAction(to);
      setAsking(null);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(to ? "打卡功能已打開" : "打卡功能已關閉");
      router.refresh();
    });

  return (
    <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-border bg-card px-4 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <div className="text-base font-medium text-primary">打卡</div>
        <div className="mt-0.5 text-sm text-muted-foreground">
          工地主任與現場人員用手機打上下班卡。關掉後，打卡按鈕和相關提醒、報表會一起收起來，以前的紀錄還是查得到。
        </div>
      </div>
      <div
        className="inline-flex shrink-0 overflow-hidden rounded-md border border-border"
        role="group"
        aria-label="打卡功能"
      >
        {[true, false].map((v) => (
          <button
            key={String(v)}
            type="button"
            aria-pressed={v === enabled}
            disabled={pending}
            onClick={() => v !== enabled && setAsking(v)}
            className={`min-h-11 border-r border-border px-5 text-sm transition-colors last:border-r-0 disabled:opacity-60 ${
              v === enabled
                ? "bg-primary text-primary-foreground"
                : "bg-card text-muted-foreground hover:bg-surface-hover"
            }`}
          >
            {v ? "開" : "關"}
          </button>
        ))}
      </div>
      <ConfirmDialog
        open={asking !== null}
        title={asking ? "打開打卡功能？" : "關閉打卡功能？"}
        description={
          asking
            ? "工地主任與現場人員馬上就能打卡，儀表板會開始提醒誰還沒打卡。"
            : "大家馬上就不能打卡。以前的打卡紀錄會留著，之後可以再打開。"
        }
        confirmText="確認"
        pending={pending}
        onConfirm={() => asking !== null && save(asking)}
        onCancel={() => setAsking(null)}
      />
    </div>
  );
}
