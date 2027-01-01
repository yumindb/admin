import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSettings } from "@/lib/settings";
import type { LeaveType } from "@/lib/types";

/**
 * 薪資規則(app_settings 的 payroll.* 六組,migration-2.40)。
 *
 * 原則:**所有規則都是設定,不寫死在程式裡** — 業主明說這套之後可能給餐飲分公司用。
 * 每個欄位都有 zod `.default()`,所以:
 *   - migration 沒跑 / 那列被刪 / 缺欄位 → 一律回預設值(勞基法一例一休的倍率)
 *   - 設定頁存進去的是完整物件;讀出來再 parse 一次補洞
 *
 * 預設值的依據(2026-09-26 Evelyn 拍板「用合理倍率」):
 *   - 平日延長工時:前 2 小時加給 1/3(×1.34)、再 2 小時加給 2/3(×1.67)
 *   - 休息日(一週 5 日制的第 6 天,預設週六):前 2 小時 ×1.34、第 3–8 小時 ×1.67、第 9–12 小時 ×2.67
 *   - 例假日(預設週日)與國定假日出勤:加發一日工資(×2)
 *   - 時薪基準:月薪 ÷ 30 ÷ 8;日薪 ÷ 8
 *   - 遲到扣款:機制在、預設關(裕民不扣)
 *   - 季獎金:每季出勤達 60 天(13 週 × 5 天 = 65,扣國定假日)→ 出勤天數 × 200,Q1 隨 5 月薪資在 6/5 發
 */

export const PAYROLL_SETTING_KEYS = {
  work_rules: "payroll.work_rules",
  overtime: "payroll.overtime",
  late: "payroll.late",
  leave_pay_ratios: "payroll.leave_pay_ratios",
  bonus: "payroll.bonus",
  payday: "payroll.payday",
  day_off: "payroll.day_off",
  roster: "payroll.roster",
  insurance: "payroll.insurance",
  day_pay: "payroll.day_pay",
  new_pay: "payroll.new_pay",
  requests: "payroll.requests",
  training: "payroll.training",
  leave_limits: "payroll.leave_limits",
  grades: "payroll.grades",
} as const;

export type PayrollSettingSection = keyof typeof PAYROLL_SETTING_KEYS;

export const WorkRulesSchema = z.object({
  /** 每日正常工時(小時),超過的部分算加班 */
  daily_hours: z.number().min(1).max(24).default(8),
  /** 每週工作日數 */
  weekly_days: z.number().int().min(1).max(7).default(5),
  /** 月薪換時薪的除數:月薪 ÷ 這個數 ÷ daily_hours(勞動部慣例 30) */
  monthly_divisor_days: z.number().min(1).max(31).default(30),
  /** 單一工作段超過幾小時就自動扣休息(沒有班別範本時用);0 = 不自動扣 */
  auto_break_after_hours: z.number().min(0).max(24).default(6),
  /** 自動扣的休息分鐘數 */
  auto_break_minutes: z.number().int().min(0).max(240).default(60),
  /** 加班計算單位(分鐘):1 = 以分計、不捨去(法規要求);30 = 以半小時為單位 */
  ot_unit_minutes: z.number().int().min(1).max(60).default(1),
  /** 每月加班上限(小時),超過只在月結頁警告、不擋 */
  monthly_ot_cap_hours: z.number().min(0).max(300).default(46),
});

const TierSchema = z.object({
  /** 這一段涵蓋幾小時 */
  hours: z.number().positive().max(24),
  /** 這一段的時薪倍率 */
  multiplier: z.number().min(1).max(10),
});

export const OvertimeSchema = z.object({
  /** 平日超過 daily_hours 之後,依序套用的分段倍率 */
  weekday_tiers: z
    .array(TierSchema)
    .min(1)
    .default([
      { hours: 2, multiplier: 1.34 },
      { hours: 2, multiplier: 1.67 },
    ]),
  /** 休息日出勤:從第 1 小時起分段 */
  rest_day_tiers: z
    .array(TierSchema)
    .min(1)
    .default([
      { hours: 2, multiplier: 1.34 },
      { hours: 6, multiplier: 1.67 },
      { hours: 4, multiplier: 2.67 },
    ]),
  /** 例假日 / 國定假日出勤的倍率(整天) */
  holiday_multiplier: z.number().min(1).max(10).default(2),
  /** 哪一天是休息日(ISO 星期:1 = 週一 … 7 = 週日) */
  rest_day_weekday: z.number().int().min(1).max(7).default(6),
  /** 哪一天是例假日 */
  regular_off_weekday: z.number().int().min(1).max(7).default(7),
});

