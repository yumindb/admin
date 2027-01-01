import { formatTW } from "@/lib/datetime";
import type { PrivateView } from "@/lib/onboarding/data";

const WHAT = { sos: "急救資料", card: "完整號碼、證件" };

/** 誰看過完整號碼、證件、急救資料 */
export function Views({ list }: { list: PrivateView[] }) {
  if (list.length === 0) return null;
  return (
    <details className="print:hidden">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm text-muted-foreground hover:text-foreground">看過的紀錄 {list.length} 筆</summary>
      <ul className="mt-1 divide-y divide-divider rounded-lg border border-border bg-card text-sm">
        {list.map((v) => (
          <li key={v.id} className="flex flex-wrap gap-x-4 px-4 py-2">
            <span className="tabular-nums text-muted-foreground">
              {formatTW(v.viewed_at, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })}
            </span>
            <span className="font-medium">{v.viewer?.full_name ?? "已刪除的帳號"}</span>
            <span className="text-muted-foreground">{WHAT[v.what]}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
