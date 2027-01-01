import { handbookParts } from "@/lib/certs/rules";

/** 守則內容:標題 + 編號的條文。編輯頁的預覽也用它 */
export function HandbookText({ body }: { body: string }) {
  return (
    <div className="space-y-6">
      {handbookParts(body).map((p, i) => (
        <section key={i}>
          {p.title && <h2 className="mb-2 text-lg font-semibold text-primary">{p.title}</h2>}
          <ol className="list-outside list-decimal space-y-2 pl-7 text-base leading-7 text-foreground marker:tabular-nums marker:text-muted-foreground">
            {p.items.map((t, j) => (
              <li key={j} className="break-words pl-1">
                {t}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