/** 月薪人員的遲到(算法在 lib/payroll/late.ts)。系統只算給會計看,按了「記扣項」才會扣 */
export const LateSchema = z.object({
  /** 關掉 = 不算、不提醒 */
  enabled: z.boolean().default(true),
  /** 寬限:一個月幾次以內、每次幾分鐘以內,都不扣 */
  free_times: z.number().int().min(0).max(31).default(3),
  free_each: z.number().int().min(0).max(120).default(5),
  /** 工時對帳報表用(照班表看的那一份):晚幾分鐘以內不標遲到 */
  grace_minutes: z.number().int().min(0).max(120).default(10),
});

const ratio = () => z.number().min(0).max(1);

/** 各假別給薪比例:1 = 全薪、0.5 = 半薪、0 = 不給薪(月薪人員請假扣薪用) */
export const LeavePayRatiosSchema = z.object({
  personal: ratio().default(0),
  sick: ratio().default(0.5),
  official: ratio().default(1),
  annual: ratio().default(1),
  menstrual: ratio().default(0.5),
  bereavement: ratio().default(1),
  marriage: ratio().default(1),
  other: ratio().default(0),
  family_care: ratio().default(0),
  prenatal: ratio().default(1),
  maternity: ratio().default(1),
  paternity: ratio().default(1),
  injury: ratio().default(1),
  /** 下面三種設定頁不列:補休是拿加班換的;留職停薪直接從底薪扣;臨時不能來是日薪人員的,沒來就沒有 */
  comp: ratio().default(1),
  unpaid: ratio().default(0),
  absence: ratio().default(0),
}) satisfies z.ZodType<Record<LeaveType, number>, unknown>;

const leaveDays = (n: number) => z.number().min(0).max(1100).default(n);

/** 各假別最多可以請幾天。預設是 2027-01-01 起的法定天數,法令改了在設定頁改;只給簽核的人看,員工送單時看不到 */
export const LeaveLimitsSchema = z.object({
  /** 一年(跟家庭照顧假合計) */
  personal: leaveDays(14),
  family_care: leaveDays(7),
  sick: leaveDays(30),
  /** 每個月 */
  menstrual: leaveDays(1),
  /** 每次 */
  marriage: leaveDays(14),
  bereavement_close: leaveDays(8),
  bereavement_near: leaveDays(6),
  bereavement_far: leaveDays(3),
  prenatal: leaveDays(7),
  /** 日曆天 */
  maternity: leaveDays(98),
  paternity: leaveDays(14),
  /** 留職停薪,日曆天;服兵役與其他沒有上限 */
  unpaid_parental: leaveDays(730),
  unpaid_sick: leaveDays(365),
});

export const BonusSchema = z.object({
  enabled: z.boolean().default(true),
  /** 達標後每個出勤日發多少 */
  per_day_amount: z.number().int().min(0).default(200),
  /** 該季出勤幾天才算滿勤 */
  required_days_per_quarter: z.number().int().min(0).max(92).default(60),
  /** 這些假別的天數視同出勤(例:特休、公假) */
  counted_leave_types: z
    .array(
      z.enum([
        "personal",
        "sick",
        "official",
        "annual",
        "menstrual",
        "bereavement",
        "marriage",
        "other",
      ]),
    )
    .default(["annual", "official"]),
  /** 季末後第幾個月隨薪資發:2 → Q1(1–3 月)跟 5 月薪資一起在 6 月發薪日發 */
  payout_month_offset: z.number().int().min(0).max(12).default(2),
  /** 特定季的門檻覆寫,key 形如 "2026-Q1"(春節那季工作天數少) */
  quarter_overrides: z.record(z.string(), z.number().int().min(0).max(92)).default({}),
  /** 哪些雇用類型有季獎金 */
  eligible_employment_types: z
    .array(z.enum(["monthly", "daily"]))
    .default(["monthly", "daily"]),
});

export const PaydaySchema = z.object({
  /** 每月幾號發上個月薪資 */
  day_of_month: z.number().int().min(1).max(28).default(5),
});

