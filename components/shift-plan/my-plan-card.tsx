import Link from "next/link";
import { CalendarCheck, ChevronRight } from "lucide-react";
import { dayLabel } from "@/lib/leaves/rules";
import { links } from "@/lib/links";
import type { MyPlanCard } from "@/lib/shift-plan/data";
import { ChangeButtons } from "./change-list";

/** 公司提的改班,本人直接在這裡回覆。放在打卡頁最上面,沒有就不出現 */
export function AskedChanges({ card }: { card: MyPlanCard | null }) {
  if (!card || card.asked.length === 0) return null;
  return (
    <ul className="mb-6 divide-y divide-divider rounded-md border border-l-4 border-border border-l-warning-line bg-card">
      {card.asked.map((c) => (
        <li key={c.id} className="px-4 py-3">
          <p className="text-foreground">
            公司想把 {dayLabel(c.date)} 改成<span className="font-semibold text-primary">{c.toWork ? "上班" : "不上班"}</span>
          </p>
          <p className="mt-0.5 break-words text-sm text-muted-foreground">{c.reason}</p>
          <ChangeButtons change={c} side="employee" />
        </li>
      ))}
    </ul>
  );
}

/** 打卡頁的「每月班表」:這個月、下個月各到哪一步。只給自己排班的日薪人員 */
export function MyPlanCardView({ card }: { card: MyPlanCard }) {
  return (
    <section className="mt-6 rounded-md border border-border bg-card">
      <div className="flex items-center gap-2 border-b border-divider px-4 py-3">
        <CalendarCheck className="size-4 text-primary" strokeWidth={1.75} aria-hidden />
        <h2 className="text-base font-semibold text-primary">每月班表</h2>
      </div>
      <ul className="divide-y divide-divider">
        {card.months.map((m) => (
          <li key={m.month}>
            <Link href={links.myPlan(m.month)} className="flex min-h-14 items-center gap-3 px-4 py-2 hover:bg-background">
              <span className="w-12 shrink-0 text-base font-semibold text-primary">{Number(m.month.slice(5))} 月</span>
              <span className="min-w-0 flex-1">
                {m.status === "confirmed" ? (
                  <span className="text-foreground">已確認，上班 {m.days} 天</span>
                ) : m.status === "sent" ? (
                  <span className="text-warning">等主管確認，上班 {m.days} 天</span>
                ) : (
                  <span className={m.returned ? "text-destructive" : "text-foreground"}>{m.returned ? "被退回，改好再送" : "還沒送出"}</span>
                )}
              </span>
              <span className="whitespace-nowrap text-sm text-accent">{m.status === "open" ? "去排班" : "看班表"}</span>
              <ChevronRight className="size-4 shrink-0 text-copper" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
      {card.waiting.length > 0 && (
        <p className="border-t border-divider px-4 py-3 text-sm text-muted-foreground">
          等主管同意：{card.waiting.map((c) => `${dayLabel(c.date)} 改成${c.toWork ? "上班" : "不上班"}`).join("、")}
        </p>
      )}
    </section>
  );
}

