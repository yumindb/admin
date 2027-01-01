import { evaluateGeofence } from "@/lib/geo";

/** 「不在工地範圍內不能打卡」打開的時候,擋下來說的話 */
export const OUT_OF_RANGE_MESSAGE = "不在打卡範圍內。到工地再打，或申請補打卡";

/** 手機定位會飄,回報的誤差最多讓這麼多公尺 */
const MAX_SLACK_M = 100;

/**
 * 開關打開時,這張卡要不要擋。
 *   沒選工地、抓不到位置 → 擋;工地還沒設座標 → 沒得比,照收
 */
export function outOfRange(
  target: { lat: number | null; lng: number | null; geofence_radius_m: number } | null,
  fix: { lat: number; lng: number; accuracy_m: number | null } | null,
): boolean {
  if (!target) return true;
  if (target.lat === null || target.lng === null) return false;
  if (!fix) return true;
  const { distanceM } = evaluateGeofence(target, fix);
  return distanceM !== null && distanceM - Math.min(fix.accuracy_m ?? 0, MAX_SLACK_M) > target.geofence_radius_m;
}
