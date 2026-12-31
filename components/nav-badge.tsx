/** 導覽上的紅色待辦數字;0 不畫 */
export function NavBadge({ n }: { n?: number }) {
  if (!n || n <= 0) return null;
  return (
    <span className="inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-destructive px-1.5 py-0 text-xs font-semibold tabular-nums leading-5 text-white">
      {n}
    </span>
  );
}
