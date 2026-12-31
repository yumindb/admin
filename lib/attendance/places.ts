import { z } from "zod";

/**
 * 固定打卡地點(app_settings 的 `attendance.places`)— 辦公室、倉庫這種不是案件的地方。
 *
 * 辦公室助理或核定人在「人事 → 打卡地點」自己加,系統不預先放任何地點(地址與座標也不寫進程式,repo 是公開的)。
 * 沒設的時候,打卡頁跟以前一樣要打字說明。
 *
 * 只停用、不刪除:舊的打卡紀錄存著地點的 id 與當下的名字,名單上留著才對得回來。
 */
export const PLACES_SETTING_KEY = "attendance.places";
export const MAX_PLACES = 50;

export const PlaceSchema = z
  .object({
    id: z.string().trim().min(1).max(60),
    name: z.string().trim().min(1, "要填名稱").max(30, "名稱最多 30 個字"),
    address: z.string().trim().max(120, "地址太長").default(""),
    /** 沒填位置也能用,只是不會自動選、不算距離 */
    lat: z.number().min(-90).max(90).nullable().default(null),
    lng: z.number().min(-180).max(180).nullable().default(null),
    radius_m: z.number().int().min(10, "範圍至少 10 公尺").max(5000, "範圍最多 5000 公尺").default(200),
    /** false = 停用:打卡時選不到 */
    active: z.boolean().default(true),
  })
  .refine((p) => (p.lat === null) === (p.lng === null), { message: "座標要一起填", path: ["lat"] });

export type PunchPlace = z.infer<typeof PlaceSchema>;

export const PlacesSchema = z
  .array(PlaceSchema)
  .max(MAX_PLACES, `最多 ${MAX_PLACES} 個地點`)
  // 停用的可以跟現在用的同名(搬家之後新的還是叫「辦公室」)
  .refine((list) => {
    const names = list.filter((p) => p.active).map((p) => p.name);
    return new Set(names).size === names.length;
  }, "已經有一個同名的地點")
  .refine((list) => new Set(list.map((p) => p.id)).size === list.length, "地點重複，請重新整理再試");

/** 讀不到、壞掉 → 沒有固定地點(= 這個設定出現以前的樣子);一個壞的不影響其他的 */
export function parsePlaces(raw: unknown): PunchPlace[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((p) => {
    const res = PlaceSchema.safeParse(p);
    return res.success ? [res.data] : [];
  });
}
