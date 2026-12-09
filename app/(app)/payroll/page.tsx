import Link from "next/link";
import { redirect } from "next/navigation";
import { Banknote, CalendarDays, ClipboardCheck, ListPlus, Settings2, Users } from "lucide-react";
import { tryGetActor } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { hasPayrollAccess } from "@/lib/payroll/access";
import {
  describePayProfile,
  payProfileOn,
  type PayProfile,
} from "@/lib/payroll/pay-profiles";
import { todayLocalDate } from "@/lib/daily-log";
import { getCompanyShort } from "@/lib/companies";
import { NextStepHint } from "@/components/next-step-hint";

export const dynamic = "force-dynamic";

const ROLE_LABEL: Record<string, string> = {
  owner: "老闆",
  reviewer: "審閱人",
  office_staff: "辦公室助理",
  site_supervisor: "工地主任",
  field_assistant: "現場人員",
};

/**
 * /payroll 入口:規則設定、假日行事曆、人員薪制總覽。
 * 每月三步驟:出勤登記(D1)→ 加減項與勞健保(D2)→ 月結(D3)。員工薪資單(D4)還沒做。
 *
 * 進得來的人:office_staff / owner。薪制金額那段只給 hasPayrollAccess 的人。
 */
export default async function PayrollHomePage() {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  if (actor.role !== "office_staff" && actor.role !== "owner") redirect("/");

  const payrollAccess = await hasPayrollAccess(actor);
  const supabase = await createClient();

  type Row = {
    id: string;
    full_name: string;
    role: string;
    company: string | null;
    current: PayProfile | null;
    upcoming: PayProfile | null;
  };
  let rows: Row[] = [];
  let tableMissing = false;

  if (payrollAccess) {
    const today = todayLocalDate();
    const [{ data: profiles }, payRes] = await Promise.all([
      supabase
        .from("profiles")
        .select("id, full_name, role, company")
        .eq("is_active", true)
        .neq("role", "reviewer")
        .order("role")
        .order("full_name"),
      supabase
        .from("employee_pay_profiles")
        .select("id, user_id, employment_type, amount, effective_from, note, created_by, created_at"),
    ]);
    if (payRes.error) {
      tableMissing = true;
    }
    const byUser = new Map<string, PayProfile[]>();
    for (const p of (payRes.data ?? []) as PayProfile[]) {
      (byUser.get(p.user_id) ?? byUser.set(p.user_id, []).get(p.user_id)!).push(p);
    }
    rows = (profiles ?? []).map((p) => {
      const list = byUser.get(p.id as string) ?? [];
      const current = payProfileOn(list, today);
      const upcoming =
        list
          .filter((x) => x.effective_from > today)
          .sort((a, b) => (a.effective_from < b.effective_from ? -1 : 1))[0] ?? null;
      return {
        id: p.id as string,
        full_name: p.full_name as string,
        role: p.role as string,
        company: p.company as string | null,
        current,
        upcoming,
      };
    });
  }

  const unsetCount = rows.filter((r) => !r.current && !r.upcoming).length;

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-8">
        <h1 className="text-2xl font-semibold tracking-wide text-primary md:text-3xl">薪資</h1>
        <p className="mt-1.5 text-base text-muted-foreground">每個月照這三步走：每天點名、月底確認加減項、結算發薪。</p>
      </div>

      {/* 每月三步驟 */}
      <ol className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <StepCard
          step={1}
          when="每天"
          href="/payroll/attendance"
          cta="開始點名"
          title="出勤登記"
          description="每人每天全天、半天或沒來，去了哪個工地、加班幾小時。算薪水只看這張表。"
          icon={<ClipboardCheck className="size-5" strokeWidth={1.75} />}
        />
        <StepCard
          step={2}
          when="月底"
          href="/payroll/items"
          cta="確認加減項"
          title="加減項與勞健保"
          description="伙食津貼、技能加給這些固定項目，加上當月的運動津貼、借支、代墊，勞健保照級距帶入。"
          icon={<ListPlus className="size-5" strokeWidth={1.75} />}
        />
        <StepCard
          step={3}
          when="發薪前"
          href="/payroll/close"
          cta="結算上個月"
          title="月結"
          description="出勤天數乘日薪或底薪，加加班費與各項加減、扣勞健保。逐一看過後鎖定，下載 Excel 發薪。"
          icon={<Banknote className="size-5" strokeWidth={1.75} />}
        />
      </ol>

      {/* 設定:不常動的東西收在這裡 */}
      <section className="mt-10">
        <h2 className="mb-3 text-sm font-semibold tracking-wider text-primary">設定</h2>
        <div className="divide-y divide-divider overflow-hidden rounded-md border border-border bg-card">
          <SettingRow
            href="/staff"
            icon={<Users className="size-4" strokeWidth={1.75} />}
            title="人員薪制"
            description={payrollAccess ? "每個人是月薪還是日薪、金額多少。在人員管理頁按「薪制」設定" : "每個人的月薪或日薪。要核定人授權「可處理薪資」才看得到金額"}
          />
          <SettingRow
            href="/payroll/settings"
            icon={<Settings2 className="size-4" strokeWidth={1.75} />}
            title="薪資規則"
            description="加班怎麼算、季獎金門檻、發薪日"
          />
          <SettingRow
            href="/payroll/holidays"
            icon={<CalendarDays className="size-4" strokeWidth={1.75} />}
            title="假日行事曆"
            description="國定假日、補假、補班日"
          />
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          其他工具：
          <Link href="/schedule" className="underline-offset-4 hover:text-accent hover:underline">排班表</Link>
          <span className="mx-1.5">・</span>
          <Link href="/reports/work-hours" className="underline-offset-4 hover:text-accent hover:underline">打卡工時對帳</Link>
          <span className="ml-1.5">（裕民目前用每日點名，這兩個先備著）</span>
        </p>
      </section>


      {payrollAccess && (
        <section className="mt-8">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-semibold text-primary">
                <Banknote className="size-5" strokeWidth={1.75} />
                人員薪制總覽
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                啟用中的帳號 {rows.length} 位
                {unsetCount > 0 ? `,還有 ${unsetCount} 位沒設定薪制` : ",全部都設定好了"}。
              </p>
            </div>
            <Link
              href="/staff"
              className="text-sm text-primary underline-offset-4 hover:text-accent hover:underline"
            >
              到人員管理設定 →
            </Link>
          </div>

          {tableMissing ? (
            <NextStepHint tone="warning" title="薪制資料表還沒建立">
              migration-2.40 尚未在資料庫執行,先跟 Evelyn 說一聲。規則設定頁在那之前也只會顯示預設值。
            </NextStepHint>
          ) : (
            <div className="overflow-x-auto rounded-md border border-border bg-card">
              <table className="w-full text-sm">
                <thead className="bg-background/60 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">姓名</th>
                    <th className="px-4 py-2.5 font-medium">角色</th>
                    <th className="px-4 py-2.5 font-medium">公司</th>
                    <th className="px-4 py-2.5 font-medium">目前薪制</th>
                    <th className="px-4 py-2.5 font-medium">生效日</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-divider">
                  {rows.map((r) => (
                    <tr key={r.id} className="hover:bg-background/40">
                      <td className="px-4 py-2.5 font-medium text-primary">{r.full_name}</td>
                      <td className="px-4 py-2.5 text-muted-foreground">
                        {ROLE_LABEL[r.role] ?? r.role}
                      </td>
                      <td className="px-4 py-2.5 text-muted-foreground">
                        {getCompanyShort(r.company) || "—"}
                      </td>
                      <td className="px-4 py-2.5">
                        {r.current ? (
                          <span className="text-foreground">{describePayProfile(r.current)}</span>
                        ) : r.upcoming ? (
                          <span className="text-muted-foreground">
                            {describePayProfile(r.upcoming)}（{r.upcoming.effective_from} 起）
                          </span>
                        ) : (
                          <span className="inline-flex rounded-full border border-warning-line bg-warning-soft px-2 py-0.5 text-xs text-warning-strong">
                            未設定
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-muted-foreground">
                        {r.current?.effective_from ?? "—"}
                      </td>
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">
                        沒有啟用中的人員
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {!payrollAccess && (
        <NextStepHint tone="muted" className="mt-8">
          規則與假日你可以改;薪資金額、月結要由核定人在人員管理頁把你的帳號勾成「可處理薪資」才看得到。
        </NextStepHint>
      )}
    </div>
  );
}

function StepCard({
  step,
  when,
  title,
  description,
  icon,
  href,
  cta,
}: {
  step: number;
  when: string;
  title: string;
  description: string;
  icon: React.ReactNode;
  href?: string;
  cta?: string;
}) {
  const body = (
    <>
      <div className="flex items-center justify-between">
        <span className="flex items-baseline gap-2">
          <span className={`font-serif text-3xl font-semibold tabular-nums ${href ? "text-accent" : "text-faint"}`}>{step}</span>
          <span className="text-xs tracking-wider text-muted-foreground">{when}</span>
        </span>
        <span className={href ? "text-primary transition-colors group-hover:text-accent" : "text-faint"}>{icon}</span>
      </div>
      <h3 className={`mt-4 text-lg font-semibold ${href ? "text-primary group-hover:text-accent" : "text-muted-foreground"}`}>{title}</h3>
      <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{description}</p>
      <div className="mt-4 text-sm">
        {href ? (
          <span className="font-medium text-primary group-hover:text-accent">{cta ?? "前往"} →</span>
        ) : (
          <span className="rounded-full border border-border bg-background px-2.5 py-0.5 text-xs text-muted-foreground">製作中</span>
        )}
      </div>
    </>
  );
  return (
    <li className="list-none">
      {href ? (
        <Link href={href} className="group block h-full rounded-md border border-border bg-card p-6 transition-colors hover:border-accent">
          {body}
        </Link>
      ) : (
        <div className="h-full rounded-md border border-dashed border-border bg-card/60 p-6">{body}</div>
      )}
    </li>
  );
}

function SettingRow({
  href,
  icon,
  title,
  description,
}: {
  href: string;
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <Link href={href} className="group flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-surface">
      <span className="text-muted-foreground group-hover:text-accent">{icon}</span>
      <span className="w-28 shrink-0 text-sm font-medium text-primary group-hover:text-accent">{title}</span>
      <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{description}</span>
      <span className="text-faint group-hover:text-accent">→</span>
    </Link>
  );
}
