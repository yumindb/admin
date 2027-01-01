import { createServiceClient } from "@/lib/supabase/server";
import { noticeFlex } from "@/lib/line/flex";
import { sendNotification } from "@/lib/notifications/notify";
import {
  createAppMessages,
  truncateBody,
} from "@/lib/notifications/messages";
import { formatDateWindow, formatProxyFiller, leaveDateRange } from "@/lib/leave-proxy";
import type { ApprovalStage } from "@/lib/types";
import { links } from "@/lib/links";

/**
 * 各業務事件 → LINE 通知。由 server actions 在狀態變更成功後,
 * 用 `after(async () => { ... })` 呼叫(不阻塞 response;失敗只 log)。
 *
 * 收件規則(對應三關簽核 fill → audit → approve):
 *   日誌送出 / 重送     → office_staff(進 audit 關)
 *   audit 過關          → owner(進 approve 關)
 *   核定通過            → 該份日誌的主任
 *   退回(含強制退回)  → 該份日誌的主任
 *   請假送出 / 推進     → 現在可以處理的人;核准 / 退回 / 撤銷 → 申請人
 *   代送日誌的人指定 / 取消 → 那個人(migration-2.43)
 *   現場回報            → office_staff(排除回報人自己)
 *
 * 額度提醒:官方帳號免費方案每月只有 200 則推播。批簽走彙總通知
 * (notifyLogsBatch*)避免一次批 20 份就吃掉 20 則。
 *
 * 待辦類通知的按鈕一律深連到那一份(`/approvals/{logId}`),不連清單:
 * LINE 送出的訊息無法事後修改,舊卡片會一直寫著「待核定」。深連讓簽過的人
 * 點下去自動被 approvals/[id] 轉到 /logs/[id] 看到已核定,不會白點一趟
 * (2026-08 Phil 反映舊卡片分不出簽過沒)。
 */

function fmtDate(dateStr: string | null): string {
  if (!dateStr) return "—";
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return dateStr;
  return `${Number(m[2])}/${Number(m[3])}`;
}

function truncate(text: string | null, max: number): string {
  if (!text) return "";
  const t = text.trim();
  return t.length > max ? t.slice(0, max) + "…" : t;
}

async function loadLogContext(logId: string) {
  const supabase = createServiceClient();
  // select("*"):要順便拿 proxy_for(migration-2.43)— 寫死欄名的話,migration 沒跑時
  // 整個查詢失敗,所有日誌通知都會默默不發
  const { data: log } = await supabase
    .from("daily_logs")
    .select("*")
    .eq("id", logId)
    .maybeSingle();
  if (!log) return null;
  const proxyForId = (log.proxy_for as string | null | undefined) ?? null;
  const [{ data: caseRow }, { data: people }] = await Promise.all([
    supabase.from("cases").select("name").eq("id", log.case_id).maybeSingle(),
    supabase
      .from("profiles")
      .select("id, full_name")
      .in("id", [log.supervisor_id as string, ...(proxyForId ? [proxyForId] : [])]),
  ]);
  const nameOf = (id: string | null) =>
    (people ?? []).find((p) => p.id === id)?.full_name as string | undefined;
  const fillerName = nameOf(log.supervisor_id as string) ?? "主任";
  return {
    logDate: log.log_date as string | null,
    supervisorId: log.supervisor_id as string,
    /** 代理填寫時 = 請假的主任(站內消息也要讓他知道);本人填 = null */
    proxyForId,
    caseName: (caseRow?.name as string | undefined) ?? "未知案件",
    /** 填表人;代理日誌顯示「王小明（代理 陳主任）」 */
    supervisorName: formatProxyFiller(fillerName, proxyForId ? nameOf(proxyForId) ?? "主任" : null),
  };
}

/** 通知卡片上的填表人那一行:本人填寫「主任:X」,代理填寫「填表:X（代理 Y）」 */
function fillerLine(ctx: { proxyForId: string | null; supervisorName: string }): string {
  return ctx.proxyForId ? `填表：${ctx.supervisorName}` : `主任：${ctx.supervisorName}`;
}

// ============================================================
// 日誌簽核
// ============================================================

/** 主任送出(或重送)日誌 → 通知辦公室助理審核 */
export async function notifyLogSubmitted(logId: string): Promise<void> {
  const ctx = await loadLogContext(logId);
  if (!ctx) return;
  await sendNotification({
    eventType: "log_submitted",
    relatedId: logId,
    recipients: { roles: ["office_staff"] },
    altText: "新日誌待審核",
    message: noticeFlex({
      title: "新日誌待審核",
      lines: [
        `案件：${ctx.caseName}`,
        `日期：${fmtDate(ctx.logDate)}`,
        fillerLine(ctx),
      ],
      tone: "amber",
      buttonLabel: "去審核",
      buttonPath: links.approval(logId),
    }),
  });
}

/**
 * 被退回的日誌修正後重新送出 → 通知辦公室助理重新審核。
 *
 * 跟首次送出分開一個 event_type:訊息要講清楚這是「改好的退件」而不是新日誌,
 * 去重視窗也才不會跟前一則「新日誌待審核」互相蓋掉。
 */
export async function notifyLogResubmitted(logId: string): Promise<void> {
  const ctx = await loadLogContext(logId);
  if (!ctx) return;
  await sendNotification({
    eventType: "log_resubmitted",
    relatedId: logId,
    recipients: { roles: ["office_staff"] },
    altText: "退回的日誌已修正",
    message: noticeFlex({
      title: "退回的日誌已修正",
      lines: [
        `案件：${ctx.caseName}`,
        `日期：${fmtDate(ctx.logDate)}`,
        fillerLine(ctx),
      ],
      tone: "amber",
      buttonLabel: "去重新審核",
      buttonPath: links.approval(logId),
    }),
  });
}

/** 辦公室審核通過 → 通知老闆核定 */
export async function notifyLogAwaitingApproval(logId: string): Promise<void> {
  const ctx = await loadLogContext(logId);
  if (!ctx) return;
  await sendNotification({
    eventType: "log_to_approve",
    relatedId: logId,
    recipients: { roles: ["owner"] },
    altText: "日誌待你核定",
    message: noticeFlex({
      title: "日誌待你核定",
      lines: [
        `案件：${ctx.caseName}`,
        `日期：${fmtDate(ctx.logDate)}`,
        fillerLine(ctx),
      ],
      tone: "amber",
      buttonLabel: "去核定",
      buttonPath: links.approval(logId),
    }),
  });
}

// 審閱人的加簽(2026-09-13)跟流程無關、簽不簽隨意 → 刻意**不發** LINE 通知。

/**
 * 老闆核定通過 → 通知該份日誌的主任。
 * 核定人有留意見時把意見一起帶進卡片(2026-08:意見以前只留在系統裡沒人看到)。
 */
export async function notifyLogApproved(
  logId: string,
  comment?: string | null,
): Promise<void> {
  const ctx = await loadLogContext(logId);
  if (!ctx) return;
  const note = comment?.trim();
  await sendNotification({
    eventType: "log_approved",
    relatedId: logId,
    recipients: { profileIds: [ctx.supervisorId] },
    altText: note ? "日誌已核定（有意見）" : "日誌已核定",
    message: noticeFlex({
      title: note ? "日誌已核定，核定人有意見" : "日誌已核定",
      lines: [
        `案件：${ctx.caseName}`,
        `日期：${fmtDate(ctx.logDate)}`,
        ...(note ? [`意見：${truncate(note, 60)}`] : []),
      ],
      tone: note ? "amber" : "green",
      buttonLabel: "查看日誌",
      buttonPath: links.log(logId),
    }),
  });
}