/** 排班與排休。自己排班(migration-2.70)開著時,日薪人員不用標排休(migration-2.42),直接排整個月 */
export const DayOffSchema = z.object({
  /** 日薪人員每個月自己排班、主管確認 */
  self_plan: z.boolean().default(true),
  /** 關掉 = 員工端不顯示排休卡 */
  enabled: z.boolean().default(true),
  /** 每月最多標幾天;0 = 不限 */
  monthly_cap: z.number().int().min(0).max(31).default(0),
  /** 每月幾號前要標完「下個月」的排休;0 = 不限(例如 20 → 9/20 之後不能再標 10 月) */
  deadline_day: z.number().int().min(0).max(28).default(0),
  /** 至少要提前幾天標(1 = 明天起可標,今天不行) */
  min_days_ahead: z.number().int().min(0).max(60).default(1),
});

/**
 * 出勤名單(migration-2.44):哪些帳號出現在每日點名表。
 * 沒列在兩邊的:核定人、審閱人不列,其餘啟用中的都列(見 lib/payroll/attendance-days.ts isOnRoster)。
 * 在「出勤登記」頁的「調整名單」改,不在規則設定頁。
 */
export const RosterSchema = z.object({
  included: z.array(z.string().uuid()).max(500).default([]),
  excluded: z.array(z.string().uuid()).max(500).default([]),
});

/**
 * 勞健保費率與投保級距(migration-2.45)。員工自付額的算法見 lib/payroll/insurance.ts。
 * 預設值是 2026 年的公告費率;已用老闆娘 2026-10 的三個金額驗過
 * (29,500 → 1,196;33,300 → 1,349;29,500 + 1 眷屬 → 1,654)。每年公告調整時在規則設定頁改。
 */
export const InsuranceSchema = z.object({
  /** 勞保普通事故保險費率(%) */
  labor_rate_pct: z.number().min(0).max(30).default(11.5),
  /** 就業保險費率(%) */
  employment_rate_pct: z.number().min(0).max(10).default(1),
  /** 勞保 + 就保:員工負擔比例(%) */
  labor_employee_share_pct: z.number().min(0).max(100).default(20),
  /** 勞保投保薪資上限(超過的以這個數計) */
  labor_max_salary: z.number().int().min(0).max(1_000_000).default(45800),
  /** 健保費率(%) */
  health_rate_pct: z.number().min(0).max(30).default(5.17),
  /** 健保:員工負擔比例(%) */
  health_employee_share_pct: z.number().min(0).max(100).default(30),
  /** 健保眷屬最多計幾口(超過不加收) */
  health_max_dependents: z.number().int().min(0).max(10).default(3),
  /** 投保級距清單(下拉選單用;由小到大) */
  grades: z
    .array(z.number().int().min(1).max(1_000_000))
    .max(120)
    .default([
      29500, 30300, 31800, 33300, 34800, 36300, 38200, 40100, 42000, 43900, 45800, 48200, 50600,
      53000, 55400, 57800, 60800, 63800, 66800, 69800, 72800, 76500, 80200, 83900, 87600, 92100,
      96600, 101100, 105600, 110100, 115500, 120900, 126300, 131700, 137100, 142500, 147900, 150000,
    ]),
});

/**
 * 出勤登記算薪的公式(migration-2.46,月結用)。**照裕民現行做法**:
 *   日薪人員   本薪 = 出勤天數 × 日薪
 *   加班費     = 無條件進位( 日薪 ÷ 每日工時 ÷ ot_divisor × ot_multiplier × 加班小時 )
 *              她的 Excel:ROUNDUP(日薪 / 8 / 1.33 * 1.67 * 小時, 0)
 *   月薪人員   本薪 = 月薪(整月,不看出勤天數;請假扣款用加減項記)
 *              有加班時,日薪以 月薪 ÷ work_rules.monthly_divisor_days 代入同一條公式
 * 每日工時、月薪除數沿用 work_rules。這條公式約等於時薪 × 1.26,低於勞基法平日加班的 1.34 —
 * 列為待跟老闆娘確認(PROJECT.md);確認後在規則設定頁改這兩個數字就好,不用動程式。
 */
export const DayPaySchema = z.object({
  ot_divisor: z.number().min(0.1).max(10).default(1.33),
  ot_multiplier: z.number().min(0).max(10).default(1.67),
});

const isoDate = () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** 從哪一天起是多少;每年公告後加一列 */
const DatedAmountSchema = z.object({ from: isoDate(), amount: z.number().int().min(0).max(1_000_000) });
const quarterDays = () => z.number().int().min(0).max(92);

