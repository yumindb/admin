import Link from "next/link";
import { todayLocalDate } from "@/lib/daily-log";
import { GRADES, LEVELS, gradeState, monthsAfter, payGrade, payLadder } from "@/lib/payroll/grades";
import { canProposeGrade, loadGradeChanges } from "@/lib/payroll/grades-data";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { requirePage } from "@/lib/perms/page";
import { createServiceClient } from "@/lib/supabase/server";
import { Empty } from "../../requests/ui";
import { GradeBoard, type GradePerson } from "./grade-board";

export const dynamic = "force-dynamic";

/**
 * 日薪職等(migration-2.67)。看得到的人:核定人、登記的會計與協理(payroll.totals)。
 * 協理讀不到薪資表(RLS),所以這一頁用 service role,權限先由 requirePage 擋。
 */
export default async function GradesPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { actor, perms } = await requirePage("/staff/grades");
  const ladderView = (await searchParams).view === "ladder";
  const db = createServiceClient();
  const today = todayLocalDate();
  const [peopleRes, payRes, changes, settings, canPropose] = await Promise.all([
    db.from("employees").select("id, full_name").eq("is_active", true).order("full_name"),
    db.from("employee_pay_profiles").select("id, user_id, employment_type, amount, effective_from, note, created_by, created_at"),
    loadGradeChanges(),
    loadPayrollSettings(db),
    canProposeGrade(actor),
  ]);
  const title = <h1 className="text-2xl font-semibold text-primary md:text-3xl">日薪職等</h1>;
  if (!changes) {
    return (
      <div className="mx-auto max-w-7xl space-y-6">
        {title}
        <Empty title="職等還沒啟用" text="資料庫更新後就可以用" />
      </div>
    );
  }

  const rules = settings.grades;
  const pays = (payRes.data ?? []) as PayProfile[];
  const people: GradePerson[] = (peopleRes.data ?? []).flatMap((p) => {
    const history = pays.filter((x) => x.user_id === p.id);
    const pay = payProfileOn(history, today);
    if (pay?.employment_type !== "daily") return [];
    const own = changes.filter((c) => c.employee_id === p.id);
    const state = gradeState(own);
    const derived = payGrade(pay.amount, rules);
    const dueOn = rules.months > 0 && derived?.next ? monthsAfter(pay.effective_from, rules.months) : null;
    return [
      {
        id: p.id as string,
        name: p.full_name as string,
        amount: pay.amount,
        since: pay.effective_from,
        dueOn,
        due: dueOn !== null && dueOn <= today,
        derived: derived && { text: derived.text, grade: derived.grade, next: derived.next?.amount ?? null },
        grade: state.grade,
        pending: state.pending,
        changes: own,
        // 調薪要「薪資金額」的權限;沒有的人連薪制的歷史都不送到瀏覽器
        payHistory: perms.has("payroll.money") ? history : null,
      },
    ];
  });
  const ladder = payLadder(rules);
  const tab = (on: boolean) =>
    `inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-4 text-sm ${
      on ? "border-accent font-semibold text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
    }`;

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-5">{title}</div>
      <nav className="mb-6 flex gap-1 border-b border-border" aria-label="日薪職等的分頁">
        <Link href="/staff/grades" aria-current={ladderView ? undefined : "page"} className={tab(!ladderView)}>
          每個人的職等
        </Link>
        <Link href="/staff/grades?view=ladder" aria-current={ladderView ? "page" : undefined} className={tab(ladderView)}>
          級距表
        </Link>
      </nav>
      {ladderView ? (
        ladder.length === 0 ? (
          <Empty title="級距還沒設定" text="到「薪資規則」的「日薪級距」填起薪和每一級加多少" />
        ) : (
          <Ladder ladder={ladder} people={people} />
        )
      ) : people.length === 0 ? (
        <Empty title="沒有日薪人員" text="薪制在「人員管理」設定" />
      ) : (
        <GradeBoard people={people} owner={actor.role === "owner"} canPropose={canPropose} hasLadder={ladder.length > 0} />
      )}
    </div>
  );
}

function Ladder({ ladder, people }: { ladder: ReturnType<typeof payLadder>; people: GradePerson[] }) {
  const steps = new Set(ladder.map((r) => r.amount));
  const off = people.filter((p) => !steps.has(p.amount));
  return (
    <div className="space-y-5">
      <div className="overflow-hidden rounded-md border border-border bg-card">
        <table className="w-full table-fixed text-base">
          <thead className="bg-surface text-sm text-muted-foreground">
            <tr>
              <th className="w-[34%] px-3 py-2.5 text-left font-medium sm:px-5">職等</th>
              {Array.from({ length: LEVELS }, (_, i) => (
                <th key={i} className="px-2 py-2.5 text-left font-medium sm:px-5">
                  {i + 1} 級
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-divider">
            {GRADES.map((g) => (
              <tr key={g.no} className="align-top">
                <th scope="row" className="px-3 py-3 text-left font-semibold text-primary sm:px-5">
                  T{g.no} {g.title}
                  <span className="block text-sm font-normal text-muted-foreground">{g.alias}</span>
                </th>
                {ladder
                  .filter((r) => r.grade === g.no)
                  .map((r) => (
                    <td key={r.level} className="px-2 py-3 sm:px-5">
                      <span className="tabular-nums text-foreground">{r.amount.toLocaleString("zh-TW")}</span>
                      <span className="block text-sm text-accent">
                        {people
                          .filter((p) => p.amount === r.amount)
                          .map((p) => p.name)
                          .join("、")}
                      </span>
                    </td>
                  ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {off.length > 0 && (
        <p className="text-base text-foreground">
          <span className="font-medium">不在級距上：</span>
          {off.map((p) => `${p.name}（${p.amount.toLocaleString("zh-TW")}）`).join("、")}
        </p>
      )}
    </div>
  );
}
