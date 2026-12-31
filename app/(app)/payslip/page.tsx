import Link from "next/link";
import { redirect } from "next/navigation";
import { tryGetActor } from "@/lib/auth/require-role";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { NextStepHint } from "@/components/next-step-hint";
import { links } from "@/lib/links";
import { isMonthKey } from "@/lib/payroll/work-hours-data";
import { listMySlipMonths, loadMyAttendance, loadMySlip } from "@/lib/payroll/payslip-data";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { PayslipView } from "./payslip-view";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ month?: string }>;

/**
 * 我的薪資單(D4,migration-2.50)。
 *
 * 只看自己的、只看會計已經在月結頁「確認鎖定」的月份 — 試算中的數字還會變,不給員工看。
 * 讀的是鎖定當下存的快照,跟會計那邊的月結頁、Excel 是同一份。
 * 不檢查角色:登入的人都能開,沒有薪資單就顯示說明(核定人、審閱人通常不在點名名單上)。
 */
export default async function MyPayslipPage({ searchParams }: { searchParams: SearchParams }) {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");

  const sp = await searchParams;
  const supabase = await createClient();
  const { months } = await listMySlipMonths(supabase, actor.id);

  const heading = (
    <header className="mb-5">
      <nav className="mb-2 text-sm text-muted-foreground">
        <Link href="/me" className="inline-flex min-h-11 items-center hover:text-accent">← 我的資料</Link>
      </nav>
      <h1 className="text-2xl font-semibold tracking-wide text-primary md:text-3xl">我的薪資單</h1>
      <p className="mt-1 text-sm text-muted-foreground">會計每個月結算之後，那個月的明細會出現在這裡。</p>
    </header>
  );

  if (months.length === 0) {
    return (
      <div className="mx-auto max-w-7xl">
        {heading}
        <NextStepHint title="還沒有薪資單">
          會計結算完一個月、按下鎖定之後，你那個月的薪資明細就會出現在這裡，系統也會發一則消息（右上角的鈴鐺）通知你。
        </NextStepHint>
      </div>
    );
  }

  const wanted = isMonthKey(sp.month) ? sp.month : null;
  const month = wanted && months.some((m) => m.pay_month === wanted) ? wanted : months[0].pay_month;

  const [found, attendance, settings] = await Promise.all([
    loadMySlip(supabase, actor.id, month),
    loadMyAttendance(supabase, actor.id, month),
    loadPayrollSettings(createServiceClient()),
  ]);

  return (
    <div className="mx-auto max-w-7xl">
      {heading}

      {months.length > 1 && (
        <nav aria-label="選月份" className="-mx-4 mb-5 overflow-x-auto px-4 md:mx-0 md:px-0">
          <ul className="flex w-max gap-2">
            {months.map((m) => {
              const active = m.pay_month === month;
              return (
                <li key={m.pay_month}>
                  <Link
                    href={links.payslip(m.pay_month)}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex min-h-11 items-center rounded-full border px-4 text-sm tabular-nums transition-colors ${
                      active
                        ? "border-primary bg-primary font-medium text-primary-foreground"
                        : "border-border bg-surface text-foreground hover:border-copper"
                    }`}
                  >
                    {monthLabel(m.pay_month)}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      {found ? (
        <PayslipView
          month={month}
          slip={found.slip}
          closedAt={found.closedAt}
          payday={settings.payday.day_of_month}
          attendance={attendance}
        />
      ) : (
        <NextStepHint tone="warning" title="讀不到這個月的薪資單">
          可能會計剛好重新開啟這個月在修改。過一陣子再來看，或問一下會計。
        </NextStepHint>
      )}
    </div>
  );
}

/** 2026-11 → 「2026 年 11 月」;今年的省略年份 */
function monthLabel(month: string): string {
  const [y, m] = month.split("-");
  const thisYear = new Date().toLocaleString("en-CA", { timeZone: "Asia/Taipei", year: "numeric" });
  return y === thisYear ? `${Number(m)} 月` : `${y} 年 ${Number(m)} 月`;
}