/** 任一關退回(含強制退回)→ 通知該份日誌的主任 */
export async function notifyLogRejected(
  logId: string,
  comment: string,
  opts?: { forced?: boolean },
): Promise<void> {
  const ctx = await loadLogContext(logId);
  if (!ctx) return;
  await sendNotification({
    eventType: "log_rejected",
    relatedId: logId,
    recipients: { profileIds: [ctx.supervisorId] },
    altText: "日誌被退回",
    message: noticeFlex({
      title: opts?.forced ? "日誌被強制退回" : "日誌被退回",
      lines: [
        `案件：${ctx.caseName}`,
        `日期：${fmtDate(ctx.logDate)}`,
        `原因：${truncate(comment, 60) || "—"}`,
      ],
      tone: "red",
      buttonLabel: "去修改重送",
      buttonPath: links.log(logId),
    }),
  });
}

// ============================================================
// 站內消息(app_messages)— 不走 LINE,不需綁定,登入就看得到
// ============================================================
//
// 2026-08-04 業主回報:「日誌我核過的,但是我有在下面給意見,可是底下的人
// 他們那裡不會跳通知出來。」上面那些 notify* 全部只送給綁了 LINE 的人,
// 而底下的人沒綁也不打算綁 — 所以簽核意見另外走站內消息這條路。
//
// 業主拍板的投遞規則:「有意見,再有消息就好」— 通過但沒留意見不發消息。

const STAGE_ACTION_LABEL: Record<ApprovalStage, string> = {
  fill: "填表",
  review: "審閱",
  audit: "審核",
  approve: "核定",
};

/** 日誌消息連到簽核歷程那一段(意見的正本在那裡) */
function logTrailLink(logId: string): string {
  return links.log(logId, "approval-trail");
}

/**
 * 一份日誌的「相關人」— 主任(代理日誌再加上請假的主任)+ 這份日誌前面關卡經手過的簽核人。
 *
 * 為什麼不是只有主任:老闆在核定關留的意見,前面審過的助理也該知道
 * (業主說的「底下的人」不只主任)。經手人從 log_approvals 撈,
 * 不分輪次 — 一份日誌經手的人最多三四個,不值得為此加條件。
 */
async function loadLogStakeholders(
  logId: string,
  ctx: { supervisorId: string; proxyForId: string | null },
): Promise<string[]> {
  const supabase = createServiceClient();
  const { data } = await supabase
    .from("log_approvals")
    .select("approver_id")
    .eq("log_id", logId);
  // 代理日誌:填表的代理人 + 請假的主任都算(主任回來要知道自己工地的日誌被說了什麼)
  const ids = new Set<string>([ctx.supervisorId]);
  if (ctx.proxyForId) ids.add(ctx.proxyForId);
  for (const row of (data ?? []) as { approver_id: string | null }[]) {
    if (row.approver_id) ids.add(row.approver_id);
  }
  return Array.from(ids);
}

async function loadActorName(actorId: string | null): Promise<string> {
  if (!actorId) return "簽核人";
  const supabase = createServiceClient();
  const { data } = await supabase
    .from("profiles")
    .select("full_name")
    .eq("id", actorId)
    .maybeSingle();
  return (data?.full_name as string | null) ?? "簽核人";
}

/**
 * 簽核通過**但有留意見** → 發站內消息給主任與前面關卡的經手人。
 * 沒留意見不呼叫這支(呼叫了也會因為 body 空而直接 return)。
 */
export async function messageLogComment(
  logId: string,
  stage: ApprovalStage,
  comment: string,
  actorId: string,
): Promise<void> {
  const body = truncateBody(comment);
  if (!body) return;
  const ctx = await loadLogContext(logId);
  if (!ctx) return;
  const [stakeholders, actorName] = await Promise.all([
    loadLogStakeholders(logId, ctx),
    loadActorName(actorId),
  ]);
  await createAppMessages({
    eventType: "log_comment",
    profileIds: stakeholders,
    actorId,
    relatedId: logId,
    title: `${ctx.caseName} ${fmtDate(ctx.logDate)}｜${STAGE_ACTION_LABEL[stage]}通過，有意見`,
    body: `${actorName}：${body}`,
    link: logTrailLink(logId),
  });
}

/** 退回(含強制退回)→ 站內消息(退回一定有原因,所以一律發) */
export async function messageLogRejected(
  logId: string,
  comment: string,
  actorId: string,
  opts?: { forced?: boolean },
): Promise<void> {
  const ctx = await loadLogContext(logId);
  if (!ctx) return;
  const [stakeholders, actorName] = await Promise.all([
    loadLogStakeholders(logId, ctx),
    loadActorName(actorId),
  ]);
  await createAppMessages({
    eventType: "log_rejected",
    profileIds: stakeholders,
    actorId,
    relatedId: logId,
    title: `${ctx.caseName} ${fmtDate(ctx.logDate)}｜日誌被${opts?.forced ? "強制" : ""}退回`,
    body: `${actorName}：${truncateBody(comment) ?? "（沒有填寫原因）"}`,
    link: logTrailLink(logId),
  });
}

/**
 * 送出後被修改 → 站內消息(2026-08-04 業主追加:「改了日誌也做通知」)。
 *
 * 誰該知道:
 *   - 日誌的主任 — 他填的東西被改了,不能只在畫面上掛個「經助理修改」標籤等他自己發現
 *   - 前面關卡經手過的人 — 他們簽的是舊版本
 *   - 重送(退回改完)時再加上**全部辦公室助理** — 這份會回到他們的待審核清單,
 *     跟 notifyLogResubmitted 的 LINE 收件人一致(但這條不需要綁 LINE)
 *
 * 內容只講「改了哪些欄位」,前後對照在日誌頁的編輯軌跡(連結帶 #edit-trail)。
 */
export async function messageLogEdited(
  logId: string,
  editorId: string,
  /** 改了哪些欄位;`null` = 這條路徑算不出差異(主任的 classic 重送) */
  changedLabels: string[] | null,
  opts?: { resubmitted?: boolean },
): Promise<void> {
  const ctx = await loadLogContext(logId);
  if (!ctx) return;
  const [stakeholders, editorName] = await Promise.all([
    loadLogStakeholders(logId, ctx),
    loadActorName(editorId),
  ]);
  const changedText =
    changedLabels === null
      ? "已修正並重新送出"
      : changedLabels.length > 0
        ? `改了：${changedLabels.join("、")}`
        : "內容沒有變動，直接重送";
  await createAppMessages({
    eventType: "log_edited",
    profileIds: stakeholders,
    // 重送 → 全部助理都要知道(這份會回到他們的待審核清單)
    roles: opts?.resubmitted ? ["office_staff"] : undefined,
    actorId: editorId,
    relatedId: logId,
    title: opts?.resubmitted
      ? `${ctx.caseName} ${fmtDate(ctx.logDate)}｜退回的日誌已修正並重新送出`
      : `${ctx.caseName} ${fmtDate(ctx.logDate)}｜日誌被修改`,
    body: `${editorName}：${changedText}`,
    link: links.log(logId, "edit-trail"),
  });
}

