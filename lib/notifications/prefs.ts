import type { UserRole } from "@/lib/types";

/**
 * 通知偏好(分類開關)— 純函式模組,client / server 都可 import,有測試。
 *
 * 規則(2026-07 業主需求):
 *   - 通知拆成 6 個分類(2026-09 加「請假代理」),由老闆 / 辦公室助理在 /staff 幫每個人設定
 *   - 沒設定過的人走「角色預設」:
 *       owner / office_staff   → 全開(他們是簽核主力)
 *       site_supervisor / field_assistant → 全關(被設定可通知才收得到)
 *   - 儲存在 line_bindings.notification_prefs jsonb(migration-2.28):
 *       null            = 從未設定 → 全走角色預設
 *       { "分類": bool } = 有明確值的分類用明確值,缺的 key 走角色預設
 *   - 這層只管「分類開關」;個人的總開關 notifications_enabled(暫停通知)
 *     與是否已綁定 LINE 在 notify.ts 另外判斷
 */

export const NOTIFICATION_CATEGORIES = [
  {
    key: "logs_to_review",
    label: "日誌待簽核",
    description: "有日誌等這個人審核／核定時通知",
  },
  {
    key: "log_results",
    label: "日誌結果",
    description: "自己送出的日誌被核定或退回時通知",
  },
  {
    key: "leaves_to_review",
    label: "請假、加班、預支津貼待簽核",
    description: "有請假單、加班單、補打卡、預支或津貼申請、離職單、職等調整、新人報到、員工資料更新等這個人處理時通知",
  },
  {
    key: "leave_results",
    label: "請假、加班、預支津貼結果",
    description: "自己送出的請假、加班、補打卡、預支、津貼被核准或退回，或回報要改、離職日期、職等、薪水有變動時通知",
  },
  {
    key: "field_reports",
    label: "現場回報",
    description: "有人新增現場回報時通知",
  },
  {
    key: "leave_proxy",
    label: "請假代理",
    description: "被主任指定為請假代理人、或代理取消時通知",
  },
] as const;

export type NotificationCategory =
  (typeof NOTIFICATION_CATEGORIES)[number]["key"];

export const CATEGORY_KEYS = NOTIFICATION_CATEGORIES.map(
  (c) => c.key,
) as NotificationCategory[];

/** 每個 event_type 屬於哪個分類(events.ts 送出的每種事件都要在這裡登記) */
export const EVENT_CATEGORY: Record<string, NotificationCategory> = {
  log_submitted: "logs_to_review",
  log_resubmitted: "logs_to_review",
  log_to_approve: "logs_to_review",
  log_batch_to_approve: "logs_to_review",
  log_approved: "log_results",
  log_batch_approved: "log_results",
  log_rejected: "log_results",
  leave_submitted: "leaves_to_review",
  leave_advanced: "leaves_to_review",
  leave_approved: "leave_results",
  leave_rejected: "leave_results",
  leave_changed: "leave_results",
  overtime_submitted: "leaves_to_review",
  overtime_advanced: "leaves_to_review",
  overtime_approved: "leave_results",
  overtime_rejected: "leave_results",
  request_submitted: "leaves_to_review",
  request_advanced: "leaves_to_review",
  request_to_pay: "leaves_to_review",
  request_approved: "leave_results",
  request_rejected: "leave_results",
  request_paid: "leave_results",
  leaving_submitted: "leaves_to_review",
  leaving_advanced: "leaves_to_review",
  leaving_changed: "leave_results",
  cert_submitted: "leaves_to_review",
  cert_confirmed: "leave_results",
  cert_rejected: "leave_results",
  cert_training: "leave_results",
  cert_expiring: "leave_results",
  onboarding_review: "leaves_to_review",
  onboarding_approve: "leaves_to_review",
  onboarding_arrive: "leaves_to_review",
  detail_edit: "leaves_to_review",
  grade_proposed: "leaves_to_review",
  grade_changed: "leave_results",
  pay_changed: "leave_results",
  punch_request: "leaves_to_review",
  punch_decided: "leave_results",
  report_failed: "leave_results",
  shift_plan_sent: "leaves_to_review",
  shift_plan_decided: "leave_results",
  shift_change_asked: "leaves_to_review",
  shift_change_decided: "leave_results",
  leave_proxy_assigned: "leave_proxy",
  leave_proxy_ended: "leave_proxy",
  field_report_created: "field_reports",
};

