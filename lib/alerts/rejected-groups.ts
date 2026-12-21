/** 退回後太久沒重送的日誌,同一位主任合成一組(儀表板「需要你出手」) */

export type StuckRejectedLog = {
  id: string;
  supervisorId: string;
  supervisorName: string;
  caseTitle: string;
  logDate: string;
  /** 退回幾天了 */
  days: number;
};

export type RejectedGroup = {
  supervisorId: string;
  supervisorName: string;
  maxDays: number;
  logs: StuckRejectedLog[];
};

/** 退回最久的排前面;組與組之間、組內都是 */
export function groupRejectedBySupervisor(logs: readonly StuckRejectedLog[]): RejectedGroup[] {
  const groups = new Map<string, RejectedGroup>();
  for (const l of [...logs].sort((a, b) => b.days - a.days)) {
    const g = groups.get(l.supervisorId);
    if (g) g.logs.push(l);
    else
      groups.set(l.supervisorId, {
        supervisorId: l.supervisorId,
        supervisorName: l.supervisorName,
        maxDays: l.days,
        logs: [l],
      });
  }
  return [...groups.values()];
}