/** 撤回核定 → 站內消息(已核定的日誌被拉回來改,經手的人都該知道) */
export async function messageLogRevoked(
  logId: string,
  reason: string,
  actorId: string,
): Promise<void> {
  const ctx = await loadLogContext(logId);
  if (!ctx) return;
  const [stakeholders, actorName] = await Promise.all([
    loadLogStakeholders(logId, ctx),
    loadActorName(actorId),
  ]);
  await createAppMessages({
    eventType: "log_revoked",
    profileIds: stakeholders,
    actorId,
    relatedId: logId,
    title: `${ctx.caseName} ${fmtDate(ctx.logDate)}｜核定被撤回，回到審核關`,
    body: `${actorName}：${truncateBody(reason) ?? "（沒有填寫原因）"}`,
    link: logTrailLink(logId),
  });
}

// ============================================================
// 批簽彙總(省額度:一批只送一則,不逐份推播)
// ============================================================

/** 辦公室批次審核通過 N 份 → 通知核定人一則彙總 */
export async function notifyLogsBatchAwaitingApproval(
  count: number,
): Promise<void> {
  if (count <= 0) return;
  await sendNotification({
    eventType: "log_batch_to_approve",
    relatedId: null,
    recipients: { roles: ["owner"] },
    altText: `有 ${count} 份日誌待你核定`,
    message: noticeFlex({
      title: `有 ${count} 份日誌待你核定`,
      lines: ["前面關卡已通過，等你簽名核定。"],
      tone: "amber",
      buttonLabel: "去核定",
      buttonPath: "/approvals",
    }),
  });
}

/** 老闆批次核定 → 依主任分組,各送一則彙總 */
export async function notifyLogsBatchApproved(logIds: string[]): Promise<void> {
  if (logIds.length === 0) return;
  const supabase = createServiceClient();
  const { data: logs } = await supabase
    .from("daily_logs")
    .select("id, supervisor_id")
    .in("id", logIds);
  if (!logs || logs.length === 0) return;

  const countBySupervisor = new Map<string, number>();
  for (const log of logs) {
    const sid = log.supervisor_id as string;
    countBySupervisor.set(sid, (countBySupervisor.get(sid) ?? 0) + 1);
  }
  for (const [supervisorId, count] of countBySupervisor) {
    await sendNotification({
      eventType: "log_batch_approved",
      relatedId: null,
      recipients: { profileIds: [supervisorId] },
      altText: `你的 ${count} 份日誌已核定`,
      message: noticeFlex({
        title: `你的 ${count} 份日誌已核定`,
        lines: ["核定人已簽名核定，PDF 產生中。"],
        tone: "green",
        buttonLabel: "查看日誌",
        buttonPath: "/logs",
      }),
    });
  }
}

// ============================================================
// 請假
// ============================================================

/** 代送日誌的通知用 */
async function loadLeaveContext(requestId: string) {
  const supabase = createServiceClient();
  // select("*"):順便拿 proxy_id(migration-2.43;寫死欄名的話 migration 沒跑時請假通知全停)
  const { data: req } = await supabase
    .from("leave_requests")
    .select("*")
    .eq("id", requestId)
    .maybeSingle();
  if (!req) return null;
  const { data: applicant } = await supabase
    .from("profiles")
    .select("full_name")
    .eq("id", req.applicant_id)
    .maybeSingle();
  return {
    applicantName: (applicant?.full_name as string | undefined) ?? "同事",
    proxyId: (req.proxy_id as string | null | undefined) ?? null,
    /** 代理人看的期間只到日期(9/28–9/30)— 代理的單位是「哪幾天的日誌」 */
    proxyWindow: formatDateWindow(
      leaveDateRange(req.start_at as string, req.end_at as string),
    ),
  };
}

/** 送出、判定完假別、推進到下一關 → 通知現在可以處理的人(LINE);清單在消息頁與請假頁 */
export async function notifyLeaveWaiting(requestId: string, first: boolean): Promise<void> {
  const { loadLeaveDetail } = await import("@/lib/leaves/data");
  const { leaveTitle, lengthText, periodText } = await import("@/lib/leaves/rules");
  const d = await loadLeaveDetail(requestId);
  if (!d || d.signers.length === 0) return;
  const f = d.form;
  const title = f.leave_type === "other" && f.pay_type === "monthly" ? "假單要先判定假別" : "假單待你簽核";
  await sendNotification({
    eventType: first ? "leave_submitted" : "leave_advanced",
    relatedId: requestId,
    recipients: { profileIds: d.signers.map((s) => s.id) },
    altText: title,
    message: noticeFlex({
      title,
      lines: [`申請人：${f.applicant}`, `假別：${leaveTitle(f)}`, `期間：${periodText(f)}，${lengthText({ ...f, type: f.leave_type })}`],
      tone: "amber",
      buttonLabel: "去處理",
      buttonPath: links.leave(requestId),
    }),
  });
}

/** 核准、退回、撤銷、復職 → 告訴申請人(站內消息 + LINE;現場人員多半沒綁 LINE) */
async function tellLeaveApplicant(
  requestId: string,
  actorId: string,
  eventType: "leave_approved" | "leave_rejected" | "leave_changed",
  title: string,
  text: string | undefined,
): Promise<void> {
  const { loadLeaveDetail } = await import("@/lib/leaves/data");
  const { leaveTitle, periodText } = await import("@/lib/leaves/rules");
  const form = (await loadLeaveDetail(requestId))?.form;
  if (!form) return;
  const what = `${leaveTitle(form)}，${periodText(form)}`;
  await Promise.all([
    createAppMessages({
      eventType,
      profileIds: [form.applicant_id],
      title,
      body: truncateBody(text ? `${what}。${text}` : what),
      link: links.leave(requestId),
      relatedId: requestId,
      actorId,
    }),
    sendNotification({
      eventType,
      relatedId: requestId,
      recipients: { profileIds: [form.applicant_id] },
      altText: title,
      message: noticeFlex({
        title,
        lines: [what, ...(text ? [truncate(text, 60)] : [])],
        tone: eventType === "leave_approved" ? "green" : eventType === "leave_rejected" ? "red" : "amber",
        buttonLabel: "查看假單",
        buttonPath: links.leave(requestId),
      }),
    }),
  ]);
}

export async function notifyLeaveResolved(
  requestId: string,
  decision: "approved" | "rejected",
  comment: string | undefined,
  actorId: string,
): Promise<void> {
  const approved = decision === "approved";
  await tellLeaveApplicant(
    requestId,
    actorId,
    approved ? "leave_approved" : "leave_rejected",
    approved ? "假單已核准" : "假單被退回",
    comment && `${approved ? "意見" : "原因"}：${comment}`,
  );
}