/**
 * 2027-01 起的薪資新制(Phil 2026-12-29 傳回的版本;算法在 lib/payroll/new-pay.ts)。
 * start_month 以前的月份照舊制算(出勤天數 × 日薪 + day_pay 的加班公式)。
 */
export const NewPaySchema = z.object({
  /** 從哪個薪資月份開始 */
  start_month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).default("2027-01"),
  /** 日薪裡定額假日工資占幾 %(取到 10 元);正常工資不低於最低工資 */
  quota_pct: z.number().min(0).max(100).default(15),
  /** 回報獎金:每個回報合格的出勤日 */
  report_bonus: z.number().int().min(0).max(100_000).default(50),
  /** 季績效獎金:達標後每個出勤日 */
  perf_bonus: z.number().int().min(0).max(100_000).default(200),
  /** 各年每一季的標準天數;沒填的年度沿用最近一年 */
  perf_std: z
    .record(z.string().regex(/^\d{4}$/), z.tuple([quarterDays(), quarterDays(), quarterDays(), quarterDays()]))
    .default({ "2026": [69, 71, 74, 74] }),
  /** 每小時最低工資 */
  min_hourly: z.array(DatedAmountSchema).max(50).default([
    { from: "2026-01-01", amount: 196 },
    { from: "2027-01-01", amount: 205 },
  ]),
  /** 每月最低工資 */
  min_monthly: z.array(DatedAmountSchema).max(50).default([
    { from: "2026-01-01", amount: 29500 },
    { from: "2027-01-01", amount: 30900 },
  ]),
  /** 月薪人員的加班可以選「給加班費」。關(預設)= 一律換補休 */
  monthly_ot_payable: z.boolean().default(false),
  /** 加班單:加班過了幾天內還能補 */
  ot_late_days: z.number().int().min(0).max(31).default(7),
  /** 加班單:平日、假日一天最多幾小時 */
  ot_weekday_cap: z.number().min(0.5).max(24).default(4),
  ot_offday_cap: z.number().min(0.5).max(24).default(12),
});

const yearsOf = () => z.number().min(0).max(50).default(0);
const aid = () => z.number().int().min(0).max(1_000_000).default(0);

/**
 * 預支薪水、津貼申請的門檻與金額(migration-2.62;算法在 lib/requests)。
 * 這些數字業主定了「不告訴員工」,而程式是公開的 → **預設一律 0、不開放**,實際的數字只在資料庫。
 * 讀不到設定 = 兩個都不開放,不會用錯的金額受理。
 */
export const RequestRulesSchema = z.object({
  advance_open: z.boolean().default(false),
  /** 超過這個月已做到薪水的幾 % 要寫還款計畫 */
  advance_pct: z.number().min(0).max(100).default(0),
  allowance_open: z.boolean().default(false),
  /** 現場人員:近 12 個月出勤滿幾天,或平均每月幾天 */
  attend_year_days: z.number().min(0).max(366).default(0),
  attend_month_days: z.number().min(0).max(31).default(0),
  health_years: yearsOf(),
  health_aid: aid(),
  marry_years: yearsOf(),
  marry_aid: aid(),
  birth_years: yearsOf(),
  birth_aid: aid(),
  trip_years: yearsOf(),
  trip_aid: aid(),
  /** 專案負責人、主管 */
  trip_lead_years: yearsOf(),
  trip_lead_aid: aid(),
  school_years: yearsOf(),
  school_aid: aid(),
  school_top_years: yearsOf(),
  school_top_aid: aid(),
  school_month: z.number().int().min(1).max(12).default(8),
  sport_aid: aid(),
  refer_3: aid(),
  refer_6: aid(),
  refer_12: aid(),
  /** 公司有辦員工旅遊的年度(西元) */
  trip_held_years: z.array(z.number().int().min(2020).max(2100)).max(50).default([]),
});

/**
 * 公司出錢進修、證照到期提醒(migration-2.66;算法在 lib/certs/rules.ts)。
 * 金額門檻預設 0 = 還沒設定,不能約定服務期間;實際的數字只在資料庫。
 */
