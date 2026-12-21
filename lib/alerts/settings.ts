import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSetting } from "@/lib/settings";

/**
 * 提醒的天數與門檻(app_settings 的 `alerts.thresholds`)。
 *
 * 2026-12-21 以前這些數字散在各檔寫死;現在核定人在「儀表板 → 調整提醒天數」自己改。
 * 每個欄位都有預設(= 原本寫死的數字),讀不到、壞掉一律回預設,不會因此變成另一套規則。
 *
 * ⚠ 請假代理人補寫日誌的 3 天**不在這裡**:資料庫的 is_log_proxy() 也寫了一份,兩邊要一起改。
 */
export const ALERT_SETTINGS_KEY = "alerts.thresholds";

const days = (label: string, def: number, max: number) =>
  z.coerce
    .number({ error: `${label}要填數字` })
    .int(`${label}要填整數`)
    .min(1, `${label}至少 1`)
    .max(max, `${label}最多 ${max}`)
    .default(def);

export const AlertThresholdsSchema = z
  .object({
    /** 待簽的日誌等幾天亮紅燈 */
    pending_days: days("天數", 2, 60),
    /** 退回後幾天沒重送就提醒 */
    rejected_days: days("天數", 2, 60),
    /** 進行中的案件幾天沒有新日誌就提醒 */
    stale_case_days: days("天數", 5, 90),
    /** 預定完工日前幾天開始提醒 */
    due_soon_days: days("天數", 7, 90),
    /** 按「先不理」之後幾天再提醒 */
    snooze_days: days("天數", 7, 60),
    /** 進度比工期該有的進度低幾個百分點算落後 */
    behind_gap_pp: days("百分點", 20, 90),
    /** 簽核卡幾天才能強制退回 */
    force_reject_days: days("天數", 7, 90),
    /** 簽核卡幾天才能刪除整份 */
    force_delete_days: days("天數", 30, 365),
  })
  .refine((v) => v.force_delete_days >= v.force_reject_days, {
    path: ["force_delete_days"],
    message: "不能比「可以強制退回」的天數短",
  });

export type AlertThresholds = z.infer<typeof AlertThresholdsSchema>;

export const DEFAULT_ALERT_THRESHOLDS: AlertThresholds = AlertThresholdsSchema.parse({});

export function parseAlertThresholds(raw: unknown): AlertThresholds {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_ALERT_THRESHOLDS;
  const res = AlertThresholdsSchema.safeParse(raw);
  return res.success ? res.data : DEFAULT_ALERT_THRESHOLDS;
}

export async function loadAlertThresholds(supabase: SupabaseClient): Promise<AlertThresholds> {
  return parseAlertThresholds(await readSetting(supabase, ALERT_SETTINGS_KEY));
}
