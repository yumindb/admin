"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { setPunchEnabledAction, setPunchRangeOnlyAction } from "../actions";

type Ask = { title: string; text: string; done: string };

/** 打卡的兩個開關:整個功能、範圍外能不能打 */
export function PunchSwitch({ enabled, rangeOnly }: { enabled: boolean; rangeOnly: boolean }) {
  return (
    <div className="space-y-3">
      <SwitchRow
        name="打卡"
        text="工地主任與現場人員用手機打上下班卡。關掉後，打卡按鈕和相關提醒、報表會一起收起來，以前的紀錄還是查得到。"
        value={enabled}
        save={setPunchEnabledAction}
        on={{ title: "打開打卡功能？", text: "工地主任與現場人員馬上就能打卡，儀表板會開始提醒誰還沒打卡。", done: "打卡功能已打開" }}
        off={{ title: "關閉打卡功能？", text: "大家馬上就不能打卡。以前的打卡紀錄會留著，之後可以再打開。", done: "打卡功能已關閉" }}
      />
      {enabled && (
        <SwitchRow
          name="不在工地範圍內不能打卡"
          text="關著的時候，離工地太遠也能打，只標出距離。還沒設座標的工地不受影響。"
          value={rangeOnly}
          save={setPunchRangeOnlyAction}
          on={{
            title: "範圍外不能打卡？",
            text: "離工地太遠、抓不到位置、沒選工地，都不能打卡，要申請補打卡。請先確認每個工地的座標和範圍是對的。",
            done: "範圍外不能打卡了",
          }}
          off={{ title: "範圍外也能打卡？", text: "離工地太遠一樣可以打，紀錄上會標出距離。", done: "範圍外也能打卡了" }}
        />
      )}
    </div>
  );
}

/** 一個開關:選了先確認再存,存了全公司立刻生效 */
function SwitchRow({
  name,
  text,
  value,
  save,
  on,
  off,
}: {
  name: string;
  text: string;
  value: boolean;
  save: (to: boolean) => Promise<{ ok: true } | { ok: false; error: string }>;
  on: Ask;
  off: Ask;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState<boolean | null>(null);
  const ask = asking ? on : off;

  const confirm = (to: boolean) =>
    start(async () => {
      const res = await save(to);
      setAsking(null);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(to ? on.done : off.done);
      router.refresh();
    });

  return (
    <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-border bg-card px-4 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <div className="text-base font-medium text-primary">{name}</div>
        <div className="mt-0.5 text-sm text-muted-foreground">{text}</div>
      </div>
      <div className="inline-flex shrink-0 overflow-hidden rounded-md border border-border" role="group" aria-label={name}>
        {[true, false].map((v) => (
          <button
            key={String(v)}
            type="button"
            aria-pressed={v === value}
            disabled={pending}
            onClick={() => v !== value && setAsking(v)}
            className={`min-h-11 border-r border-border px-5 text-sm transition-colors last:border-r-0 disabled:opacity-60 ${
              v === value ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-surface-hover"
            }`}
          >
            {v ? "開" : "關"}
          </button>
        ))}
      </div>
      <ConfirmDialog
        open={asking !== null}
        title={ask.title}
        description={ask.text}
        confirmText="確認"
        pending={pending}
        onConfirm={() => asking !== null && confirm(asking)}
        onCancel={() => setAsking(null)}
      />
    </div>
  );
}
