import type { DiffLine } from "@/lib/onboarding/diff";

/** 更新前 → 更新後 */
export function DetailDiff({ lines }: { lines: DiffLine[] }) {
  return (
    <ul className="divide-y divide-divider">
      {lines.map((l) => (
        <li key={l.key} className="py-2 text-base">
          <span className="block text-sm text-muted-foreground">{l.label}</span>
          {l.from && <span className="mr-2 break-words text-muted-foreground line-through">{l.from}</span>}
          <span className="break-words font-medium text-foreground">{l.to || "（清空）"}</span>
        </li>
      ))}
    </ul>
  );
}
