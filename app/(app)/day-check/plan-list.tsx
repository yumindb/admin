import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { MonthSteps } from "@/components/shift-plan/month-steps";
import { links } from "@/lib/links";
import type { PlanList, PlanStatus } from "@/lib/shift-plan/data";

const STATUS: Record<PlanStatus, { text: string; tone: string }> = {
  sent: { text: "等確認", tone: "border-warning-line bg-warning-soft text-warning" },
  open: { text: "還沒送出", tone: "border-border bg-surface text-muted-foreground" },
  confirmed: { text: "已確認", tone: "border-success-line bg-success-soft text-success" },
};

/** 每月班表:日薪人員各排到哪裡,等確認的在最上面 */
export function PlanListView({ list }: { list: PlanList }) {
  return (
    <div>
      <MonthSteps month={list.month} first={list.thisMonth} last={list.lastMonth} href={links.planList} />
      {list.rows.length === 0 ? (
        <p className="rounded-md border border-border bg-card px-4 py-10 text-center text-muted-foreground">沒有要自己排班的日薪人員</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.rows.map((r) => (
            <li key={r.id}>
              <Link
                href={links.shiftPlan(r.id, list.month)}
                className="flex min-h-16 items-center gap-3 rounded-md border border-border bg-card px-4 py-3 hover:border-copper"
              >
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-semibold text-primary">{r.name}</span>
                  {r.days > 0 && <span className="text-sm tabular-nums text-muted-foreground">上班 {r.days} 天</span>}
                </span>
                <span className={`whitespace-nowrap rounded-full border px-2.5 py-0.5 text-sm ${STATUS[r.status].tone}`}>{STATUS[r.status].text}</span>
                <ChevronRight className="size-4 shrink-0 text-copper" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
