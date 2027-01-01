"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LEAVE_TYPE_LABEL } from "@/lib/leave";
import { maxWorkDays } from "@/lib/payroll/new-pay";
import {
  PAYROLL_SECTION_LABEL,
  WEEKDAY_LABEL,
  type DayOffRules,
  type DayPayRules,
  type InsuranceRules,
  type LateRules,
  type LeaveLimits,
  type LeavePayRatios,
  type NewPayRules,
  type OvertimeRules,
  type PaydayRules,
  type PayrollSettingSection,
  type PayrollSettings,
  type RequestRules,
  type TrainingRules,
  type GradeRules,
  type WorkRules,
} from "@/lib/payroll/settings";
import type { LeaveType } from "@/lib/types";
import { savePayrollSettingAction } from "../actions";

/** 不用設的:補休是拿加班換的,一律全薪;留職停薪、臨時不能來本來就沒有薪水 */
const LEAVE_TYPES = (Object.keys(LEAVE_TYPE_LABEL) as LeaveType[]).filter(
  (t) => t !== "comp" && t !== "unpaid" && t !== "absence",
);

/* ------------------------------------------------------------------ */
/* 小元件                                                              */
/* ------------------------------------------------------------------ */

/**
 * 數字欄位:內部用字串,讓使用者可以打到一半(例如「1.」);
 * 只有能 parse 成數字時才往外送。
 */
function NumField({
  id,
  label,
  value,
  onChange,
  suffix,
  help,
  step = "any",
  min,
  error,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (n: number) => void;
  suffix?: string;
  help?: string;
  step?: string;
  min?: number;
  error?: string;
}) {
  const [text, setText] = useState(String(value));
  // 父層換了值(例如儲存後回填 parse 過的 1.340 → 1.34)才同步顯示;
  // 在 render 期間調整 state,不用 effect(避免多一輪 render)
  const [lastValue, setLastValue] = useState(value);
  if (value !== lastValue) {
    setLastValue(value);
    if (Number(text) !== value) setText(String(value));
  }
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <div className="mt-1 flex items-center gap-2">
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          step={step}
          min={min}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value.trim() !== "" && Number.isFinite(n)) onChange(n);
          }}
          className={`h-10 max-w-[10rem] md:h-10 ${error ? "border-danger-line" : ""}`}
        />
        {suffix && <span className="shrink-0 text-sm text-muted-foreground">{suffix}</span>}
      </div>
      {error ? (
        <p className="mt-1 text-xs text-destructive">{error}</p>
      ) : help ? (
        <p className="mt-1 text-xs text-muted-foreground">{help}</p>
      ) : null}
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  label,
  help,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  help?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 size-5 shrink-0 accent-primary"
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        {help && <span className="block text-xs text-muted-foreground">{help}</span>}
      </span>
    </label>
  );
}

type Errors = Record<string, string[]> | undefined;

