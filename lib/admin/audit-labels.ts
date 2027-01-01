import { permDef } from "@/lib/modules";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { formatDateTW, formatTW } from "@/lib/datetime";

/**
 * 留底(audit_logs)的資料表、欄位 → 中文,以及「舊值 → 新值」怎麼寫。
 * 給管理員後台的「網站動態」用;純函式,沒有 I/O。
 */

type TableInfo = {
  label: string;
  /** 屬於哪個功能(lib/modules.ts 的 key) */
  module: string;
  /** 薪資內容:沒有「薪資金額」權限的人整筆不顯示(跟 audit_logs 的 RLS 同一份名單,migration-2.46) */
  money?: true;
};

export const AUDIT_TABLES: Record<string, TableInfo> = {
  profiles: { label: "帳號資料", module: "accounts" },
  employees: { label: "員工資料", module: "staff" },
  user_perm_overrides: { label: "個人權限", module: "admin" },
  app_settings: { label: "系統設定", module: "admin" },
  case_work_items: { label: "工項", module: "cases" },
  extra_contracts: { label: "追加合約", module: "cases" },
  daily_logs: { label: "施工日誌", module: "logs" },
  schedule_entries: { label: "班表", module: "schedule" },
  shift_plans: { label: "每月班表", module: "day-check" },
  shift_changes: { label: "改班", module: "day-check" },
  attendance_days: { label: "出勤登記", module: "payroll-attendance" },
  overtime_requests: { label: "加班單", module: "overtime" },
  comp_payouts: { label: "補休結清", module: "overtime" },
  hr_requests: { label: "預支、津貼申請", module: "requests", money: true },
  leavings: { label: "離職單", module: "leaving", money: true },
  employee_certs: { label: "證照", module: "certs", money: true },
  pay_items: { label: "薪資項目", module: "payroll" },
  pay_runs: { label: "月結", module: "payroll" },
  employee_pay_profiles: { label: "薪制", module: "payroll", money: true },
  employee_pay_items: { label: "每月固定加減項", module: "payroll", money: true },
  pay_month_items: { label: "單月加減項", module: "payroll", money: true },
  employee_insurance: { label: "勞健保", module: "payroll", money: true },
  insured_companies: { label: "投保公司", module: "payroll" },
  grade_changes: { label: "職等", module: "staff", money: true },
  pay_slips: { label: "薪資單", module: "payroll", money: true },
};

export const MONEY_TABLES: readonly string[] = Object.entries(AUDIT_TABLES)
  .filter(([, t]) => t.money)
  .map(([name]) => name);

/** 系統設定裡也有不能給「沒有薪資金額權限」的人看的(比例、門檻、上限;migration-2.67 的 RLS 同一份名單) */
export const MONEY_SETTINGS = ["payroll.requests", "payroll.training", "payroll.leave_pay_ratios", "payroll.leave_limits", "payroll.grades"] as const;

const FIELD_LABEL: Record<string, string> = {
  role: "角色",
  is_active: "帳號",
  full_name: "姓名",
  phone: "電話",
  company: "公司",
  can_manage_payroll: "可處理薪資",
  hired_on: "到職日",
  left_on: "離職日",
  tier: "系統權限級別",
  unit_price: "單價",
  total_price: "複價",
  quantity: "數量",
  name: "名稱",
  quote_status: "報價狀態",
  contract_signed_at: "簽約時間",
  contract_note: "簽約備註",
  extra_contract_id: "所屬追加合約",
  bundle_price: "合約總價",
  signed_at: "簽約日",
  note: "備註",
  value: "內容",
  enabled: "開著",
  effect: "設定",
  days: "天數",
  ot_hours: "加班小時",
  sites: "工地",
  work_date: "日期",
  start_time: "開始",
  end_time: "結束",
  shift_template_id: "班別",
  case_id: "案場",
  kind: "種類",
  sort_order: "順序",
  status: "狀態",
  closed_at: "鎖定時間",
  reopened_at: "重新開啟時間",
  employment_type: "薪制",
  amount: "金額",
  effective_from: "生效日",
  mode: "投保方式",
  insured_salary: "投保薪資",
  dependents: "眷屬人數",
  fixed_amount: "指定金額",
  from_on: "哪一天起",
};

