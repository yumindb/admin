import type {
  LeaveRequest,
  LeaveStatus,
  LeaveType,
  UserRole,
} from "@/lib/types";

/**
 * 角色階層(由低到高)。簽核鏈 = 申請人之上所有角色,依序往上送。
 * field_assistant 是基層;owner 是最高,owner 本人不能送請假(沒人能簽)。
 *
 * 審閱人(reviewer,2026-09)**不在**這條階層裡:他只加簽日誌(跟流程無關),不簽任何人的假;
 * 自己請假直接給 owner 簽(見 getApprovalChain)。
 */
const ROLE_HIERARCHY: UserRole[] = [
  "field_assistant",
  "site_supervisor",
  "office_staff",
  "owner",
];

export const LEAVE_TYPE_LABEL: Record<LeaveType, string> = {
  personal: "事假",
  sick: "病假",
  official: "公假",
  annual: "特休",
  menstrual: "生理假",
  bereavement: "喪假",
  marriage: "婚假",
  other: "其他",
  comp: "補休",
};

export const LEAVE_STATUS_LABEL: Record<LeaveStatus, string> = {
  pending: "簽核中",
  approved: "已核准",
  rejected: "已退回",
  cancelled: "已取消",
};

export const LEAVE_STATUS_CLS: Record<LeaveStatus, string> = {
  pending: "bg-warning-soft text-warning border-warning-line",
  approved: "bg-success-soft text-success border-success-line",
  rejected: "bg-danger-soft text-destructive border-danger-line",
  cancelled: "bg-muted text-muted-foreground border-border",
};

export const ROLE_LABEL: Record<UserRole, string> = {
  field_assistant: "現場人員",
  site_supervisor: "工地主任",
  office_staff: "辦公室助理",
  reviewer: "審閱人",
  owner: "核定人",
};

/**
 * 申請人角色 → 簽核鏈(由低到高;不含申請人自己)。
 * owner 沒有上層,回空陣列;不能送。
 */
export function getApprovalChain(applicantRole: UserRole): UserRole[] {
  // 審閱人不在階層裡,請假直接由 owner 簽;也不會出現在別人的簽核鏈
  if (applicantRole === "reviewer") return ["owner"];
  const idx = ROLE_HIERARCHY.indexOf(applicantRole);
  if (idx < 0) return [];
  return ROLE_HIERARCHY.slice(idx + 1);
}

export function canApplyLeave(role: UserRole): boolean {
  return getApprovalChain(role).length > 0;
}

/**
 * 推進到下一關(已知當前 step 與 chain)。
 * 回 null 表示已是最後一關 → 整份 approved。
 */
export function nextStep(chain: UserRole[], current: UserRole | null): UserRole | null {
  if (!current) return null;
  const idx = chain.indexOf(current);
  if (idx < 0 || idx === chain.length - 1) return null;
  return chain[idx + 1];
}

/**
 * 算兩個時間之間的時數,四捨五入到 0.5。
 * 單純的時間差,不扣午休;請假時數用下面的 leaveHours。
 */
export function hoursBetween(startISO: string, endISO: string): number {
  const s = new Date(startISO).getTime();
  const e = new Date(endISO).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return 0;
  const hours = (e - s) / (1000 * 60 * 60);
  return Math.round(hours * 2) / 2;
}

export type LeaveDay = { start: number; end: number; lunchStart: number; lunchEnd: number; hours: number };

/** 一天的上班時間(台北):現場 08:00–17:00、辦公室 08:30–17:30(2026-12-27 Phil);午休 12:00–13:00,一天都算 8 小時 */
export const LEAVE_DAY: LeaveDay = { start: 8, end: 17, lunchStart: 12, lunchEnd: 13, hours: 8 };
export const OFFICE_LEAVE_DAY: LeaveDay = { ...LEAVE_DAY, start: 8.5, end: 17.5 };

export function leaveDayOf(role: UserRole): LeaveDay {
  return role === "field_assistant" || role === "site_supervisor" ? LEAVE_DAY : OFFICE_LEAVE_DAY;
}

/**
 * 補休只能請全天(8 小時)、上午或下午(各 4 小時;辦公室上午 3.5、下午 4.5 也都算 4)。
 * start / end = datetime-local 的字串;不是這三種 → 0
 */
