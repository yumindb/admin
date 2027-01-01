"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { markMessageReadAction } from "../messages/actions";

export type MyNotice = { id: string; title: string; body: string | null; on: string };

/** 公司給這個人的通知(職等、調薪),按「知道了」才收起來 */
export function MyNotices({ notices }: { notices: MyNotice[] }) {
  const router = useRouter();
  const [done, setDone] = useState<string[]>([]);
  const [pending, start] = useTransition();
  const left = notices.filter((n) => !done.includes(n.id));
  if (left.length === 0) return null;
  return (
    <section className="mb-6" aria-label="公司通知">
      <h2 className="mb-2 text-lg font-semibold text-primary">公司通知</h2>
      <ul className="space-y-3">
        {left.map((n) => (
          <li key={n.id} className="rounded-md border border-border border-l-4 border-l-copper bg-card px-4 py-3">
            <p className="text-sm text-muted-foreground">
              {n.title}
              <span className="ml-2 tabular-nums">{n.on}</span>
            </p>
            {n.body && <p className="mt-1 text-base leading-relaxed text-foreground">{n.body}</p>}
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const res = await markMessageReadAction(n.id);
                  if (!res.ok) return void toast.error("沒有成功，請再按一次");
                  setDone((d) => [...d, n.id]);
                  router.refresh();
                })
              }
              className="mt-2 inline-flex h-11 items-center rounded-md border border-border bg-white px-4 text-sm text-primary hover:border-copper disabled:opacity-50"
            >
              知道了
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
