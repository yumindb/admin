/** 一格資料:左邊名稱、右邊內容。沒填寫「—」 */
export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 px-4 py-2.5">
      <dt className="w-32 shrink-0 text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 whitespace-pre-line break-words text-base text-foreground">{children || "—"}</dd>
    </div>
  );
}

export function Card({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="break-inside-avoid">
      <div className="mb-2 flex min-h-8 flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-primary">{title}</h2>
        {aside}
      </div>
      <dl className="divide-y divide-divider rounded-lg border border-border bg-card">{children}</dl>
    </section>
  );
}