/** 留職停薪核准 → 會計辦勞健保續保或退保。其他假別什麼都不做 */
export async function messageStopInsurance(requestId: string, actorId: string): Promise<void> {
  const { createServiceClient } = await import("@/lib/supabase/server");
  const { data } = await createServiceClient()
    .from("leave_requests")
    .select("applicant_id, leave_type, date_from, date_to")
    .eq("id", requestId)
    .maybeSingle();
  if (data?.leave_type !== "unpaid") return;
  const name = await employeeName(data.applicant_id as string);
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
  await createAppMessages({
    eventType: "stop_insurance",
    profileIds: await officeIds(),
    title: `${name}留職停薪，勞健保要辦續保或退保`,
    body: `${md(data.date_from as string)} 到 ${md(data.date_to as string)}`,
    link: links.leave(requestId),
    relatedId: requestId,
    actorId,
    dedupe: false,
  });
}

/** 留職停薪快結束 → 本人與會計。backOn = 復職那天 */
export async function messageStopReturn(s: { id: string; employeeId: string; backOn: string }): Promise<void> {
  const day = `${Number(s.backOn.slice(5, 7))}/${Number(s.backOn.slice(8))}`;
  const common = { eventType: "stop_return" as const, link: links.leave(s.id), relatedId: s.id, actorId: null };
  await Promise.all([
    createAppMessages({ ...common, profileIds: [s.employeeId], title: `你 ${day} 復職`, body: "那天起照常上班、打卡。日期要改，先跟會計說" }),
    createAppMessages({
      ...common,
      profileIds: (await officeIds()).filter((id) => id !== s.employeeId),
      title: `${await employeeName(s.employeeId)} ${day} 復職`,
      body: "先聯絡本人確認，勞健保也要辦",
    }),
  ]);
}

async function employeeName(id: string): Promise<string> {
  const { createServiceClient } = await import("@/lib/supabase/server");
  const { data } = await createServiceClient().from("employees").select("full_name").eq("id", id).maybeSingle();
  return (data?.full_name as string | undefined) ?? "員工";
}

export async function notifyLeaveChanged(requestId: string, text: string, actorId: string): Promise<void> {
  await tellLeaveApplicant(requestId, actorId, "leave_changed", "假單有變動", text);
}

// ============================================================
// 加班單(migration-2.61)
// ============================================================

/** 送出、推進到下一關 → 通知現在可以簽的人(LINE);待簽的清單在消息頁與加班頁 */
export async function notifyOvertimeWaiting(requestId: string, first: boolean): Promise<void> {
  const { loadFormDetail, formHours } = await import("@/lib/overtime/data");
  const d = await loadFormDetail(requestId);
  if (!d || d.signers.length === 0) return;
  await sendNotification({
    eventType: first ? "overtime_submitted" : "overtime_advanced",
    relatedId: requestId,
    recipients: { profileIds: d.signers.map((s) => s.id) },
    altText: "加班單待你簽核",
    message: noticeFlex({
      title: "加班單待你簽核",
      lines: [
        `申請人：${d.form.applicant}`,
        `日期：${[...new Set(d.form.items.map((i) => `${Number(i.date.slice(5, 7))}/${Number(i.date.slice(8))}`))].join("、")}`,
        `共 ${formHours(d.form)} 小時${d.form.items.some((i) => i.late) ? "（事後補單）" : ""}`,
      ],
      tone: "amber",
      buttonLabel: "去簽核",
      buttonPath: links.overtime(requestId),
    }),
  });
}

/** 核准 / 退回 → 告訴申請人(站內消息 + LINE;現場人員多半沒綁 LINE) */
export async function notifyOvertimeResolved(
  requestId: string,
  decision: "approved" | "rejected",
  comment: string | undefined,
  actorId: string,
): Promise<void> {
  const { loadFormDetail, formHours } = await import("@/lib/overtime/data");
  const d = await loadFormDetail(requestId);
  if (!d) return;
  const approved = decision === "approved";
  const eventType = approved ? "overtime_approved" : "overtime_rejected";
  const title = approved ? "加班單已核准" : "加班單被退回";
  const what = `${d.form.form_no}，共 ${formHours(d.form)} 小時`;
  await Promise.all([
    createAppMessages({
      eventType,
      profileIds: [d.form.applicant_id],
      title,
      body: truncateBody(comment ? `${what}。${comment}` : what),
      link: links.overtime(requestId),
      relatedId: requestId,
      actorId,
    }),
    sendNotification({
      eventType,
      relatedId: requestId,
      recipients: { profileIds: [d.form.applicant_id] },
      altText: title,
      message: noticeFlex({
        title,
        lines: [what, ...(comment ? [`${approved ? "意見" : "原因"}：${truncate(comment, 60)}`] : [])],
        tone: approved ? "green" : "red",
        buttonLabel: "查看加班單",
        buttonPath: links.overtime(requestId),
      }),
    }),
  ]);
}

// ============================================================
// 預支、津貼(migration-2.62)。LINE 與站內消息都不寫金額、原因
// ============================================================

/** 送出、推進到下一關、核准後等匯款 → 通知現在要處理的人(LINE) */
export async function notifyRequestWaiting(
  requestId: string,
  what: "request_submitted" | "request_advanced" | "request_to_pay",
): Promise<void> {
  const [{ loadRequestDetail }, { requestTitle }] = await Promise.all([
    import("@/lib/requests/data"),
    import("@/lib/requests/types"),
  ]);
  const d = await loadRequestDetail(requestId);
  if (!d || d.signers.length === 0) return;
  const title = what === "request_to_pay" ? "預支已核准，等你匯款" : `${requestTitle(d.request)}待你簽核`;
  await sendNotification({
    eventType: what,
    relatedId: requestId,
    recipients: { profileIds: d.signers.map((s) => s.id) },
    altText: title,
    message: noticeFlex({
      title,
      lines: [`申請人：${d.request.applicant}`, d.request.form_no],
      tone: "amber",
      buttonLabel: what === "request_to_pay" ? "去處理" : "去簽核",
      buttonPath: links.request(requestId),
    }),
  });
}

/** 核准 / 退回 / 已匯款 → 告訴申請人(站內消息 + LINE) */
export async function notifyRequestResolved(
  requestId: string,
  result: "approved" | "rejected" | "paid",
  actorId: string,
): Promise<void> {
  const [{ loadRequestDetail }, { requestTitle }] = await Promise.all([
    import("@/lib/requests/data"),
    import("@/lib/requests/types"),
  ]);
  const d = await loadRequestDetail(requestId);
  if (!d) return;
  const eventType = `request_${result}` as const;
  const title = `${requestTitle(d.request)}${{ approved: "已核准", rejected: "被退回", paid: "已匯款" }[result]}`;
  const link = links.request(requestId);
  await Promise.all([
    createAppMessages({
      eventType,
      profileIds: [d.request.applicant_id],
      title,
      body: d.request.form_no,
      link,
      relatedId: requestId,
      actorId,
    }),
    sendNotification({
      eventType,
      relatedId: requestId,
      recipients: { profileIds: [d.request.applicant_id] },
      altText: title,
      message: noticeFlex({
        title,
        lines: [d.request.form_no],
        tone: result === "rejected" ? "red" : "green",
        buttonLabel: "查看申請單",
        buttonPath: link,
      }),
    }),
  ]);
}

// ============================================================
// 離職(migration-2.63)。不寫原因、不寫金額
// ============================================================

