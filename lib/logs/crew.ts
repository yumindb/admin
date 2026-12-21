/**
 * 施工日誌的「今日上工」名單（2026-12）。
 *
 * 存在 daily_logs.manpower.crew（jsonb，不用 migration）：今天在這個工地上工的員工 id。
 * 主任寫日誌時，當天在這個案件打過上班卡的人自動勾好，主任只補沒打卡的人；
 * 送出後，出勤登記頁把名單當成「這個人這天在這個工地」的線索，會計按了才算數。
 *
 * 臨時叫來的點工沒有帳號，不在名單裡 — 照舊填「點工人數」。
 */

/** 一份日誌的名單最多幾個人（防呆，裕民工地人員約 20 人） */
export const MAX_CREW = 200;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** client 傳來或 jsonb 讀出來的名單 → 去重、只留 uuid；壞資料丟掉不炸 */
export function normalizeCrew(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string" || !UUID_RE.test(v)) continue;
    const id = v.toLowerCase();
    if (!out.includes(id)) out.push(id);
    if (out.length >= MAX_CREW) break;
  }
  return out;
}

/** daily_logs.manpower → 上工名單 */
export function crewOf(manpower: unknown): string[] {
  if (!manpower || typeof manpower !== "object") return [];
  return normalizeCrew((manpower as { crew?: unknown }).crew);
}

/**
 * 名單裡只上半天的人（2026-12-22，Evelyn：「日誌也要看得出是半天」）。
 * 存在 manpower.crew_half，一定是 crew 的子集；沒有這個欄位 = 全部全天（舊日誌照舊）。
 */
export function normalizeCrewHalf(raw: unknown, crew: readonly string[]): string[] {
  return normalizeCrew(raw).filter((id) => crew.includes(id));
}

/** daily_logs.manpower → 名單裡只上半天的人 */
export function crewHalfOf(manpower: unknown): string[] {
  if (!manpower || typeof manpower !== "object") return [];
  return normalizeCrewHalf((manpower as { crew_half?: unknown }).crew_half, crewOf(manpower));
}

/**
 * 名單上的人怎麼排：有打卡的 → 已經勾的 → 上次在這個工地的 → 其他人。
 * 回傳「常用」與「其他」兩組（其他人在手機上預設收起來）。
 */
export function orderCrewPeople<P extends { id: string; name: string }>(
  people: readonly P[],
  opts: { clocked: Record<string, string>; selected: readonly string[]; lastCrew: readonly string[] },
): { main: P[]; others: P[] } {
  const rank = (p: P) =>
    opts.clocked[p.id] ? 0 : opts.selected.includes(p.id) ? 1 : opts.lastCrew.includes(p.id) ? 2 : 3;
  const sorted = [...people].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "zh-Hant"));
  return { main: sorted.filter((p) => rank(p) < 3), others: sorted.filter((p) => rank(p) === 3) };
}