export type NotificationPrefs = Partial<Record<NotificationCategory, boolean>>;

/**
 * 角色預設矩陣(2026-07-18 二修:從「owner/office 全開」改成按職責給):
 *   - 老闆:日誌待核定、日誌結果(只在他自己寫日誌時觸發)、請假待簽核。
 *     「請假結果」對老闆是死項目(沒有上層可請假)、現場回報太吵 → 關
 *   - 助理:日誌待審核、請假待簽核、自己的請假結果、現場回報。
 *     「日誌結果」助理不寫日誌 → 關
 *   - 主任 / 現場人員:全關(白名單制,管理端開了才收得到)
 *   - 例外「請假代理」(2026-09):各角色預設開 — 只發給被指定的那一個人、一個月沒幾則,
 *     又是一定要知道的事(不知道自己被指定,那幾天的日誌就沒人送)
 */
export const ROLE_DEFAULT_PREFS: Record<
  UserRole,
  Record<NotificationCategory, boolean>
> = {
  owner: {
    logs_to_review: true,
    log_results: true,
    leaves_to_review: true,
    leave_results: false,
    field_reports: false,
    leave_proxy: true,
  },
  office_staff: {
    logs_to_review: true,
    log_results: false,
    leaves_to_review: true,
    leave_results: true,
    field_reports: true,
    leave_proxy: true,
  },
  // 審閱人(2026-09):加簽跟流程無關,不推播待簽;只收自己請假的結果
  reviewer: {
    logs_to_review: false,
    log_results: false,
    leaves_to_review: false,
    leave_results: true,
    field_reports: false,
    leave_proxy: true,
  },
  site_supervisor: {
    logs_to_review: false,
    log_results: false,
    leaves_to_review: false,
    leave_results: false,
    field_reports: false,
    leave_proxy: true,
  },
  field_assistant: {
    logs_to_review: false,
    log_results: false,
    leaves_to_review: false,
    leave_results: false,
    field_reports: false,
    leave_proxy: true,
  },
};

/**
 * 「套用建議值」按鈕用的建議組合:
 *   owner / office 就是角色預設;主任 / 現場人員是「要開的話開這些最合理」——
 *   主任:自己日誌的結果、工人請假第一關、自己請假的結果
 *   現場人員:自己請假的結果
 */
export const ROLE_RECOMMENDED_PREFS: Record<
  UserRole,
  Record<NotificationCategory, boolean>
> = {
  owner: ROLE_DEFAULT_PREFS.owner,
  office_staff: ROLE_DEFAULT_PREFS.office_staff,
  reviewer: ROLE_DEFAULT_PREFS.reviewer,
  site_supervisor: {
    logs_to_review: false,
    log_results: true,
    leaves_to_review: true,
    leave_results: true,
    field_reports: false,
    leave_proxy: true,
  },
  // 現場人員被指定為代理人時要代送日誌 → 日誌結果(被退回要改)也建議開
  field_assistant: {
    logs_to_review: false,
    log_results: true,
    leaves_to_review: false,
    leave_results: true,
    field_reports: false,
    leave_proxy: true,
  },
};

/**
 * 這個人這個分類到底收不收?
 * 明確設定過 → 用設定值;沒設過 → 角色預設矩陣。
 */
export function isCategoryEnabled(
  prefs: NotificationPrefs | null | undefined,
  role: UserRole,
  category: NotificationCategory,
): boolean {
  const explicit = prefs?.[category];
  if (typeof explicit === "boolean") return explicit;
  return ROLE_DEFAULT_PREFS[role]?.[category] ?? false;
}

/** 給 UI 用:算出每個分類目前的生效值(明確值 + 角色預設補洞) */
export function resolvePrefs(
  prefs: NotificationPrefs | null | undefined,
  role: UserRole,
): Record<NotificationCategory, boolean> {
  const out = {} as Record<NotificationCategory, boolean>;
  for (const key of CATEGORY_KEYS) {
    out[key] = isCategoryEnabled(prefs, role, key);
  }
  return out;
}