function SectionCard({
  section,
  description,
  value,
  children,
  onSaved,
  lockedNote,
}: {
  section: PayrollSettingSection;
  description: string;
  value: unknown;
  children: (errors: Errors) => React.ReactNode;
  onSaved?: () => void;
  /** 有值 = 這個人只能看,寫誰能改 */
  lockedNote?: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [errors, setErrors] = useState<Errors>(undefined);

  function save() {
    startTransition(async () => {
      const res = await savePayrollSettingAction({ section, value });
      if (res.ok) {
        setErrors(undefined);
        toast.success(`已儲存「${PAYROLL_SECTION_LABEL[section]}」`);
        onSaved?.();
        router.refresh();
      } else {
        setErrors(res.fieldErrors);
        toast.error(res.error);
      }
    });
  }

  return (
    <section className="rounded-md border border-border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-divider px-5 py-4">
        <div>
          <h2 className="text-base font-semibold text-primary">{PAYROLL_SECTION_LABEL[section]}</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
        </div>
        {lockedNote ? (
          <span className="text-sm text-muted-foreground">{lockedNote}</span>
        ) : (
          <Button type="button" onClick={save} disabled={isPending} size="sm">
            {isPending ? "儲存中…" : "儲存這一組"}
          </Button>
        )}
      </div>
      <fieldset disabled={!!lockedNote} className="min-w-0 space-y-4 px-5 py-4">
        {children(errors)}
      </fieldset>
    </section>
  );
}

function firstError(errors: Errors, key: string): string | undefined {
  return errors?.[key]?.[0];
}

/* ------------------------------------------------------------------ */
/* 分段倍率表(平日 / 休息日共用)                                        */
/* ------------------------------------------------------------------ */

function TierEditor({
  title,
  help,
  tiers,
  onChange,
  prefix,
  errors,
}: {
  title: string;
  help: string;
  tiers: { hours: number; multiplier: number }[];
  onChange: (t: { hours: number; multiplier: number }[]) => void;
  prefix: string;
  errors: Errors;
}) {
  // 每一段的起點小時 = 前面幾段的累計
  const starts = tiers.reduce<number[]>((acc, t, i) => {
    acc.push(i === 0 ? 0 : acc[i - 1] + tiers[i - 1].hours);
    return acc;
  }, []);
  return (
    <div>
      <div className="text-sm font-medium text-foreground">{title}</div>
      <p className="mb-2 text-xs text-muted-foreground">{help}</p>
      <div className="space-y-2">
        {tiers.map((t, i) => {
          const from = starts[i];
          const to = from + t.hours;
          return (
            <div
              key={i}
              className="flex flex-wrap items-center gap-2 rounded-md border border-divider bg-white px-3 py-2"
            >
              <span className="w-28 shrink-0 text-xs text-muted-foreground">
                第 {from + 1}–{to} 小時
              </span>
              <NumField
                id={`${prefix}-h-${i}`}
                label="涵蓋"
                value={t.hours}
                min={0}
                onChange={(n) => onChange(tiers.map((x, j) => (j === i ? { ...x, hours: n } : x)))}
                suffix="小時"
                error={firstError(errors, `${prefix}.${i}.hours`)}
              />
              <NumField
                id={`${prefix}-m-${i}`}
                label="倍率"
                value={t.multiplier}
                step="0.01"
                min={1}
                onChange={(n) =>
                  onChange(tiers.map((x, j) => (j === i ? { ...x, multiplier: n } : x)))
                }
                suffix="× 時薪"
                error={firstError(errors, `${prefix}.${i}.multiplier`)}
              />
              {tiers.length > 1 && (
                <button
                  type="button"
                  onClick={() => onChange(tiers.filter((_, j) => j !== i))}
                  className="ml-auto inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-destructive hover:bg-danger-soft"
                >
                  <Trash2 className="size-3" /> 移除
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        onClick={() => onChange([...tiers, { hours: 2, multiplier: 2 }])}
        className="mt-2 inline-flex items-center gap-1 rounded-md border border-border bg-white px-2.5 py-1 text-xs text-foreground hover:border-accent hover:text-accent"
      >
        <Plus className="size-3" /> 再加一段
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 主表單                                                              */
/* ------------------------------------------------------------------ */

type RestrictedKey = "requests" | "training" | "grades" | "leave_pay_ratios" | "leave_limits";

export function PayrollSettingsForm({
  initial,
  restricted,
  holidays,
  canEditPay,
}: {
  initial: Omit<PayrollSettings, RestrictedKey>;
  /** 只有核定人、能處理薪資的人拿得到;其他人是 null */
  restricted: Pick<PayrollSettings, RestrictedKey> | null;
  holidays: readonly string[];
  /** 核定人,或能處理薪資的人 */
  canEditPay: boolean;
}) {
  const [work, setWork] = useState<WorkRules>(initial.work_rules);
  const [ot, setOt] = useState<OvertimeRules>(initial.overtime);
  const [late, setLate] = useState<LateRules>(initial.late);
  const [payday, setPayday] = useState<PaydayRules>(initial.payday);
  const [dayOff, setDayOff] = useState<DayOffRules>(initial.day_off);
  const [insurance, setInsurance] = useState<InsuranceRules>(initial.insurance);
  const [dayPay, setDayPay] = useState<DayPayRules>(initial.day_pay);
  const [newPay, setNewPay] = useState<NewPayRules>(initial.new_pay);
  // 級距用一格文字編輯(逗號或換行分隔),存的時候轉回數字陣列
  const [gradesText, setGradesText] = useState(() => initial.insurance.grades.join("、"));
  const insuranceValue: InsuranceRules = {
    ...insurance,
    grades: [
      ...new Set(
        gradesText
          .split(/[^0-9]+/)
          .map((t) => Number(t))
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    ].sort((a, b) => a - b),
  };

  return (
    <div className="space-y-6">
      <NewPayCard value={newPay} onChange={setNewPay} holidays={holidays} canEdit={canEditPay} />

      {restricted && (
        <>
          <RequestsCard initial={restricted.requests} />
          <TrainingCard initial={restricted.training} />
          <GradesCard initial={restricted.grades} />
          <LeaveRatiosCard initial={restricted.leave_pay_ratios} />
          <LeaveLimitsCard initial={restricted.leave_limits} />
        </>
      )}

      <SectionCard
        section="work_rules"
        description="正常工時、換算時薪的除數、自動扣休息、加班計算單位"
        value={work}
      >
        {(errors) => (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <NumField
              id="daily_hours"
              label="每日正常工時"
              value={work.daily_hours}
              onChange={(n) => setWork({ ...work, daily_hours: n })}
              suffix="小時"
              help="超過這個時數的部分算加班"
              error={firstError(errors, "daily_hours")}
            />
            <NumField
              id="weekly_days"
              label="每週工作日數"
              value={work.weekly_days}
              step="1"
              onChange={(n) => setWork({ ...work, weekly_days: n })}
              suffix="天"
              error={firstError(errors, "weekly_days")}
            />
            <NumField
              id="monthly_divisor_days"
              label="月薪換時薪的除數"
              value={work.monthly_divisor_days}
              onChange={(n) => setWork({ ...work, monthly_divisor_days: n })}
              suffix="天"
              help="時薪 = 月薪 ÷ 這個數 ÷ 每日正常工時（勞動部慣例 30）"
              error={firstError(errors, "monthly_divisor_days")}
            />
            <NumField
              id="ot_unit_minutes"
              label="加班計算單位"
              value={work.ot_unit_minutes}
              step="1"
              onChange={(n) => setWork({ ...work, ot_unit_minutes: n })}
              suffix="分鐘"
              help="1 = 以分計、不捨去（法規要求）；30 = 以半小時為單位"
              error={firstError(errors, "ot_unit_minutes")}
            />
            <NumField
              id="auto_break_after_hours"
              label="單段工作超過幾小時自動扣休息"
              value={work.auto_break_after_hours}
              onChange={(n) => setWork({ ...work, auto_break_after_hours: n })}
              suffix="小時"
              help="沒有排班別時用;0 = 不自動扣"
              error={firstError(errors, "auto_break_after_hours")}
            />
            <NumField
              id="auto_break_minutes"
              label="自動扣的休息時間"
              value={work.auto_break_minutes}
              step="1"
              onChange={(n) => setWork({ ...work, auto_break_minutes: n })}
              suffix="分鐘"
              error={firstError(errors, "auto_break_minutes")}
            />
            <NumField
              id="monthly_ot_cap_hours"
              label="每月加班上限"
              value={work.monthly_ot_cap_hours}
              onChange={(n) => setWork({ ...work, monthly_ot_cap_hours: n })}
              suffix="小時"
              help="超過只在月結頁警告，不會擋"
              error={firstError(errors, "monthly_ot_cap_hours")}
            />
          </div>
        )}
      </SectionCard>

      <SectionCard
        section="overtime"
        description="平日延長、休息日、例假日與國定假日出勤怎麼算"
        value={ot}
      >
        {(errors) => (
          <div className="space-y-5">
            <TierEditor
              title="平日加班（超過每日正常工時之後）"
              help="勞基法：前 2 小時加給 1/3（×1.34），再 2 小時加給 2/3（×1.67）"
              tiers={ot.weekday_tiers}
              onChange={(t) => setOt({ ...ot, weekday_tiers: t })}
              prefix="weekday_tiers"
              errors={errors}
            />
            <TierEditor
              title="休息日出勤（從第 1 小時起算）"
              help="勞基法：前 2 小時 ×1.34，第 3–8 小時 ×1.67，第 9–12 小時 ×2.67"
              tiers={ot.rest_day_tiers}
              onChange={(t) => setOt({ ...ot, rest_day_tiers: t })}
              prefix="rest_day_tiers"
              errors={errors}
            />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <NumField
                id="holiday_multiplier"
                label="例假日 / 國定假日出勤倍率"
                value={ot.holiday_multiplier}
                step="0.01"
                onChange={(n) => setOt({ ...ot, holiday_multiplier: n })}
                suffix="× 時薪"
                help="勞基法：加發一日工資（×2）"
                error={firstError(errors, "holiday_multiplier")}
              />
              <div>
                <Label htmlFor="rest_day_weekday">休息日是</Label>
                <select
                  id="rest_day_weekday"
                  value={ot.rest_day_weekday}
                  onChange={(e) => setOt({ ...ot, rest_day_weekday: Number(e.target.value) })}
                  className="mt-1 h-10 w-full max-w-[10rem] rounded-md border border-border bg-white px-3 text-sm"
                >
                  {Object.entries(WEEKDAY_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-muted-foreground">一週 5 日制的第 6 天</p>
              </div>
              <div>
                <Label htmlFor="regular_off_weekday">例假日是</Label>
                <select
                  id="regular_off_weekday"
                  value={ot.regular_off_weekday}
                  onChange={(e) => setOt({ ...ot, regular_off_weekday: Number(e.target.value) })}
                  className="mt-1 h-10 w-full max-w-[10rem] rounded-md border border-border bg-white px-3 text-sm"
                >
                  {Object.entries(WEEKDAY_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-muted-foreground">餐飲店休可以改成別天</p>
              </div>
            </div>
          </div>
        )}
      </SectionCard>

      <SectionCard section="late" description="只扣月薪人員；會計在「加減項」按了才會扣" value={late}>
        {(errors) => (
          <div className="space-y-4">
            <Toggle checked={late.enabled} onChange={(v) => setLate({ ...late, enabled: v })} label="遲到要扣薪" />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <NumField
                id="free_times"
                label="一個月幾次以內不扣"
                value={late.free_times}
                step="1"
                min={0}
                onChange={(n) => setLate({ ...late, free_times: n })}
                suffix="次"
                error={firstError(errors, "free_times")}
              />
              <NumField
                id="free_each"
                label="而且每次不超過"
                value={late.free_each}
                step="1"
                min={0}
                onChange={(n) => setLate({ ...late, free_each: n })}
                suffix="分鐘"
                help="超過其中一項，扣掉這些寬限後照分鐘扣"
                error={firstError(errors, "free_each")}
              />
              <NumField
                id="grace_minutes"
                label="工時對帳的寬限"
                value={late.grace_minutes}
                step="1"
                min={0}
                onChange={(n) => setLate({ ...late, grace_minutes: n })}
                suffix="分鐘"
                help="只影響「工時對帳」報表標不標遲到"
                error={firstError(errors, "grace_minutes")}
              />
            </div>
          </div>
        )}
      </SectionCard>

      <SectionCard section="day_off" description="日薪人員怎麼排班，其他人要不要標「這天不能上」" value={dayOff}>
        {(errors) => (
          <div className="space-y-4">
            <Toggle
              checked={dayOff.self_plan}
              onChange={(v) => setDayOff({ ...dayOff, self_plan: v })}
              label="日薪人員每個月自己排班"
              help="本人排、主管確認才算數；確認後要改，雙方同意。關掉後由辦公室在「排班」排"
            />
            <Toggle
              checked={dayOff.enabled}
              onChange={(v) => setDayOff({ ...dayOff, enabled: v })}
              label="開放員工標排休"
              help="給不用自己排班的人。關掉後打卡頁不顯示排休卡；已標的保留"
            />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <NumField
                id="monthly_cap"
                label="每月上限"
                value={dayOff.monthly_cap}
                step="1"
                onChange={(n) => setDayOff({ ...dayOff, monthly_cap: n })}
                suffix="天"
                help="0 = 不限制；餐飲常設 4–8"
                error={firstError(errors, "monthly_cap")}
              />
              <NumField
                id="deadline_day"
                label="截止日"
                value={dayOff.deadline_day}
                step="1"
                onChange={(n) => setDayOff({ ...dayOff, deadline_day: n })}
                suffix="號前標下個月"
                help="0 = 不限制；例如 20 → 9/20 之後不能再標 10 月"
                error={firstError(errors, "deadline_day")}
              />
              <NumField
                id="min_days_ahead"
                label="至少提前"
                value={dayOff.min_days_ahead}
                step="1"
                onChange={(n) => setDayOff({ ...dayOff, min_days_ahead: n })}
                suffix="天"
                help="1 = 明天起可標，今天不行"
                error={firstError(errors, "min_days_ahead")}
              />
            </div>
          </div>
        )}
      </SectionCard>

      <SectionCard
        section="insurance"
        description="員工自付的勞保、健保怎麼算。每個人的投保級距在「加減項與勞健保」頁設定；這裡是全公司共用的費率"
        value={insuranceValue}
      >
        {(errors) => (
          <div className="space-y-5">
            <div>
              <div className="mb-2 text-sm font-medium text-foreground">勞保</div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <NumField
                  id="labor_rate_pct"
                  label="普通事故費率"
                  value={insurance.labor_rate_pct}
                  onChange={(n) => setInsurance({ ...insurance, labor_rate_pct: n })}
                  suffix="%"
                  error={firstError(errors, "labor_rate_pct")}
                />
                <NumField
                  id="employment_rate_pct"
                  label="就業保險費率"
                  value={insurance.employment_rate_pct}
                  onChange={(n) => setInsurance({ ...insurance, employment_rate_pct: n })}
                  suffix="%"
                  error={firstError(errors, "employment_rate_pct")}
                />
                <NumField
                  id="labor_employee_share_pct"
                  label="員工負擔"
                  value={insurance.labor_employee_share_pct}
                  onChange={(n) => setInsurance({ ...insurance, labor_employee_share_pct: n })}
                  suffix="%"
                  error={firstError(errors, "labor_employee_share_pct")}
                />
                <NumField
                  id="labor_max_salary"
                  label="投保薪資上限"
                  value={insurance.labor_max_salary}
                  step="1"
                  onChange={(n) => setInsurance({ ...insurance, labor_max_salary: n })}
                  suffix="元"
                  help="超過的以這個數計"
                  error={firstError(errors, "labor_max_salary")}
                />
              </div>
            </div>
            <div>
              <div className="mb-2 text-sm font-medium text-foreground">健保</div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <NumField
                  id="health_rate_pct"
                  label="費率"
                  value={insurance.health_rate_pct}
                  onChange={(n) => setInsurance({ ...insurance, health_rate_pct: n })}
                  suffix="%"
                  error={firstError(errors, "health_rate_pct")}
                />
                <NumField
                  id="health_employee_share_pct"
                  label="員工負擔"
                  value={insurance.health_employee_share_pct}
                  onChange={(n) => setInsurance({ ...insurance, health_employee_share_pct: n })}
                  suffix="%"
                  error={firstError(errors, "health_employee_share_pct")}
                />
                <NumField
                  id="health_max_dependents"
                  label="眷屬最多計"
                  value={insurance.health_max_dependents}
                  step="1"
                  onChange={(n) => setInsurance({ ...insurance, health_max_dependents: n })}
                  suffix="口"
                  error={firstError(errors, "health_max_dependents")}
                />
              </div>
            </div>
            <div>
              <Label htmlFor="insurance_grades">投保級距（下拉選單的選項）</Label>
              <textarea
                id="insurance_grades"
                value={gradesText}
                onChange={(e) => setGradesText(e.target.value)}
                rows={3}
                className={`mt-1 w-full rounded-md border bg-white px-3 py-2 text-sm tabular-nums text-foreground focus:border-primary focus:outline-none ${
                  errors && Object.keys(errors).some((k) => k.startsWith("grades")) ? "border-danger-line" : "border-border"
                }`}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                用頓號、逗號或空白隔開。目前 {insuranceValue.grades.length} 個級距。基本工資調整或級距表改版時，把新的數字貼進來。
              </p>
            </div>
            <p className="text-xs text-muted-foreground">
              算法：勞保 = 投保薪資 × 普通事故費率 × 員工負擔 + 投保薪資 × 就保費率 × 員工負擔（各自四捨五入）；
              健保 = 投保薪資 × 費率 × 員工負擔（四捨五入）×（本人 + 眷屬人數）。預設是 2026 年的費率。
            </p>
          </div>
        )}
      </SectionCard>

      <SectionCard
        section="day_pay"
        description={`${monthText(newPay.start_month)}以前的月份，加班費怎麼算。月薪人員的日薪用「工時基本規則」的月薪除數換算`}
        value={dayPay}
      >
        {(errors) => (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <NumField
                id="ot_divisor"
                label="除以"
                value={dayPay.ot_divisor}
                step="0.01"
                onChange={(n) => setDayPay({ ...dayPay, ot_divisor: n })}
                error={firstError(errors, "ot_divisor")}
              />
              <NumField
                id="ot_multiplier"
                label="乘以"
                value={dayPay.ot_multiplier}
                step="0.01"
                onChange={(n) => setDayPay({ ...dayPay, ot_multiplier: n })}
                error={firstError(errors, "ot_multiplier")}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              加班費 = 無條件進位（日薪 ÷ {work.daily_hours} ÷ {dayPay.ot_divisor} × {dayPay.ot_multiplier} × 加班小時）。
              例：日薪 2,450、加班 1 小時 ={" "}
              {dayPay.ot_divisor > 0 && work.daily_hours > 0
                ? Math.ceil((2450 / work.daily_hours / dayPay.ot_divisor) * dayPay.ot_multiplier - 1e-6).toLocaleString("zh-TW")
                : "—"}{" "}
              元。改了只影響還沒鎖定的月份。
            </p>
          </div>
        )}
      </SectionCard>

      <SectionCard section="payday" description="每月幾號發上個月薪資（季獎金也跟著這天）" value={payday}>
        {(errors) => (
          <NumField
            id="day_of_month"
            label="發薪日"
            value={payday.day_of_month}
            step="1"
            onChange={(n) => setPayday({ day_of_month: n })}
            suffix="號"
            help="1–28 之間，避開 29–31 號沒有的月份"
            error={firstError(errors, "day_of_month")}
          />
        )}
      </SectionCard>
    </div>
  );
}

/** 2027-01 → 「2027 年 1 月」 */
function monthText(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${y} 年 ${m} 月`;
}

/* ------------------------------------------------------------------ */
/* 2027 年薪資新制                                                      */
/* ------------------------------------------------------------------ */

function NewPayCard({
  value,
  onChange,
  holidays,
  canEdit,
}: {
  value: NewPayRules;
  onChange: (v: NewPayRules) => void;
  /** 放假的國定假日 YYYY-MM-DD */
  holidays: readonly string[];
  canEdit: boolean;
}) {
  const years = Object.keys(value.perf_std).sort();
  const nextYear = String(Number(years.at(-1) ?? new Date().getFullYear()) + 1);
  const knownYear = (y: string) => holidays.some((d) => d.startsWith(`${y}-`));
  const setStd = (year: string, i: number, n: number) => {
    const row = [...value.perf_std[year]] as [number, number, number, number];
    row[i] = n;
    onChange({ ...value, perf_std: { ...value.perf_std, [year]: row } });
  };
  return (
    <SectionCard
      section="new_pay"
      description={`${monthText(value.start_month)}的薪水開始用。改了只影響還沒鎖定的月份`}
      value={value}
      lockedNote={canEdit ? undefined : "核定人或能處理薪資的人才能改"}
    >
      {(errors) => (
        <div className="space-y-6">
          <Toggle
            checked={value.monthly_ot_payable}
            onChange={(v) => onChange({ ...value, monthly_ot_payable: v })}
            label="月薪加班可以選給加班費"
            help="關著：月薪人員的加班一律換補休。打開後，出勤登記可以選這一天換補休還是給加班費"
          />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <NumField
              id="ot_late_days"
              label="加班單可以補幾天前的"
              value={value.ot_late_days}
              min={0}
              onChange={(n) => onChange({ ...value, ot_late_days: n })}
              suffix="天"
              help="0 = 不能事後補單"
              error={firstError(errors, "ot_late_days")}
            />
            <NumField
              id="ot_weekday_cap"
              label="平日加班一天最多"
              value={value.ot_weekday_cap}
              min={0.5}
              onChange={(n) => onChange({ ...value, ot_weekday_cap: n })}
              suffix="小時"
              error={firstError(errors, "ot_weekday_cap")}
            />
            <NumField
              id="ot_offday_cap"
              label="假日加班一天最多"
              value={value.ot_offday_cap}
              min={0.5}
              onChange={(n) => onChange({ ...value, ot_offday_cap: n })}
              suffix="小時"
              error={firstError(errors, "ot_offday_cap")}
            />
            <NumField
              id="quota_pct"
              label="日薪裡的定額假日工資"
              value={value.quota_pct}
              min={0}
              onChange={(n) => onChange({ ...value, quota_pct: n })}
              suffix="%"
              help="取到 10 元；正常工資不會低於最低工資"
              error={firstError(errors, "quota_pct")}
            />
            <NumField
              id="report_bonus"
              label="回報獎金"
              value={value.report_bonus}
              step="1"
              min={0}
              onChange={(n) => onChange({ ...value, report_bonus: n })}
              suffix="元／合格的一天"
              error={firstError(errors, "report_bonus")}
            />
            <NumField
              id="perf_bonus"
              label="季績效獎金"
              value={value.perf_bonus}
              step="1"
              min={0}
              onChange={(n) => onChange({ ...value, perf_bonus: n })}
              suffix="元／天"
              help="達到標準天數、那一季沒有曠職才發"
              error={firstError(errors, "perf_bonus")}
            />
          </div>

          <div>
            <div className="text-sm font-medium text-foreground">季績效獎金的標準天數</div>
            <p className="mb-2 text-xs text-muted-foreground">
              第 1 季在 5 月的薪水發，第 2 季 8 月，第 3 季 11 月，第 4 季隔年 2 月。沒填的年度沿用最近一年。
              「最多」是每週休 1 天、國定假日也放假算出來的，標準比它高就沒有人拿得到。
            </p>
            <div className="space-y-3">
              {years.map((y) => (
                <div key={y} className="flex flex-wrap items-end gap-x-4 gap-y-2 rounded-md border border-divider bg-white px-3 py-3">
                  <span className="w-16 pb-2.5 text-sm font-medium text-primary">{y} 年</span>
                  {value.perf_std[y].map((n, i) => (
                    <div key={i} className="w-28">
                      <NumField
                        id={`std-${y}-${i}`}
                        label={`第 ${i + 1} 季`}
                        value={n}
                        step="1"
                        min={0}
                        onChange={(v) => setStd(y, i, v)}
                        suffix="天"
                        error={
                          firstError(errors, `perf_std.${y}.${i}`) ??
                          (knownYear(y) && n > maxWorkDays(Number(y), i + 1, holidays)
                            ? `最多 ${maxWorkDays(Number(y), i + 1, holidays)} 天`
                            : undefined)
                        }
                        help={knownYear(y) ? `最多 ${maxWorkDays(Number(y), i + 1, holidays)} 天` : "還沒有假日資料"}
                      />
                    </div>
                  ))}
                  {years.length > 1 && (
                    <RemoveButton
                      onClick={() =>
                        onChange({
                          ...value,
                          perf_std: Object.fromEntries(Object.entries(value.perf_std).filter(([k]) => k !== y)),
                        })
                      }
                    />
                  )}
                </div>
              ))}
            </div>
            <AddButton
              onClick={() =>
                onChange({
                  ...value,
                  perf_std: { ...value.perf_std, [nextYear]: value.perf_std[years.at(-1) ?? ""] ?? [0, 0, 0, 0] },
                })
              }
            >
              新增 {nextYear} 年
            </AddButton>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <DatedAmounts
              title="每小時最低工資"
              prefix="min_hourly"
              rows={value.min_hourly}
              errors={errors}
              onChange={(rows) => onChange({ ...value, min_hourly: rows })}
            />
            <DatedAmounts
              title="每月最低工資"
              prefix="min_monthly"
              rows={value.min_monthly}
              errors={errors}
              onChange={(rows) => onChange({ ...value, min_monthly: rows })}
            />
          </div>
        </div>
      )}
    </SectionCard>
  );
}

/* ------------------------------------------------------------------ */
/* 預支與津貼                                                           */
/* ------------------------------------------------------------------ */

type RequestNumber = { [K in keyof RequestRules]: RequestRules[K] extends number ? K : never }[keyof RequestRules];

/** 每種津貼:年資滿幾年、多少錢。hint = 金額怎麼用 */
const ALLOWANCE_ROWS: { name: string; years?: RequestNumber; aid: RequestNumber; hint?: string }[] = [
  { name: "健檢補助", years: "health_years", aid: "health_aid", hint: "照收據，最多這個金額" },
  { name: "結婚津貼", years: "marry_years", aid: "marry_aid" },
  { name: "生育津貼", years: "birth_years", aid: "birth_aid" },
  { name: "員工旅遊津貼", years: "trip_years", aid: "trip_aid", hint: "辦公室照收據，最多這個金額" },
  { name: "員工旅遊津貼（專案負責人、主管）", years: "trip_lead_years", aid: "trip_lead_aid" },
  { name: "子女學費補助", years: "school_years", aid: "school_aid", hint: "只給主管" },
  { name: "子女學費補助（年資較長）", years: "school_top_years", aid: "school_top_aid" },
  { name: "運動津貼", aid: "sport_aid", hint: "辦公室，照收據；0 = 沒有上限" },
  { name: "介紹獎金，滿 3 個月", aid: "refer_3" },
  { name: "介紹獎金，滿 6 個月", aid: "refer_6" },
  { name: "介紹獎金，滿 12 個月", aid: "refer_12" },
];

function LeaveRatiosCard({ initial }: { initial: LeavePayRatios }) {
  const [value, setValue] = useState(initial);
  return (
    <SectionCard section="leave_pay_ratios" description="月薪人員請這種假，那幾天給幾成薪。照法令最少要給的，不要調得更低" value={value}>
      {(errors) => (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {LEAVE_TYPES.map((t) => (
            <NumField
              key={t}
              id={`ratio-${t}`}
              label={LEAVE_TYPE_LABEL[t]}
              value={Math.round(value[t] * 100)}
              step="1"
              min={0}
              onChange={(n) => setValue({ ...value, [t]: Math.min(100, Math.max(0, n)) / 100 })}
              suffix="% 薪"
              error={firstError(errors, t)}
            />
          ))}
        </div>
      )}
    </SectionCard>
  );
}

const LIMIT_ROWS: { key: keyof LeaveLimits; name: string; unit: string }[] = [
  { key: "personal", name: "事假（含家庭照顧假）", unit: "天／年" },
  { key: "family_care", name: "家庭照顧假", unit: "天／年" },
  { key: "sick", name: "病假", unit: "天／年" },
  { key: "menstrual", name: "生理假", unit: "天／月" },
  { key: "marriage", name: "婚假", unit: "天" },
  { key: "bereavement_close", name: "喪假：父母、配偶", unit: "天" },
  { key: "bereavement_near", name: "喪假：祖父母、子女、配偶父母", unit: "天" },
  { key: "bereavement_far", name: "喪假：兄弟姊妹等", unit: "天" },
  { key: "prenatal", name: "產檢假", unit: "天" },
  { key: "maternity", name: "產假（含假日）", unit: "天" },
  { key: "paternity", name: "陪產檢及陪產假", unit: "天" },
  { key: "unpaid_parental", name: "留職停薪：育嬰（含假日）", unit: "天" },
  { key: "unpaid_sick", name: "留職停薪：傷病（含假日）", unit: "天" },
];

/** 跟預支門檻一樣:員工不能知道上限,只有看得到薪資金額的人會拿到 */
function LeaveLimitsCard({ initial }: { initial: LeaveLimits }) {
  const [value, setValue] = useState(initial);
  return (
    <SectionCard
      section="leave_limits"
      description="超過就不能送出或核准。上限只有這裡和簽核的人看得到，員工不會看到。特休照年資算，不在這裡設"
      value={value}
    >
      {(errors) => (
        <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {LIMIT_ROWS.map((r) => (
            <NumField
              key={r.key}
              id={`limit-${r.key}`}
              label={r.name}
              value={value[r.key]}
              step="1"
              min={0}
              onChange={(n) => setValue({ ...value, [r.key]: n })}
              suffix={r.unit}
              error={firstError(errors, r.key)}
            />
          ))}
        </div>
      )}
    </SectionCard>
  );
}

const TRAINING_ROWS = [
  { amount: "train_hi", years: "years_hi", label: "公司付的費用滿" },
  { amount: "train_mid", years: "years_mid", label: "滿" },
] as const;

/** 日薪人員的級距:八個職等各 3 級,每級差一樣多 */
function GradesCard({ initial }: { initial: GradeRules }) {
  const [value, setValue] = useState(initial);
  const num = (key: keyof GradeRules, label: string, suffix: string, errors: Errors) => (
    <NumField
      id={`grades-${key}`}
      label={label}
      value={value[key]}
      step="1"
      min={0}
      onChange={(n) => setValue({ ...value, [key]: n })}
      suffix={suffix}
      error={firstError(errors, key)}
    />
  );
  return (
    <SectionCard section="grades" description="日薪人員 8 個職等、每等 3 級。這裡只是對照和提醒，不會自動調薪" value={value}>
      {(errors) => (
        <div className="grid grid-cols-1 gap-4 sm:max-w-2xl sm:grid-cols-3">
          {num("base", "第一級日薪", "元", errors)}
          {num("step", "每升一級加", "元", errors)}
          {num("months", "滿幾個月提醒調一級", "個月", errors)}
        </div>
      )}
    </SectionCard>
  );
}

function TrainingCard({ initial }: { initial: TrainingRules }) {
  const [value, setValue] = useState(initial);
  const num = (key: keyof TrainingRules, label: string, suffix: string, errors: Errors) => (
    <NumField
      id={`training-${key}`}
      label={label}
      value={value[key]}
      step="1"
      min={0}
      onChange={(n) => setValue({ ...value, [key]: n })}
      suffix={suffix}
      error={firstError(errors, key)}
    />
  );
  return (
    <SectionCard
      section="training"
      description="專業進修、考證照由公司出錢時，要約定服務幾年。改了只影響之後登記的送訓"
      value={value}
    >
      {(errors) => (
        <div className="space-y-4">
          {TRAINING_ROWS.map((r) => (
            <div key={r.amount} className="grid grid-cols-2 gap-4 sm:max-w-xl">
              {num(r.amount, r.label, "元", errors)}
              {num(r.years, "服務", "年", errors)}
            </div>
          ))}
          <div className="grid grid-cols-2 gap-4 sm:max-w-xl">
            {num("years_low", "再少的，服務", "年", errors)}
            {num("soon_days", "證照到期前幾天提醒", "天", errors)}
          </div>
        </div>
      )}
    </SectionCard>
  );
}

/** 只有看得到薪資金額的人會拿到這張卡(員工不能知道門檻) */
function RequestsCard({ initial }: { initial: RequestRules }) {
  const [value, onChange] = useState(initial);
  const set = (key: RequestNumber) => (n: number) => onChange({ ...value, [key]: n });
  const thisYear = new Date().getFullYear();
  const years = [...new Set([...value.trip_held_years, thisYear - 1, thisYear, thisYear + 1])].sort();
  return (
    <SectionCard
      section="requests"
      description="改了馬上生效，還沒簽完的津貼也照新的算。門檻只有這裡看得到，員工不會看到"
      value={value}
    >
      {(errors) => (
        <div className="space-y-6">
          <div className="space-y-4">
            <Toggle
              checked={value.advance_open}
              onChange={(v) => onChange({ ...value, advance_open: v })}
              label="開放預支薪水"
            />
            <NumField
              id="advance_pct"
              label="預支超過多少要寫還款計畫"
              value={value.advance_pct}
              min={0}
              onChange={set("advance_pct")}
              suffix="%"
              help="這個月做到今天的薪水，含之前還沒扣回的預支"
              error={firstError(errors, "advance_pct")}
            />
          </div>

          <div className="space-y-4 border-t border-divider pt-5">
            <Toggle
              checked={value.allowance_open}
              onChange={(v) => onChange({ ...value, allowance_open: v })}
              label="開放申請津貼"
            />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <NumField
                id="attend_year_days"
                label="現場人員近一年出勤滿"
                value={value.attend_year_days}
                min={0}
                onChange={set("attend_year_days")}
                suffix="天"
                error={firstError(errors, "attend_year_days")}
              />
              <NumField
                id="attend_month_days"
                label="或平均每月滿"
                value={value.attend_month_days}
                min={0}
                onChange={set("attend_month_days")}
                suffix="天"
                error={firstError(errors, "attend_month_days")}
              />
              <NumField
                id="school_month"
                label="子女學費補助幾月申請"
                value={value.school_month}
                step="1"
                min={1}
                onChange={set("school_month")}
                suffix="月"
                error={firstError(errors, "school_month")}
              />
            </div>
            <ul className="divide-y divide-divider rounded-md border border-divider bg-white">
              {ALLOWANCE_ROWS.map((r) => (
                <li key={r.aid} className="grid grid-cols-1 items-start gap-x-6 gap-y-2 px-3 py-3 sm:grid-cols-[minmax(0,1fr)_11rem_15rem]">
                  <span className="text-sm font-medium text-foreground sm:pt-7">{r.name}</span>
                  {r.years ? (
                    <NumField
                      id={r.years}
                      label="年資滿"
                      value={value[r.years]}
                      step="1"
                      min={0}
                      onChange={set(r.years)}
                      suffix="年"
                      error={firstError(errors, r.years)}
                    />
                  ) : (
                    <span className="max-sm:hidden" />
                  )}
                  <NumField
                    id={r.aid}
                    label="金額"
                    value={value[r.aid]}
                    step="1"
                    min={0}
                    onChange={set(r.aid)}
                    suffix="元"
                    help={r.hint}
                    error={firstError(errors, r.aid)}
                  />
                </li>
              ))}
            </ul>
            <div>
              <div className="text-sm font-medium text-foreground">公司有辦員工旅遊的年度</div>
              <p className="text-xs text-muted-foreground">勾起來的年度不另外發旅遊津貼</p>
              <div className="mt-1 flex flex-wrap gap-x-6">
                {years.map((y) => (
                  <label key={y} className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm">
                    <input
                      type="checkbox"
                      className="size-5 accent-primary"
                      checked={value.trip_held_years.includes(y)}
                      onChange={(e) =>
                        onChange({
                          ...value,
                          trip_held_years: e.target.checked
                            ? [...value.trip_held_years, y].sort()
                            : value.trip_held_years.filter((x) => x !== y),
                        })
                      }
                    />
                    {y} 年
                  </label>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </SectionCard>
  );
}

/** 「從哪一天起是多少」的清單(每年公告後加一列) */
function DatedAmounts({
  title,
  prefix,
  rows,
  errors,
  onChange,
}: {
  title: string;
  prefix: string;
  rows: { from: string; amount: number }[];
  errors: Errors;
  onChange: (rows: { from: string; amount: number }[]) => void;
}) {
  const last = rows.at(-1);
  return (
    <div>
      <div className="mb-2 text-sm font-medium text-foreground">{title}</div>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="flex flex-wrap items-end gap-3 rounded-md border border-divider bg-white px-3 py-2">
            <div>
              <Label htmlFor={`${prefix}-from-${i}`}>從哪一天</Label>
              <Input
                id={`${prefix}-from-${i}`}
                type="date"
                value={r.from}
                onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))}
                className={`mt-1 h-10 w-40 md:h-10 ${firstError(errors, `${prefix}.${i}.from`) ? "border-danger-line" : ""}`}
              />
            </div>
            <NumField
              id={`${prefix}-amount-${i}`}
              label="金額"
              value={r.amount}
              step="1"
              min={0}
              onChange={(n) => onChange(rows.map((x, j) => (j === i ? { ...x, amount: n } : x)))}
              suffix="元"
              error={firstError(errors, `${prefix}.${i}.amount`)}
            />
            {rows.length > 1 && <RemoveButton onClick={() => onChange(rows.filter((_, j) => j !== i))} />}
          </div>
        ))}
      </div>
      <AddButton
        onClick={() =>
          onChange([
            ...rows,
            { from: `${Number(last?.from.slice(0, 4) || new Date().getFullYear()) + 1}-01-01`, amount: last?.amount ?? 0 },
          ])
        }
      >
        加一列
      </AddButton>
    </div>
  );
}

function RemoveButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mb-1 ml-auto inline-flex min-h-8 items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-destructive hover:bg-danger-soft"
    >
      <Trash2 className="size-3" /> 移除
    </button>
  );
}

function AddButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-2 inline-flex min-h-8 items-center gap-1 rounded-md border border-border bg-white px-2.5 py-1 text-xs text-foreground hover:border-accent hover:text-accent"
    >
      <Plus className="size-3" /> {children}
    </button>
  );
}
