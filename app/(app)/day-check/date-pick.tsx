"use client";

import { useRouter } from "next/navigation";
import { links } from "@/lib/links";

/** 中間那一格:寫著日期,點了跳出月曆 */
export function DatePick({ date, max, label }: { date: string; max: string; label: string }) {
  const router = useRouter();
  return (
    <label className="relative inline-flex h-11 min-w-36 cursor-pointer items-center justify-center rounded-md border border-border bg-white px-4 text-base font-semibold tabular-nums text-primary hover:border-copper">
      {label}
      <input
        type="date"
        value={date}
        max={max}
        aria-label="選日期"
        onClick={(e) => {
          try {
            e.currentTarget.showPicker();
          } catch {
            // 舊瀏覽器沒有,照原本的點法
          }
        }}
        onChange={(e) => {
          if (e.target.value && e.target.value <= max) router.push(links.dayCheck(e.target.value));
        }}
        className="absolute inset-0 cursor-pointer opacity-0"
      />
    </label>
  );
}
