import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { nextMonth } from "@/lib/payroll/shift-plan";

const step = "inline-flex size-11 items-center justify-center rounded-md border border-border bg-white text-muted-foreground";

/** 換月份;只能在 first 到 last 之間 */
export function MonthSteps({ month, first, last, href }: { month: string; first: string; last: string; href: (month: string) => string }) {
  const arrow = (to: string, on: boolean, name: string, Icon: typeof ChevronLeft) =>
    on ? (
      <Link href={href(to)} className={`${step} hover:border-copper hover:text-foreground`} aria-label={name}>
        <Icon className="size-5" aria-hidden />
      </Link>
    ) : (
      <span className={`${step} pointer-events-none opacity-40`} aria-hidden>
        <Icon className="size-5" />
      </span>
    );
  return (
    <div className="mb-5 flex items-center gap-3">
      {arrow(nextMonth(month, -1), month > first, "上個月", ChevronLeft)}
      <p className="min-w-32 text-center text-lg font-semibold text-primary">
        {month.slice(0, 4)} 年 {Number(month.slice(5))} 月
      </p>
      {arrow(nextMonth(month), month < last, "下個月", ChevronRight)}
    </div>
  );
}