/** 送出、推進到下一關 → 通知現在要簽收的人(LINE) */
export async function notifyLeavingWaiting(
  leavingId: string,
  what: "leaving_submitted" | "leaving_advanced",
): Promise<void> {
  const { loadLeavingDetail } = await import("@/lib/leaving/data");
  const d = await loadLeavingDetail(leavingId);
  if (!d || d.signers.length === 0) return;
  const title = "離職單待你簽收";
  await sendNotification({
    eventType: what,
    relatedId: leavingId,
    recipients: { profileIds: d.signers.map((s) => s.id) },
    altText: title,
    message: noticeFlex({
      title,
      lines: [`${d.leaving.name}，做到 ${d.leaving.last_on.replaceAll("-", "/")}`, d.leaving.form_no],
      tone: "amber",
      buttonLabel: "去簽收",
      buttonPath: links.leaving(leavingId),
    }),
  });
}

/** 最後上班日改了 / 撤回 → 告訴本人(站內消息 + LINE)。同一張可能改好幾次,每次都要通知 */
export async function messageLeavingChanged(
  leavingId: string,
  what: "date" | "withdrawn",
  actorId: string,
): Promise<void> {
  const { loadLeavingDetail } = await import("@/lib/leaving/data");
  const d = await loadLeavingDetail(leavingId);
  if (!d?.person.account) return;
  const title = what === "date" ? `最後上班日定為 ${d.leaving.last_on.replaceAll("-", "/")}` : "離職申請已撤回";
  await Promise.all([
    createAppMessages({
      eventType: "leaving_changed",
      profileIds: [d.leaving.employee_id],
      title,
      body: d.leaving.form_no,
      link: "/me/leaving",
      relatedId: leavingId,
      actorId,
    }),
    sendNotification({
      eventType: "leaving_changed",
      relatedId: leavingId,
      recipients: { profileIds: [d.leaving.employee_id] },
      altText: title,
      message: noticeFlex({
        title,
        lines: [d.leaving.form_no],
        tone: "amber",
        buttonLabel: "查看",
        buttonPath: "/me/leaving",
      }),
      dedupe: false,
    }),
  ]);
}

// ============================================================
// 證照、送訓、守則(migration-2.66)
// ============================================================

/** 有證照等確認 → 登記的會計;沒有登記就給核定人(LINE;站內看導覽列的數字) */
export async function notifyCertReview(certId: string): Promise<void> {
  const [{ loadCert }, { createServiceClient }] = await Promise.all([
    import("@/lib/certs/data"),
    import("@/lib/supabase/server"),
  ]);
  const found = await loadCert(certId);
  if (!found) return;
  const db = createServiceClient();
  const signers = async (step: string) =>
    ((await db.rpc("hr_signers", { p_applicant: found.cert.employee_id, p_step: step })).data ?? []) as string[];
  const accountants = await signers("accountant");
  const title = "證照等你確認";
  await sendNotification({
    eventType: "cert_submitted",
    relatedId: certId,
    recipients: { profileIds: accountants.length > 0 ? accountants : await signers("owner") },
    altText: title,
    message: noticeFlex({
      title,
      lines: [`${found.cert.person}：${found.cert.name}`],
      tone: "amber",
      buttonLabel: "去確認",
      buttonPath: "/certs?view=todo",
    }),
    dedupe: false,
  });
}

/** 歸檔、退回、公司送訓 → 告訴本人(站內消息 + LINE) */
export async function messageCert(
  certId: string,
  what: "confirmed" | "rejected" | "training",
  actorId: string,
): Promise<void> {
  const { loadCert } = await import("@/lib/certs/data");
  const found = await loadCert(certId);
  if (!found) return;
  const { cert } = found;
  const eventType = `cert_${what}` as const;
  const title = {
    confirmed: `${cert.name}已歸檔`,
    rejected: `${cert.name}被退回，請重新上傳`,
    training: cert.bound ? `公司送訓：${cert.name}，請先簽約定書` : `公司送訓：${cert.name}`,
  }[what];
  const body =
    what === "rejected"
      ? cert.reject_reason
      : what === "training" && cert.due_on
        ? `${cert.due_on.replaceAll("-", "/")} 前要上傳證書`
        : null;
  await Promise.all([
    createAppMessages({ eventType, profileIds: [cert.employee_id], title, body, link: "/certs", relatedId: certId, actorId }),
    sendNotification({
      eventType,
      relatedId: certId,
      recipients: { profileIds: [cert.employee_id] },
      altText: title,
      message: noticeFlex({
        title,
        lines: body ? [body] : [],
        tone: what === "rejected" ? "red" : what === "training" ? "amber" : "green",
        buttonLabel: "查看",
        buttonPath: "/certs",
      }),
      dedupe: false,
    }),
  ]);
}

/** 證照快到期:本人一張一則;會計、協理(沒登記會計就核定人)合併成一則。其他人不通知(個資) */
export async function messageCertsExpiring(
  due: readonly { id: string; name: string; expOn: string; employeeId: string }[],
  today: string,
): Promise<void> {
  const { createServiceClient } = await import("@/lib/supabase/server");
  const db = createServiceClient();
  const nobody = "00000000-0000-0000-0000-000000000000";
  const signers = async (step: string) =>
    ((await db.rpc("hr_signers", { p_applicant: nobody, p_step: step })).data ?? []) as string[];
  const [accountants, deputies] = await Promise.all([signers("accountant"), signers("deputy")]);
  const office = [...new Set([...(accountants.length > 0 ? accountants : await signers("owner")), ...deputies])];
  await Promise.all([
    ...due.flatMap((c) => {
      const day = c.expOn.replaceAll("-", "/");
      const title = c.expOn < today ? `${c.name}已經過期` : `${c.name} ${day} 到期`;
      const body = "請跟會計安排回訓";
      return [
        createAppMessages({ eventType: "cert_expiring", profileIds: [c.employeeId], title, body, link: "/certs", relatedId: c.id, actorId: null }),
        sendNotification({
          eventType: "cert_expiring",
          relatedId: c.id,
          recipients: { profileIds: [c.employeeId] },
          altText: title,
          message: noticeFlex({ title, lines: [body], tone: "amber", buttonLabel: "查看", buttonPath: "/certs" }),
          dedupe: false,
        }),
      ];
    }),
    createAppMessages({
      eventType: "cert_expiring",
      profileIds: office,
      title: `${due.length} 張證照快到期或已過期`,
      body: null,
      link: "/certs?view=todo",
      relatedId: null,
      actorId: null,
    }),
  ]);
}

/** 守則有新版 → 要簽的人每人一則站內消息。LINE 不發(一次就吃掉全公司的額度) */
export async function messageHandbookPublished(handbookId: string, actorId: string): Promise<void> {
  const { loadHandbookSigners } = await import("@/lib/certs/data");
  const people = await loadHandbookSigners(handbookId);
  await createAppMessages({
    eventType: "handbook_published",
    profileIds: people.filter((p) => p.account).map((p) => p.id),
    title: "員工守則有更新，請看完簽名",
    body: null,
    link: "/certs/handbook",
    relatedId: handbookId,
    actorId,
  });
}

// ============================================================
// 請假代理人(migration-2.43)
// ============================================================
//
// 代理從「送出假單」就生效(不等核准),所以指定當下就通知代理人。
// 現場人員多半沒綁 LINE → 站內消息一定發(打卡頁上方也會出現「寫施工日誌」卡片);
// LINE 走 leave_proxy 分類,各角色預設開(很少發、又是一定要知道的事)。
// 兩條都不去重(dedupe: false):「指定 → 換人 → 再指定」每一則都是真的狀態變化,
// 被去重吞掉的話對方最後看到的會跟實際狀態相反。