/** 看了也不知道是什麼的欄位(系統自己填的)— 不列 */
const HIDDEN_FIELDS = new Set([
  "id",
  // 員工連到帳號時整批換 id,不是內容有改
  "user_id",
  "created_at",
  "updated_at",
  "created_by",
  "updated_by",
  "closed_by",
  "reopened_by",
  "granted_by",
  "source",
  "rules",
  "detail",
]);

const SETTING_LABEL: Record<string, string> = {
  "alerts.thresholds": "提醒天數",
  "attendance.punch": "打卡功能",
  "ask.budget": "AI 問答的每月預算",
  "payroll.insurance": "勞健保費率",
  "payroll.day_pay": "日薪算法",
  "payroll.requests": "預支與津貼",
  "payroll.training": "進修與證照",
  "payroll.leave_limits": "請假天數上限",
  "payroll.grades": "日薪級距",
};

const EMPTY = "（空）";

function clip(s: string, max = 60): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** 一個值 → 給人看的短字 */
export function auditValue(field: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return EMPTY;
  if (field === "is_active") return v ? "啟用" : "停用";
  if (field === "effect") return v === "grant" ? "開通" : v === "deny" ? "關閉" : String(v);
  if (field === "role" && typeof v === "string") return ROLE_LABEL[v] ?? v;
  if (typeof v === "boolean") return v ? "是" : "否";
  if (field === "sites" && Array.isArray(v)) {
    const names = v.map((s) => (s && typeof s === "object" ? String((s as { label?: unknown }).label ?? "") : ""));
    return clip(names.filter(Boolean).join("、")) || EMPTY;
  }
  // 班別、案場這種只有 id 的欄位,寫出 id 沒有意義
  if (typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(v)) return "（已設定）";
  if (typeof v === "object") return "（內容較多）";
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    return formatTW(s, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return formatDateTW(`${s}T00:00:00+08:00`);
  return clip(s);
}

export type AuditInput = {
  table_name: string;
  action: string;
  changed_fields: string[] | null;
  before_values: Record<string, unknown> | null;
  after_values: Record<string, unknown> | null;
};

/** 這筆留底改的是「哪一個」:姓名、名稱、日期…;認不出來回 null */
export function auditSubject(row: AuditInput, personName: (id: string) => string | null): string | null {
  const src = row.after_values ?? row.before_values;
  if (!src) return null;
  const parts: string[] = [];
  if (row.table_name === "app_settings" && typeof src.key === "string") {
    return SETTING_LABEL[src.key] ?? (typeof src.description === "string" ? clip(src.description, 30) : src.key);
  }
  if (typeof src.user_id === "string") parts.push(personName(src.user_id) ?? "（已刪除的帳號）");
  if (typeof src.perm_key === "string") parts.push(permDef(src.perm_key)?.label ?? src.perm_key);
  for (const k of ["full_name", "name"]) if (typeof src[k] === "string") parts.push(src[k] as string);
  for (const k of ["work_date", "log_date"]) if (typeof src[k] === "string") parts.push(auditValue(k, src[k]));
  if (typeof src.pay_month === "string") parts.push(src.pay_month);
  return parts.length > 0 ? parts.join(" ") : null;
}

/**
 * 「欄位：舊 → 新」一欄一行。設定這種整包 JSON 的欄位,展開比第一層。
 * 刪除沒有新值,回空陣列(刪了什麼由 auditSubject 說)。
 */
export function auditLines(row: AuditInput): string[] {
  if (row.action === "delete") return [];
  const before = row.before_values ?? {};
  const after = row.after_values ?? {};
  const out: string[] = [];
  for (const f of row.changed_fields ?? []) {
    if (HIDDEN_FIELDS.has(f)) continue;
    const [b, a] = [before[f], after[f]];
    if (isPlain(b) && isPlain(a)) {
      const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
      for (const k of keys) {
        if (JSON.stringify(b[k]) === JSON.stringify(a[k])) continue;
        out.push(`${FIELD_LABEL[k] ?? k}：${auditValue(k, b[k])} → ${auditValue(k, a[k])}`);
      }
      continue;
    }
    out.push(`${FIELD_LABEL[f] ?? f}：${auditValue(f, b)} → ${auditValue(f, a)}`);
  }
  return out;
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