export const TrainingRulesSchema = z.object({
  /** 費用到這裡,約定服務 years_hi 年;到 train_mid 是 years_mid 年;再少是 years_low 年 */
  train_hi: z.number().int().min(0).max(10_000_000).default(0),
  years_hi: z.number().int().min(0).max(20).default(0),
  train_mid: z.number().int().min(0).max(10_000_000).default(0),
  years_mid: z.number().int().min(0).max(20).default(0),
  years_low: z.number().int().min(0).max(20).default(0),
  /** 證照到期前幾天提醒 */
  soon_days: z.number().int().min(0).max(365).default(60),
});

/**
 * 日薪人員的級距與調薪提醒(migration-2.67;算法在 lib/payroll/grades.ts)。
 * 金額預設 0 = 還沒設定,畫面不顯示薪水對應的職等;實際的數字只在資料庫。
 */
export const GradeRulesSchema = z.object({
  /** 第一級的日薪 */
  base: z.number().int().min(0).max(100_000).default(0),
  /** 每一級差多少 */
  step: z.number().int().min(0).max(10_000).default(0),
  /** 上次調薪滿幾個月提醒;0 = 不提醒 */
  months: z.number().int().min(0).max(60).default(6),
});

export const PAYROLL_SCHEMAS = {
  work_rules: WorkRulesSchema,
  overtime: OvertimeSchema,
  late: LateSchema,
  leave_pay_ratios: LeavePayRatiosSchema,
  bonus: BonusSchema,
  payday: PaydaySchema,
  day_off: DayOffSchema,
  roster: RosterSchema,
  insurance: InsuranceSchema,
  day_pay: DayPaySchema,
  new_pay: NewPaySchema,
  requests: RequestRulesSchema,
  training: TrainingRulesSchema,
  leave_limits: LeaveLimitsSchema,
  grades: GradeRulesSchema,
} as const;

export type WorkRules = z.infer<typeof WorkRulesSchema>;
export type OvertimeRules = z.infer<typeof OvertimeSchema>;
export type LateRules = z.infer<typeof LateSchema>;
export type LeavePayRatios = z.infer<typeof LeavePayRatiosSchema>;
export type BonusRules = z.infer<typeof BonusSchema>;
export type PaydayRules = z.infer<typeof PaydaySchema>;
export type DayOffRules = z.infer<typeof DayOffSchema>;
export type RosterSettings = z.infer<typeof RosterSchema>;
export type InsuranceRules = z.infer<typeof InsuranceSchema>;
export type DayPayRules = z.infer<typeof DayPaySchema>;
export type NewPayRules = z.infer<typeof NewPaySchema>;
export type RequestRules = z.infer<typeof RequestRulesSchema>;
export type TrainingRules = z.infer<typeof TrainingRulesSchema>;
export type LeaveLimits = z.infer<typeof LeaveLimitsSchema>;
export type GradeRules = z.infer<typeof GradeRulesSchema>;

export type PayrollSettings = {
  work_rules: WorkRules;
  overtime: OvertimeRules;
  late: LateRules;
  leave_pay_ratios: LeavePayRatios;
  bonus: BonusRules;
  payday: PaydayRules;
  day_off: DayOffRules;
  roster: RosterSettings;
  insurance: InsuranceRules;
  day_pay: DayPayRules;
  new_pay: NewPayRules;
  requests: RequestRules;
  training: TrainingRules;
  leave_limits: LeaveLimits;
  grades: GradeRules;
};

/** 設定頁 / DB description 用的中文名 */
export const PAYROLL_SECTION_LABEL: Record<PayrollSettingSection, string> = {
  work_rules: "工時基本規則",
  overtime: "加班倍率",
  late: "遲到扣款",
  leave_pay_ratios: "請假給薪比例",
  bonus: "季績效獎金",
  payday: "發薪日",
  day_off: "排班與排休",
  roster: "出勤名單",
  insurance: "勞健保",
  day_pay: "出勤計薪與加班費",
  new_pay: "2027 年薪資新制",
  requests: "預支與津貼",
  training: "進修與證照",
  leave_limits: "請假天數上限",
  grades: "日薪級距",
};

/**
 * 把 DB 裡的 jsonb(可能是 undefined / 舊版結構 / 手改壞掉)parse 成完整物件。
 * 失敗一律回預設 — 規則不該因為一筆設定壞掉就變成另一套。
 */