export function compSlotHours(start: string, end: string, day: LeaveDay): 0 | 4 | 8 {
  if (start.slice(0, 10) !== end.slice(0, 10)) return 0;
  const hour = (s: string) => Number(s.slice(11, 13)) + Number(s.slice(14, 16)) / 60;
  const [a, b] = [hour(start), hour(end)];
  if (a === day.start && b === day.end) return 8;
  return (a === day.start && b === day.lunchStart) || (a === day.lunchEnd && b === day.end) ? 4 : 0;
}

const HOUR_MS = 60 * 60 * 1000;
const TAIPEI_OFFSET_MS = 8 * HOUR_MS;

/**
 * 請假時數(表單預覽與 server 都用這一支),單位 0.5 小時:
 *   - 同一天:時間差扣掉午休,最多 8 小時(現場 08:00–17:00 = 8、08:00–12:00 = 4)
 *   - 跨好幾天:每天只算上班時間那一段,整天就是 8 小時
 *   - 跨日但完全沒碰到上班時間(例:晚班 22:00–02:00)→ 照實際時間差
 */
export function leaveHours(startISO: string, endISO: string, work: LeaveDay = LEAVE_DAY): number {
  const plain = hoursBetween(startISO, endISO);
  if (plain <= 0) return 0;
  // 換成「台北時間的毫秒數」,日界與整點就能直接用除法算(台灣沒有夏令時間)
  const s = new Date(startISO).getTime() + TAIPEI_OFFSET_MS;
  const e = new Date(endISO).getTime() + TAIPEI_OFFSET_MS;
  const dayMs = 24 * HOUR_MS;
  const firstDay = Math.floor(s / dayMs);
  const lastDay = Math.floor((e - 1) / dayMs);
  const sameDay = firstDay === lastDay;

  let total = 0;
  for (let day = firstDay; day <= lastDay; day++) {
    const at = (hour: number) => day * dayMs + hour * HOUR_MS;
    const from = sameDay ? s : Math.max(s, at(work.start));
    const to = sameDay ? e : Math.min(e, at(work.end));
    if (to <= from) continue;
    const lunch = Math.max(
      0,
      Math.min(to, at(work.lunchEnd)) - Math.max(from, at(work.lunchStart)),
    );
    total += Math.min(work.hours, (to - from - lunch) / HOUR_MS);
  }
  if (total === 0 && !sameDay) return Math.min(plain, work.hours);
  return Math.round(total * 2) / 2;
}

const taipeiDate = (iso: string) => new Date(new Date(iso).getTime() + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);

/** 一段假涵蓋一整天的那幾天(台北日期)。現場 8–17、辦公室 8:30–17:30,兩種請滿一天都算 */
export function fullDayLeaveDates(startISO: string, endISO: string): string[] {
  const s = new Date(startISO).getTime() + TAIPEI_OFFSET_MS;
  const e = new Date(endISO).getTime() + TAIPEI_OFFSET_MS;
  const dayMs = 24 * HOUR_MS;
  const out: string[] = [];
  for (let day = Math.floor(s / dayMs); day * dayMs < e; day++) {
    if (s <= day * dayMs + OFFICE_LEAVE_DAY.start * HOUR_MS && e >= day * dayMs + LEAVE_DAY.end * HOUR_MS) {
      out.push(new Date(day * dayMs).toISOString().slice(0, 10));
    }
  }
  return out;
}

/**
 * 沒有事先申請:請假的第一天已經過了才送出。當天臨時請的不算(規定是當下通知並送出)。
 * 給簽核的人看,不擋送出。
 */
export function isLateLeave(r: Pick<LeaveRequest, "start_at" | "submitted_at">): boolean {
  if (!r.submitted_at) return false;
  return taipeiDate(r.submitted_at) > taipeiDate(r.start_at);
}

/**
 * 判斷使用者對某筆請假是否該看到簽核按鈕。
 * 條件:status='pending' + current_step === 我的 role + 我不是申請人(避免自己簽自己)
 */
export function canActOnLeave(
  req: Pick<LeaveRequest, "status" | "current_step" | "applicant_id">,
  myRole: UserRole,
  myUserId: string,
): boolean {
  if (req.status !== "pending") return false;
  if (req.applicant_id === myUserId) return false;
  return req.current_step === myRole;
}