export type LeaveProxyEndReason = "cancelled" | "rejected" | "changed" | "removed";

const PROXY_END_TEXT: Record<LeaveProxyEndReason, string> = {
  cancelled: "主任取消了這張假單，不用再代寫施工日誌了。",
  rejected: "這張假單被退回，不用再代寫施工日誌了。",
  changed: "代理人改成其他同事了，不用再代寫施工日誌。",
  removed: "代理人的指定已取消，不用再代寫施工日誌。",
};

/** 被指定為代理人 → 站內消息給代理人 */
export async function messageLeaveProxyAssigned(
  requestId: string,
  actorId: string,
): Promise<void> {
  const ctx = await loadLeaveContext(requestId);
  if (!ctx?.proxyId) return;
  await createAppMessages({
    eventType: "leave_proxy_assigned",
    profileIds: [ctx.proxyId],
    actorId,
    relatedId: requestId,
    dedupe: false,
    title: `${ctx.applicantName} 請假 ${ctx.proxyWindow}，指定你當代理人`,
    body:
      "請假那幾天工地的施工日誌麻煩你代寫：到「現場回報」最上面按「寫施工日誌」，" +
      "填完簽名送出，一樣會送辦公室審核。假單還在簽核中也可以先寫。",
    link: "/logs",
  });
}

/** 被指定為代理人 → LINE 給代理人(有綁定且分類開著才收得到) */
export async function notifyLeaveProxyAssigned(requestId: string): Promise<void> {
  const ctx = await loadLeaveContext(requestId);
  if (!ctx?.proxyId) return;
  await sendNotification({
    eventType: "leave_proxy_assigned",
    relatedId: requestId,
    dedupe: false,
    recipients: { profileIds: [ctx.proxyId] },
    altText: "你被指定為請假代理人",
    message: noticeFlex({
      title: "你被指定為請假代理人",
      lines: [
        `主任：${ctx.applicantName}`,
        `日期：${ctx.proxyWindow}`,
        "請假期間的施工日誌麻煩你代寫送出",
      ],
      tone: "amber",
      buttonLabel: "寫施工日誌",
      buttonPath: "/logs",
    }),
  });
}

/** 代理取消(假單取消 / 退回、代理人換人或拿掉)→ 站內消息給原代理人 */
export async function messageLeaveProxyEnded(
  requestId: string,
  proxyId: string,
  reason: LeaveProxyEndReason,
  actorId: string,
): Promise<void> {
  const ctx = await loadLeaveContext(requestId);
  if (!ctx) return;
  await createAppMessages({
    eventType: "leave_proxy_ended",
    profileIds: [proxyId],
    actorId,
    relatedId: requestId,
    dedupe: false,
    title: `${ctx.applicantName}（${ctx.proxyWindow}）的請假代理已取消`,
    body: PROXY_END_TEXT[reason],
    link: "/logs",
  });
}

/** 代理取消 → LINE 給原代理人 */
export async function notifyLeaveProxyEnded(
  requestId: string,
  proxyId: string,
  reason: LeaveProxyEndReason,
): Promise<void> {
  const ctx = await loadLeaveContext(requestId);
  if (!ctx) return;
  await sendNotification({
    eventType: "leave_proxy_ended",
    relatedId: requestId,
    dedupe: false,
    recipients: { profileIds: [proxyId] },
    altText: "請假代理已取消",
    message: noticeFlex({
      title: "請假代理已取消",
      lines: [
        `主任：${ctx.applicantName}`,
        `日期：${ctx.proxyWindow}`,
        PROXY_END_TEXT[reason],
      ],
      tone: "green",
      buttonLabel: "查看",
      buttonPath: "/logs",
    }),
  });
}

// ============================================================
// 現場回報
// ============================================================

/** 新現場回報 → 通知辦公室助理(排除回報人自己) */
export async function notifyFieldReportCreated(reportId: string): Promise<void> {
  const supabase = createServiceClient();
  const { data: report } = await supabase
    .from("field_reports")
    .select("id, case_id, author_id, note")
    .eq("id", reportId)
    .maybeSingle();
  if (!report) return;
  const [{ data: caseRow }, { data: author }] = await Promise.all([
    supabase
      .from("cases")
      .select("name")
      .eq("id", report.case_id)
      .maybeSingle(),
    supabase
      .from("profiles")
      .select("full_name")
      .eq("id", report.author_id)
      .maybeSingle(),
  ]);
  await sendNotification({
    eventType: "field_report_created",
    relatedId: reportId,
    recipients: {
      roles: ["office_staff"],
      excludeProfileIds: [report.author_id as string],
    },
    altText: "新現場回報",
    message: noticeFlex({
      title: "新現場回報",
      lines: [
        `案件：${(caseRow?.name as string | undefined) ?? "未知案件"}`,
        `回報人：${(author?.full_name as string | undefined) ?? "—"}`,
        ...(report.note ? [truncate(report.note as string, 40)] : []),
      ],
      tone: "amber",
      buttonLabel: "查看回報",
      buttonPath: "/field-reports",
    }),
  });
}

/**
 * 月結鎖定 → 站內消息給這個月有薪資單的每個人(D4,2026-12-17)。
 * 只發站內消息、不發 LINE:不吃官方帳號額度,也不把薪資的事推到手機通知上。
 * 內文不放金額(消息列表、鈴鐺預覽都看得到內文)。
 * 重新開啟後再鎖一次 → 標題寫「已更新」,讓看過的人知道數字可能變了。
 */
export async function messagePayslipReady(input: {
  runId: string;
  month: string;
  userIds: string[];
  actorId: string;
  updated: boolean;
}): Promise<void> {
  const m = Number(input.month.slice(5));
  await createAppMessages({
    eventType: "payslip_ready",
    profileIds: input.userIds,
    actorId: input.actorId,
    relatedId: input.runId,
    dedupe: false,
    title: input.updated ? `${m} 月薪資單已更新` : `${m} 月薪資單可以看了`,
    body: input.updated
      ? `會計重新結算了 ${m} 月的薪水，點進來看最新的明細。`
      : `會計已經結算 ${m} 月的薪水，點進來看你的明細。`,
    link: links.payslip(input.month),
  });
}

// ============================================================
// 職等、調薪(migration-2.67)
// ============================================================

/** 協理提出調整職等 → 核定人(LINE;站內看導覽列的數字) */
export async function notifyGradeProposed(input: { changeId: string; name: string; to: number; reason: string }): Promise<void> {
  const [{ createServiceClient }, { gradeName }] = await Promise.all([
    import("@/lib/supabase/server"),
    import("@/lib/payroll/grades"),
  ]);
  const { data } = await createServiceClient().rpc("hr_signers", {
    p_applicant: "00000000-0000-0000-0000-000000000000",
    p_step: "owner",
  });
  const title = "職等調整等你核定";
  await sendNotification({
    eventType: "grade_proposed",
    relatedId: input.changeId,
    recipients: { profileIds: (data ?? []) as string[] },
    altText: title,
    message: noticeFlex({
      title,
      lines: [`${input.name} → ${gradeName(input.to)}`, input.reason],
      tone: "amber",
      buttonLabel: "去核定",
      buttonPath: "/staff/grades",
    }),
    dedupe: false,
  });
}

