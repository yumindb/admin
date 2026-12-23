import { z } from "zod";

/**
 * 固定打卡地點(app_settings 的 `attendance.places`)— 辦公室、倉庫這種不是案件的地方。
 *
 * 核定人在「系統 → 設定 → 固定打卡地點」自己加。沒設的時候,打卡頁跟以前一樣要打字說明。
 * 打卡時把當下的名字一起寫進紀錄(attendance_events.place_name),之後改名或拿掉,舊紀錄不變。
 */
export const PLACES_SETTING_KEY = "attendance.places";
export const MAX_PLACES = 20;

export const PlaceSchema = z
  .object({
    id: z.string().trim().min(1).max(60),
    name: z.string().trim().min(1, "要填名稱").max(30, "名稱最多 30 個字"),
    /** 沒填座標也能用,只是不會自動選、不算距離 */
    lat: z.number().min(-90).max(90).nullable().default(null),
    lng: z.number().min(-180).max(180).nullable().default(null),
    radius_m: z.number().int().min(10, "範圍至少 10 公尺").max(5000, "範圍最多 5000 公尺").default(200),
  })
  .refine((p) => (p.lat === null) === (p.lng === null), { message: "座標要一起填", path: ["lat"] });

export type PunchPlace = z.infer<typeof PlaceSchema>;

export const PlacesSchema = z
  .array(PlaceSchema)
  .max(MAX_PLACES, `最多 ${MAX_PLACES} 個地點`)
  .refine((list) => new Set(list.map((p) => p.name)).size === list.length, "有兩個地點同名")
  .refine((list) => new Set(list.map((p) => p.id)).size === list.length, "地點重複，請重新整理再試");

/** 讀不到、壞掉 → 沒有固定地點(= 這個設定出現以前的樣子);一個壞的不影響其他的 */
export function parsePlaces(raw: unknown): PunchPlace[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((p) => {
    const res = PlaceSchema.safeParse(p);
    return res.success ? [res.data] : [];
  });
}
