"use client";

import { X } from "lucide-react";
import { EMPTY_SUB_VENDOR, MAX_SUB_VENDORS, type SubVendor } from "@/lib/logs/sub-vendors";

const input =
  "mt-1 block w-full rounded-md border border-border bg-white px-3 py-2.5 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-60";

/** 勾了「有下包廠商進場」才展開;一家一格,可以再加一家。value 空的 = 沒勾 */
export function SubVendorFields({
  value,
  onChange,
  disabled = false,
}: {
  value: SubVendor[];
  onChange: (v: SubVendor[]) => void;
  disabled?: boolean;
}) {
  const on = value.length > 0;
  const set = (i: number, patch: Partial<SubVendor>) => onChange(value.map((s, n) => (n === i ? { ...s, ...patch } : s)));
  return (
    <div>
      <label className="flex min-h-12 cursor-pointer items-center gap-3 text-base text-foreground">
        <input
          type="checkbox"
          checked={on}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked ? [EMPTY_SUB_VENDOR] : [])}
          className="size-5 shrink-0 accent-accent"
        />
        今天這個工地有下包廠商進場
      </label>
      {on && (
        <div className="space-y-4">
          {value.map((s, i) => (
            <fieldset key={i} disabled={disabled} className="space-y-3 rounded-md border border-border p-3">
              <div className="flex items-start gap-2">
                <label className="min-w-0 flex-1 text-sm font-medium text-foreground">
                  哪一家
                  <input value={s.vendor} maxLength={60} onChange={(e) => set(i, { vendor: e.target.value })} className={input} />
                </label>
                {value.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onChange(value.filter((_, n) => n !== i))}
                    aria-label={`拿掉第 ${i + 1} 家`}
                    className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-surface"
                  >
                    <X className="size-5" aria-hidden />
                  </button>
                )}
              </div>
              <label className="block text-sm font-medium text-foreground">
                進場的材料和數量
                <input
                  value={s.material}
                  maxLength={200}
                  onChange={(e) => set(i, { material: e.target.value })}
                  placeholder="例：PVC 管 30 支，或寫「沒有」"
                  className={input}
                />
              </label>
              <label className="block text-sm font-medium text-foreground">
                今天做了什麼
                <input
                  value={s.work}
                  maxLength={500}
                  onChange={(e) => set(i, { work: e.target.value })}
                  placeholder="例：3 樓東側給水配管"
                  className={input}
                />
              </label>
            </fieldset>
          ))}
          {value.length < MAX_SUB_VENDORS && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange([...value, EMPTY_SUB_VENDOR])}
              className="inline-flex min-h-11 items-center text-base text-accent underline-offset-2 hover:underline disabled:opacity-50"
            >
              ＋ 再加一家
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** 看回報、看日誌時的樣子 */
export function SubVendorList({ list }: { list: readonly SubVendor[] }) {
  if (list.length === 0) return null;
  return (
    <ul className="divide-y divide-divider rounded-md border border-border">
      {list.map((s, i) => (
        <li key={i} className="px-4 py-3 text-sm">
          <p className="break-words font-semibold text-primary">{s.vendor}</p>
          <p className="mt-0.5 break-words text-foreground">
            <span className="text-muted-foreground">進場材料：</span>
            {s.material}
          </p>
          <p className="mt-0.5 break-words text-foreground">
            <span className="text-muted-foreground">做了什麼：</span>
            {s.work}
          </p>
        </li>
      ))}
    </ul>
  );
}