export function parsePayrollSection<S extends PayrollSettingSection>(
  section: S,
  raw: unknown,
): PayrollSettings[S] {
  const schema = PAYROLL_SCHEMAS[section];
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const result = schema.safeParse(input);
  if (result.success) return result.data as PayrollSettings[S];
  // 部分欄位壞掉:只丟壞掉的欄位,其餘保留
  const cleaned: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const issue of result.error.issues) {
    const top = issue.path[0];
    if (typeof top === "string") delete cleaned[top];
  }
  const retry = schema.safeParse(cleaned);
  return (retry.success ? retry.data : schema.parse({})) as PayrollSettings[S];
}

export function defaultPayrollSettings(): PayrollSettings {
  return {
    work_rules: WorkRulesSchema.parse({}),
    overtime: OvertimeSchema.parse({}),
    late: LateSchema.parse({}),
    leave_pay_ratios: LeavePayRatiosSchema.parse({}),
    bonus: BonusSchema.parse({}),
    payday: PaydaySchema.parse({}),
    day_off: DayOffSchema.parse({}),
    roster: RosterSchema.parse({}),
    insurance: InsuranceSchema.parse({}),
    day_pay: DayPaySchema.parse({}),
    new_pay: NewPaySchema.parse({}),
    requests: RequestRulesSchema.parse({}),
    training: TrainingRulesSchema.parse({}),
    leave_limits: LeaveLimitsSchema.parse({}),
    grades: GradeRulesSchema.parse({}),
  };
}

/**
 * 某一天能不能標排休(純規則,不查 DB):
 *   - 不能是過去或太近(min_days_ahead)
 *   - 有截止日時,下個月(含以後)的排休要在本月 deadline_day 前標;本月的不受截止日限制
 *     (截止日的用意是「排下個月班表前要知道」,本月班表通常已經排了,由「已排班不能標」那條擋)
 * 回 null = 可以;否則回中文原因。
 */
export function dayOffBlockedReason(
  dateIso: string,
  todayIso: string,
  rules: Pick<DayOffRules, "deadline_day" | "min_days_ahead">,
): string | null {
  const today = new Date(`${todayIso}T00:00:00Z`).getTime();
  const target = new Date(`${dateIso}T00:00:00Z`).getTime();
  const daysAhead = Math.round((target - today) / 86_400_000);
  if (daysAhead < rules.min_days_ahead) {
    return rules.min_days_ahead <= 0 ? "不能標過去的日子" : `要提前至少 ${rules.min_days_ahead} 天`;
  }
  if (rules.deadline_day > 0) {
    const [ty, tm, td] = todayIso.split("-").map(Number);
    const [dy, dm] = dateIso.split("-").map(Number);
    const monthsAhead = (dy - ty) * 12 + (dm - tm);
    // 只鎖「下個月」:本月 deadline_day 之後就不能再標下個月;再下個月還早,不鎖
    if (monthsAhead === 1 && td > rules.deadline_day) {
      return `${tm} 月 ${rules.deadline_day} 號後不能再標 ${dm} 月的排休`;
    }
  }
  return null;
}

/**
 * 一次讀全部(單一查詢);任何一組讀不到就用預設。
 * 要給 service role 的連線:這些規則員工讀不到(migration-2.60,2026-12-26 Phil:員工看不到比例、上限、門檻),
 * 用登入者的連線會安靜地拿到預設值。傳到瀏覽器前只挑那一頁要用的欄位。
 */
export async function loadPayrollSettings(
  service: SupabaseClient,
): Promise<PayrollSettings> {
  const raw = await readSettings(service, Object.values(PAYROLL_SETTING_KEYS));
  const out = defaultPayrollSettings();
  for (const section of Object.keys(PAYROLL_SETTING_KEYS) as PayrollSettingSection[]) {
    const key = PAYROLL_SETTING_KEYS[section];
    (out as Record<string, unknown>)[section] = parsePayrollSection(section, raw.get(key));
  }
  return out;
}

/** 時薪:月薪 ÷ 30 ÷ 8;日薪 ÷ 8(除數與工時都來自設定) */
export function hourlyRate(
  employmentType: "monthly" | "daily",
  amount: number,
  rules: WorkRules,
): number {
  if (employmentType === "monthly") {
    return amount / rules.monthly_divisor_days / rules.daily_hours;
  }
  return amount / rules.daily_hours;
}

/** ISO 星期(1 = 週一 … 7 = 週日)的中文 */
export const WEEKDAY_LABEL: Record<number, string> = {
  1: "週一",
  2: "週二",
  3: "週三",
  4: "週四",
  5: "週五",
  6: "週六",
  7: "週日",
};
