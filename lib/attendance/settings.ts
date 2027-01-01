import { cache } from "react";
import { z } from "zod";
import { readSetting } from "@/lib/settings";
import { createClient } from "@/lib/supabase/server";
import { PLACES_SETTING_KEY, parsePlaces, type PunchPlace } from "./places";

/**
 * 打卡功能的開關(app_settings 的 `attendance.punch`)。
 *
 * 核定人在「系統 → 設定」切換。關掉之後:
 *   - 打卡頁只剩班表與排休,導覽列改叫「我的班表」,手機底部不佔一格
 *   - 儀表板的「今日未打卡主任」、報表的「今日打卡儀表板」「工時對帳」、補登打卡都收起來
 *   - 以前的打卡紀錄留著,「現場出勤」照樣查得到
 *
 * 讀不到、壞掉一律當作「開」= 這個開關出現以前的樣子。
 *
 * `range_only` = 不在工地範圍內不能打卡(規則在 range.ts)。預設關:太遠照收、只標距離。
 */
export const PUNCH_SETTING_KEY = "attendance.punch";

export const PUNCH_OFF_MESSAGE = "打卡功能目前關閉，要用請核定人到「系統 → 設定」打開";

const PunchSettingSchema = z.object({ enabled: z.boolean(), range_only: z.boolean().catch(false).default(false) });
export type PunchSetting = z.infer<typeof PunchSettingSchema>;

export function parsePunchSetting(raw: unknown): PunchSetting {
  const res = PunchSettingSchema.safeParse(raw);
  return res.success ? res.data : { enabled: true, range_only: false };
}
export const parsePunchEnabled = (raw: unknown): boolean => parsePunchSetting(raw).enabled;

/** 同一個 request 只查一次(layout、頁面、server action 共用) */
export const loadPunchSetting = cache(async (): Promise<PunchSetting> => {
  return parsePunchSetting(await readSetting(await createClient(), PUNCH_SETTING_KEY));
});
export const loadPunchEnabled = async (): Promise<boolean> => (await loadPunchSetting()).enabled;

/** 固定打卡地點(辦公室、倉庫);沒設 = 空的 */
export const loadPunchPlaces = cache(async (): Promise<PunchPlace[]> => {
  return parsePlaces(await readSetting(await createClient(), PLACES_SETTING_KEY));
});