/** 核定或退回 → 告訴提出的人(站內消息) */
export async function messageGradeDecided(input: {
  changeId: string;
  to: string;
  name: string;
  grade: number;
  approve: boolean;
  actorId: string;
}): Promise<void> {
  const { gradeName } = await import("@/lib/payroll/grades");
  await createAppMessages({
    eventType: "grade_decided",
    profileIds: [input.to],
    title: `${input.name}的職等${input.approve ? "已核定" : "被退回"}：${gradeName(input.grade)}`,
    body: null,
    link: "/staff/grades",
    relatedId: input.changeId,
    actorId: input.actorId,
  });
}

/** 職等核定 → 本人(站內消息寫全文;LINE 只說有通知) */
export async function messageGradeChanged(input: { changeId: string; employeeId: string; text: string; actorId: string }): Promise<void> {
  await messageOwnNotice("grade_changed", "職等通知", { relatedId: input.changeId, ...input });
}

/** 調薪 → 本人。**LINE 不寫金額**(手機放著別人看得到),登入系統才看得到全文 */
export async function messagePayChanged(input: { profileRowId: string; employeeId: string; text: string; actorId: string }): Promise<void> {
  await messageOwnNotice("pay_changed", "薪水調整通知", { relatedId: input.profileRowId, ...input });
}

async function messageOwnNotice(
  eventType: "grade_changed" | "pay_changed",
  title: string,
  input: { relatedId: string; employeeId: string; text: string; actorId: string },
): Promise<void> {
  await Promise.all([
    createAppMessages({
      eventType,
      profileIds: [input.employeeId],
      title,
      body: input.text,
      link: "/me",
      relatedId: input.relatedId,
      actorId: input.actorId,
    }),
    sendNotification({
      eventType,
      relatedId: input.relatedId,
      recipients: { profileIds: [input.employeeId] },
      altText: title,
      message: noticeFlex({ title, lines: ["內容請到系統看"], tone: "green", buttonLabel: "查看", buttonPath: "/me" }),
      dedupe: false,
    }),
  ]);
}

/* ---------------- 出工核對 ---------------- */

/** 有人申請補打卡 → 可以確認的人(站內消息+LINE) */
export async function notifyPunchRequest(input: { requestId: string; userId: string; name: string; text: string; reason: string }): Promise<void> {
  const { createServiceClient } = await import("@/lib/supabase/server");
  const { data } = await createServiceClient().rpc("day_checkers", { p_user: input.userId });
  const profileIds = (data ?? []) as string[];
  const title = "補打卡等你確認";
  await Promise.all([
    createAppMessages({
      eventType: "punch_request",
      profileIds,
      title: `${input.name}申請補打卡`,
      body: `${input.text}，${input.reason}`,
      link: "/day-check",
      relatedId: input.requestId,
      actorId: input.userId,
    }),
    sendNotification({
      eventType: "punch_request",
      relatedId: input.requestId,
      recipients: { profileIds },
      altText: title,
      message: noticeFlex({
        title,
        lines: [`${input.name}　${input.text}`, input.reason],
        tone: "amber",
        buttonLabel: "去確認",
        buttonPath: "/day-check",
      }),
      dedupe: false,
    }),
  ]);
}

/** 補打卡核准 / 退回 → 本人 */
export async function notifyPunchDecided(input: { requestId: string; userId: string; text: string; ok: boolean; note: string | null; actorId: string }): Promise<void> {
  const title = input.ok ? "補打卡核准了" : "補打卡被退回";
  const body = input.note ? `${input.text}。${input.note}` : input.text;
  await Promise.all([
    createAppMessages({
      eventType: "punch_decided",
      profileIds: [input.userId],
      title,
      body,
      link: "/attendance",
      relatedId: input.requestId,
      actorId: input.actorId,
    }),
    sendNotification({
      eventType: "punch_decided",
      relatedId: input.requestId,
      recipients: { profileIds: [input.userId] },
      altText: title,
      message: noticeFlex({ title, lines: [body], tone: input.ok ? "green" : "red", buttonLabel: "查看", buttonPath: "/attendance" }),
      dedupe: false,
    }),
  ]);
}

/* ---------------- 每個月的班表、改班 ---------------- */

type ShiftNotice = {
  eventType: "shift_plan_sent" | "shift_plan_decided" | "shift_change_asked" | "shift_change_decided";
  relatedId: string;
  profileIds: string[];
  title: string;
  lines: string[];
  path: string;
  tone: "amber" | "green" | "red";
  button: string;
  actorId: string;
};
async function sendShiftNotice(n: ShiftNotice): Promise<void> {
  const lines = n.lines.filter(Boolean);
  await Promise.all([
    createAppMessages({
      eventType: n.eventType,
      profileIds: n.profileIds,
      title: n.title,
      body: lines.join("。"),
      link: n.path,
      relatedId: n.relatedId,
      actorId: n.actorId,
    }),
    sendNotification({
      eventType: n.eventType,
      relatedId: n.relatedId,
      recipients: { profileIds: n.profileIds },
      altText: n.title,
      message: noticeFlex({ title: n.title, lines, tone: n.tone, buttonLabel: n.button, buttonPath: n.path }),
      dedupe: false,
    }),
  ]);
}

async function checkersOf(userId: string): Promise<string[]> {
  const { data } = await createServiceClient().rpc("day_checkers", { p_user: userId });
  return (data ?? []) as string[];
}

/** 日薪人員送出班表 → 可以確認的主管 */
export async function notifyShiftPlanSent(input: { planId: string; userId: string; name: string; month: string; days: number }): Promise<void> {
  await sendShiftNotice({
    eventType: "shift_plan_sent",
    relatedId: input.planId,
    profileIds: await checkersOf(input.userId),
    title: `${input.name}送出 ${Number(input.month.slice(5))} 月班表`,
    lines: [`上班 ${input.days} 天，等你確認`],
    path: links.shiftPlan(input.userId, input.month),
    tone: "amber",
    button: "去確認",
    actorId: input.userId,
  });
}

/** 班表確認 / 退回 → 本人 */
export async function notifyShiftPlanDecided(input: { planId: string; userId: string; month: string; ok: boolean; note: string | null; actorId: string }): Promise<void> {
  const m = `${Number(input.month.slice(5))} 月班表`;
  await sendShiftNotice({
    eventType: "shift_plan_decided",
    relatedId: input.planId,
    profileIds: [input.userId],
    title: input.ok ? `${m}確認了` : `${m}被退回，改好再送`,
    lines: [input.ok ? "照班表上班。要改的話，點那一天提出改班" : (input.note ?? "")],
    path: links.myPlan(input.month),
    tone: input.ok ? "green" : "red",
    button: "看班表",
    actorId: input.actorId,
  });
}

