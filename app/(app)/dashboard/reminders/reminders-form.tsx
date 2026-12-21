"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DEFAULT_ALERT_THRESHOLDS, type AlertThresholds } from "@/lib/alerts/settings";
import { saveAlertThresholdsAction } from "./actions";

type Key = keyof AlertThresholds;

/** 一句話一格:「⟨前面的字⟩ [數字] ⟨後面的字⟩」 */
const GROUPS: { title: string; rows: { key: Key; before: string; after: string }[] }[] = [
  {
    title: "儀表板的提醒",
    rows: [
      { key: "pending_days", before: "日誌等核定超過", after: "天，亮紅燈" },
      { key: "rejected_days", before: "日誌退回超過", after: "天沒重送，提醒" },
      { key: "stale_case_days", before: "案件超過", after: "天沒有新日誌，提醒" },
      { key: "due_soon_days", before: "預定完工日前", after: "天，開始提醒" },
      { key: "behind_gap_pp", before: "進度低於工期", after: "個百分點，算落後" },
      { key: "snooze_days", before: "按「先不理」後", after: "天，再提醒" },
    ],
  },
  {
    title: "卡住的日誌",
    rows: [
      { key: "force_reject_days", before: "卡住滿", after: "天，可以強制退回" },
      { key: "force_delete_days", before: "卡住滿", after: "天，可以刪除整份" },
    ],
  },
];

const KEYS = GROUPS.flatMap((g) => g.rows.map((r) => r.key));
const toText = (v: AlertThresholds) =>
  Object.fromEntries(KEYS.map((k) => [k, String(v[k])])) as Record<Key, string>;

export function RemindersForm({ initial }: { initial: AlertThresholds }) {
  const router = useRouter();
  const [text, setText] = useState(() => toText(initial));
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  const [isPending, startTransition] = useTransition();

  function save() {
    // 空白不能當 0 或預設值送出去
    const blank = KEYS.filter((k) => text[k].trim() === "");
    if (blank.length > 0) {
      setErrors(Object.fromEntries(blank.map((k) => [k, "要填數字"])));
      toast.error("有欄位沒填");
      return;
    }
    startTransition(async () => {
      const res = await saveAlertThresholdsAction(
        Object.fromEntries(KEYS.map((k) => [k, Number(text[k])])),
      );
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        toast.error(res.error);
        return;
      }
      setErrors({});
      toast.success("已儲存提醒天數");
      router.refresh();
    });
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-5"
    >
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
      {GROUPS.map((g) => (
        <section key={g.title} className="rounded-md border border-border bg-card">
          <h2 className="border-b border-divider px-4 py-3 text-base font-semibold md:px-5">
            {g.title}
          </h2>
          <ul className="divide-y divide-divider">
            {g.rows.map((r) => (
              <li key={r.key} className="px-4 py-3 md:px-5">
                <label className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base text-foreground">
                  <span>{r.before}</span>
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    step={1}
                    value={text[r.key]}
                    aria-label={`${r.before}幾${r.after}`}
                    aria-invalid={errors[r.key] ? true : undefined}
                    onChange={(e) => setText((t) => ({ ...t, [r.key]: e.target.value }))}
                    className={`h-11 w-16 text-center text-lg tabular-nums md:h-10 ${
                      errors[r.key] ? "border-danger-line" : ""
                    }`}
                  />
                  <span>{r.after}</span>
                </label>
                {errors[r.key] && (
                  <p className="mt-1 text-sm text-destructive">{errors[r.key]}</p>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3">
        <Button
          type="button"
          variant="outline"
          className="h-11"
          disabled={isPending}
          onClick={() => {
            setText(toText(DEFAULT_ALERT_THRESHOLDS));
            setErrors({});
          }}
        >
          填回原本的數字
        </Button>
        <Button type="submit" className="h-11 px-6" disabled={isPending}>
          {isPending ? "儲存中…" : "儲存"}
        </Button>
      </div>
    </form>
  );
}
