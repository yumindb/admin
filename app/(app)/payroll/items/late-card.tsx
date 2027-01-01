"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import type { LatePerson } from "@/lib/payroll/late-data";
import type { LateRules } from "@/lib/payroll/settings";
import { addLateCutAction } from "./actions";

/** 這個月遲到的月薪人員:在不在寬限內、要扣多少,會計按了才記成扣項 */
export function LateCard({
  month,
  people,
  rules,
  locked,
}: {
  month: string;
  people: LatePerson[];
  rules: LateRules;
  /** 這個月鎖定了、或資料表沒建好 */
  locked: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (people.length === 0) return null;
  const add = (p: LatePerson) =>
    start(async () => {
      const res = await addLateCutAction({ userId: p.id, month });
      if (!res.ok) return void toast.error(res.error);
      toast.success(`已記 ${p.name}的遲到扣項`);
      router.refresh();
    });
  return (
    <section className="mb-6 rounded-md border border-border bg-card">
      <h2 className="border-b border-divider px-5 py-3 text-base font-semibold text-primary">{Number(month.slice(5))} 月遲到（月薪人員）</h2>
      <ul className="divide-y divide-divider">
        {people.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-base text-foreground">
                <span className="font-medium text-primary">{p.name}</span> 遲到 {p.count} 次，共 {p.total} 分鐘
                <span className="ml-2 text-sm tabular-nums text-muted-foreground">
                  {p.days.map((d) => `${Number(d.date.slice(5, 7))}/${Number(d.date.slice(8))} ${d.minutes} 分`).join("、")}
                </span>
              </p>
              <p className={`text-sm tabular-nums ${p.ok ? "text-muted-foreground" : "text-warning-strong"}`}>
                {p.ok
                  ? "在寬限內，不扣"
                  : p.minutes > 0
                    ? `全勤及績效獎金取消，另扣 ${p.minutes} 分鐘 × ${p.perMinute} 元 = ${p.amount.toLocaleString("zh-TW")} 元`
                    : "全勤及績效獎金取消"}
              </p>
            </div>
            {p.done ? (
              <span className="text-sm text-success">已記扣項</span>
            ) : (
              !p.ok &&
              p.amount > 0 &&
              !locked && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => add(p)}
                  className="inline-flex h-11 items-center rounded-md border border-border bg-white px-4 text-sm text-primary hover:border-copper disabled:opacity-50"
                >
                  記扣項
                </button>
              )
            )}
          </li>
        ))}
      </ul>
      <p className="border-t border-divider px-5 py-2.5 text-sm text-muted-foreground">
        一個月 {rules.free_times} 次、每次 {rules.free_each} 分鐘內不扣。全勤及績效獎金請在下面的加減項拿掉。
      </p>
    </section>
  );
}