/** 提出改班 → 對方 */
export async function notifyShiftChangeAsked(input: {
  changeId: string;
  userId: string;
  name: string;
  text: string;
  month: string;
  reason: string;
  side: "employee" | "company";
  actorId: string;
}): Promise<void> {
  const company = input.side === "company";
  await sendShiftNotice({
    eventType: "shift_change_asked",
    relatedId: input.changeId,
    profileIds: company ? [input.userId] : await checkersOf(input.userId),
    title: company ? "公司想改你的班，等你同意" : `${input.name}要改班，等你同意`,
    lines: [input.text, input.reason],
    path: company ? links.myPlan(input.month) : links.shiftPlan(input.userId, input.month),
    tone: "amber",
    button: "去回覆",
    actorId: input.actorId,
  });
}

/** 改班有回覆 → 提出的人 */
export async function notifyShiftChangeDecided(input: {
  changeId: string;
  to: string;
  text: string;
  /** 公司提出的才帶:員工的名字 */
  name: string | null;
  path: string;
  ok: boolean;
  note: string | null;
  actorId: string;
}): Promise<void> {
  await sendShiftNotice({
    eventType: "shift_change_decided",
    relatedId: input.changeId,
    profileIds: [input.to],
    title: `${input.name ?? "主管"}${input.ok ? "同意改班了" : "不同意改班"}`,
    lines: [input.text, input.note ?? ""],
    path: input.path,
    tone: input.ok ? "green" : "red",
    button: "看班表",
    actorId: input.actorId,
  });
}

/** 主管說回報不合格 → 本人。已經併進日誌的改不了,請他另外送一份 */
export async function notifyReportFailed(input: { reportId: string; userId: string; site: string; day: string; editPath: string; actorId: string }): Promise<void> {
  const title = "回報要再補一下";
  const body = `${input.day} ${input.site}的回報，主管說寫得不夠清楚，請補好再送一次`;
  await Promise.all([
    createAppMessages({
      eventType: "report_failed",
      profileIds: [input.userId],
      title,
      body,
      link: input.editPath,
      relatedId: input.reportId,
      actorId: input.actorId,
    }),
    sendNotification({
      eventType: "report_failed",
      relatedId: input.reportId,
      recipients: { profileIds: [input.userId] },
      altText: title,
      message: noticeFlex({ title, lines: [body], tone: "amber", buttonLabel: "去補", buttonPath: input.editPath }),
      dedupe: false,
    }),
  ]);
}

/** 不合格的回報改好了 → 當初判的主管(站內消息) */
export async function messageReportFixed(input: { reportId: string; to: string; name: string; site: string; date: string; actorId: string }): Promise<void> {
  await createAppMessages({
    eventType: "report_fixed",
    profileIds: [input.to],
    title: `${input.name}的回報改好了，請再看一次`,
    body: input.site,
    link: `/day-check?date=${input.date}`,
    relatedId: input.reportId,
    actorId: input.actorId,
  });
}

/* ---------------- 報到、員工基本資料 ---------------- */

const NOBODY = "00000000-0000-0000-0000-000000000000";

/** 登記的會計;沒有登記就是核定人 */
async function officeIds(): Promise<string[]> {
  const { createServiceClient } = await import("@/lib/supabase/server");
  const db = createServiceClient();
  const signers = async (step: string) => ((await db.rpc("hr_signers", { p_applicant: NOBODY, p_step: step })).data ?? []) as string[];
  const accountants = await signers("accountant");
  return accountants.length > 0 ? accountants : signers("owner");
}

/** 報到往下一步 → 現在要處理的人(LINE)。LINE 只寫名字,不寫證件、薪水 */
export async function notifyOnboarding(id: string, what: "review" | "approve" | "arrive"): Promise<void> {
  const [{ loadOnboarding }, { createServiceClient }] = await Promise.all([
    import("@/lib/onboarding/data"),
    import("@/lib/supabase/server"),
  ]);
  const o = await loadOnboarding(id);
  if (!o) return;
  const signers = async (step: string) =>
    ((await createServiceClient().rpc("hr_signers", { p_applicant: NOBODY, p_step: step })).data ?? []) as string[];
  let to: string[];
  if (what === "approve") to = await signers("owner");
  else if (what === "arrive") to = [...new Set([...(await officeIds()), ...(o.proposed_by ? [o.proposed_by] : [])])];
  else {
    const deputies = await signers("deputy");
    to = deputies.length > 0 ? deputies : await officeIds();
  }
  const title = { review: "新人填好資料，等你審核", approve: "新人等你核定", arrive: "新人已核定，等到職" }[what];
  await sendNotification({
    eventType: `onboarding_${what}`,
    relatedId: id,
    recipients: { profileIds: to },
    altText: title,
    message: noticeFlex({
      title,
      lines: [`${o.full_name}（${o.unit} ${o.title}）`, `預定 ${o.plan_on.replaceAll("-", "/")} 到職`],
      tone: what === "arrive" ? "green" : "amber",
      buttonLabel: what === "approve" ? "去核定" : "去看",
      buttonPath: links.onboarding(id),
    }),
    dedupe: false,
  });
}

/** 確認到職了 → 會計:今天要加保(站內消息) */
export async function messageArrived(id: string, actorId: string): Promise<void> {
  const { loadOnboarding } = await import("@/lib/onboarding/data");
  const o = await loadOnboarding(id);
  if (!o) return;
  await createAppMessages({
    eventType: "onboarding_arrived",
    profileIds: (await officeIds()).filter((x) => x !== actorId),
    title: `${o.full_name}已到職，今天要辦勞保加保`,
    body: null,
    link: links.onboarding(id),
    relatedId: id,
    actorId,
  });
}

/** 員工送出基本資料的更新 → 會計(LINE) */
export async function notifyDetailEdit(input: { editId: string; employeeId: string; name: string }): Promise<void> {
  const title = "員工資料更新等你確認";
  await sendNotification({
    eventType: "detail_edit",
    relatedId: input.editId,
    recipients: { profileIds: await officeIds() },
    altText: title,
    message: noticeFlex({
      title,
      lines: [input.name],
      tone: "amber",
      buttonLabel: "去確認",
      buttonPath: links.employeeDetails(input.employeeId),
    }),
    dedupe: false,
  });
}

/** 會計確認或退回 → 本人(站內消息) */
export async function messageDetailDecided(input: { editId: string; employeeId: string; reason: string | null; actorId: string }): Promise<void> {
  await createAppMessages({
    eventType: input.reason === null ? "detail_done" : "detail_rejected",
    profileIds: [input.employeeId],
    title: input.reason === null ? "你的基本資料已經更新" : "基本資料的更新被退回",
    body: input.reason,
    link: "/me/profile",
    relatedId: input.editId,
    actorId: input.actorId,
  });
}

/** 薪水帳戶換了 → 核定人(站內消息;不寫帳號) */
export async function messageBankChanged(input: { editId: string; employeeId: string; name: string; actorId: string }): Promise<void> {
  const { createServiceClient } = await import("@/lib/supabase/server");
  const { data } = await createServiceClient().rpc("hr_signers", { p_applicant: NOBODY, p_step: "owner" });
  await createAppMessages({
    eventType: "bank_changed",
    profileIds: [...new Set([...((data ?? []) as string[]), ...(await officeIds())])].filter((x) => x !== input.actorId),
    title: `${input.name}的薪水帳戶換了，下次匯款用新的`,
    body: null,
    link: links.employeeDetails(input.employeeId),
    relatedId: input.editId,
    actorId: input.actorId,
  });
}
