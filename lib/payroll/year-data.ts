import { createServiceClient } from "@/lib/supabase/server";
import { insuredCompanyOn } from "./insured";
import { loadInsuredRows, loadLiveSlips } from "./month-close-data";
import { parseSlip, type Slip } from "./month-close";
import { yearMonths, type YearBy, type YearMonth } from "./year";
import { monthRange } from "./work-hours-data";

/** 沒鎖定的月份最多試算幾個(每一個都要重算整個月,太多會很慢) */
const MAX_TRIAL = 3;

/**
 * 年度薪資總表的資料。用 service role,**呼叫前要先驗過 payroll.totals**(會計、協理不一定讀得到薪資表)。
 * 鎖定的月份讀快照;最近幾個沒鎖定、已經有點名的月份即時試算。
 */
export async function loadYear(
  year: number,
  by: YearBy,
  today: string,
): Promise<{ months: YearMonth[]; dates: Map<string, { hired: string | null; left: string | null }> }> {
  const db = createServiceClient();
  const keys = yearMonths(year, by);
  const thisMonth = today.slice(0, 7);
  const [runs, people, insured] = await Promise.all([
    db.from("pay_runs").select("id, pay_month").eq("status", "closed").in("pay_month", keys),
    db.from("employees").select("id, company, hired_on, left_on"),
    loadInsuredRows(),
  ]);
  if (runs.error) throw new Error("讀取月結失敗：" + runs.error.message);
  const monthOfRun = new Map((runs.data ?? []).map((r) => [r.id as string, r.pay_month as string]));
  const open = keys.filter((m) => m <= thisMonth && ![...monthOfRun.values()].includes(m));
  const trial = open.slice(-MAX_TRIAL);

  const [closed, ...live] = await Promise.all([
    loadSnapshots([...monthOfRun.keys()]),
    ...trial.map(async (m) => {
      const { from, to } = monthRange(m);
      const { count } = await db
        .from("attendance_days")
        .select("user_id", { count: "exact", head: true })
        .gte("work_date", from)
        .lte("work_date", to);
      return count ? (await loadLiveSlips(db, m, today)).slips : null;
    }),
  ]);

  // 早期鎖定的薪資單沒有記公司:用那個月月底投保的公司補
  const companyOf = new Map((people.data ?? []).map((p) => [p.id as string, (p.company as string | null) ?? null]));
  const withCompany = (month: string, slips: Slip[]) =>
    slips.map((s) =>
      s.company
        ? s
        : {
            ...s,
            company: insuredCompanyOn(
              insured.filter((r) => r.employee_id === s.user_id),
              monthRange(month).to,
              companyOf.get(s.user_id) ?? null,
            ),
          },
    );

  const months = keys.map((month): YearMonth => {
    const run = [...monthOfRun].find(([, m]) => m === month)?.[0];
    if (run) return { month, state: "closed", slips: withCompany(month, closed.get(run) ?? []) };
    if (month > thisMonth) return { month, state: "later", slips: [] };
    const i = trial.indexOf(month);
    if (i < 0) return { month, state: "skipped", slips: [] };
    const slips = live[i];
    return slips ? { month, state: "trial", slips } : { month, state: "empty", slips: [] };
  });
  const dates = new Map(
    (people.data ?? []).map((p) => [p.id as string, { hired: (p.hired_on as string | null) ?? null, left: (p.left_on as string | null) ?? null }]),
  );
  return { months, dates };
}

async function loadSnapshots(runIds: string[]): Promise<Map<string, Slip[]>> {
  const out = new Map<string, Slip[]>();
  if (runIds.length === 0) return out;
  // 一年最多 12 個月 × 幾十人,不會超過單次 1000 筆
  const { data, error } = await createServiceClient().from("pay_slips").select("run_id, detail").in("run_id", runIds).limit(1000);
  if (error) throw new Error("讀取薪資單失敗：" + error.message);
  for (const r of data ?? []) {
    const slip = parseSlip(r.detail);
    if (slip) (out.get(r.run_id as string) ?? out.set(r.run_id as string, []).get(r.run_id as string)!).push(slip);
  }
  return out;
}
