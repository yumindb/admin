import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { canReviseLog, canWriteLogs, onlyOwnLogs } from "@/lib/logs/access";
import { requirePage } from "@/lib/perms/page";
import { formatTW, formatDateTW } from "@/lib/datetime";
import { Button } from "@/components/ui/button";
import { ExtraItemsTable } from "@/components/extra-items-table";
import { SubVendorList } from "@/components/sub-vendors";
import { cleanSubVendors } from "@/lib/logs/sub-vendors";
import { NextStepHint } from "@/components/next-step-hint";
import { PhotoGallery } from "@/components/photo-gallery";
import { PdfDownloadButton } from "@/components/pdf-download-button";
import { getSignedUrls } from "@/lib/supabase/storage";
import { deleteLogAction } from "../new/actions";
import {
  buildReportNumber,
  formatNoWorkLabel,
  formatWeatherSummary,
  getRemainingDays,
  getWeekdayLabel,
  isBackfilledLog,
  isNoWorkLog,
  normalizeLogPhotos,
} from "@/lib/daily-log";
import { STAGE_ACTOR_LABEL, STAGE_FOR_ROLE } from "@/lib/approvals/stages";
import { canEndorseLog } from "@/lib/approvals/review-stage";
import type {
  DailyLog,
  DailyLogEditableField,
  DailyLogSnapshot,
  DailyLogWorkItem,
  LogApproval,
} from "@/lib/types";
import { buildRevisionDiffs } from "@/lib/log-diff";
import { findUnreadForRelated } from "@/lib/notifications/messages";
import { RevisionDiffRows } from "@/components/revision-diff";
import { RevokeApprovalButton } from "./revoke-approval-button";
import { formatProxyFiller } from "@/lib/leave-proxy";
import { findDelegation, loadProfileNames } from "@/lib/logs/proxy";
import { crewHalfOf, crewOf } from "@/lib/logs/crew";
import {
  fetchWorkItemAncestry,
  groupWorkItemsByAncestor,
  type WorkItemGroup,
} from "@/lib/work-item-grouping";
import { links } from "@/lib/links";

const STATUS: Record<string, { label: string; cls: string }> = {
  draft: { label: "草稿", cls: "bg-muted text-muted-foreground border-border" },
  // submitted 用「簽核中」當基底,實際顯示時依 current_stage 接「:審核 / :審閱 / :核定」
  submitted: { label: "簽核中", cls: "bg-warning-soft text-warning border-warning-line" },
  approved: { label: "已核定", cls: "bg-success-soft text-success border-success-line" },
  rejected: { label: "已退回", cls: "bg-danger-soft text-destructive border-danger-line" },
};

// 完整版 — 顯示在 NextStepHint / 簽核紀錄 etc.
const STAGE_LABEL: Record<string, string> = {
  fill: "填表（工地主任）",
  review: "審閱（審閱人）",
  audit: "審核（辦公室助理）",
  approve: "核定",
};

// 簡短版 — 接在 status badge 後綴用,如「簽核中:審核」
const STAGE_LABEL_SHORT: Record<string, string> = {
  fill: "填表",
  review: "審閱",
  audit: "審核",
  approve: "核定",
};

const ROLE_LABEL: Record<string, string> = {
  site_supervisor: "工地主任",
  office_staff: "辦公室助理",
  owner: "核定人",
  reviewer: "審閱人",
  field_assistant: "現場人員",
};

const STATUS_AT_EDIT_LABEL: Record<string, string> = {
  draft: "草稿",
  submitted: "簽核中",
  approved: "已核定",
  rejected: "已退回",
};

const FIELD_LABEL: Record<DailyLogEditableField, string> = {
  log_date: "日期",
  weather: "天氣",
  manpower: "出工/外包/機具",
  work_items: "施工工項",
  extra_items: "非合約內項目",
  unsigned_items: "未簽約項目",
  photos: "照片",
  vendor_notices: "通知協力廠商事項",
  notes: "重要事項紀錄",
};

type WorkItemRow = {
  id: string;
  name: string;
  unit: string | null;
  tender_code: string | null;
};

export default async function LogDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  // 角色守則:field_assistant 只能看自己代理寫的 log(主任請假時的代理人,migration-2.43);
  //   其他角色都能看。工地主任也看得到別人的(唯讀):主任跨案件是裕民 2026-05 定的,
  //   清單本來就列出別人的日誌,點進來不該被彈回去。能不能改看下面的 canEdit。
  const { actor, perms } = await requirePage("/logs/[id]");

  const supabase = await createClient();

  const { data: log } = await supabase
    .from("daily_logs")
    .select("*, cases(id, name, code, company, expected_end)")
    .eq("id", id)
    .maybeSingle();

  if (!log) notFound();
  const l = log as DailyLog & {
    cases: {
      id: string;
      name: string;
      code: string | null;
      company: string;
      expected_end: string | null;
    } | null;
  };

  if (onlyOwnLogs(actor.role, perms) && l.supervisor_id !== actor.id) {
    redirect("/");
  }

  const user = { id: actor.id };
  const profile = { role: actor.role };
  const isOwnerOfLog = l.supervisor_id === actor.id;
  const role = actor.role;
  const proxyForId = l.proxy_for ?? null;

  // 代理人改自己的草稿 / 退件:假單還有效、日期還在請假期間內才行
  // (假單被取消 / 退回 → 代理結束,資料庫也會擋)
  const proxyCanStillEdit =
    role === "field_assistant" &&
    isOwnerOfLog &&
    !!proxyForId &&
    (l.status === "draft" || l.status === "rejected")
      ? !!(await findDelegation(actor.id, proxyForId, l.log_date))
      : false;

  // 編輯權限:
  //   - draft → 只 supervisor 本人(原規則,走主流程編輯)
  //   - rejected → supervisor 本人(主流程,重新送出);office_staff/owner(silent edit)
  //   - submitted → supervisor 本人 / office_staff / owner(silent edit)
  //   - approved → 一律不可
  //   代理人(現場人員)→ 只有自己的 draft / rejected,而且代理還有效(classic 流程)
  const canEdit =
    role === "field_assistant"
      ? proxyCanStillEdit
      : l.status === "draft"
        ? isOwnerOfLog && role === "site_supervisor" && canWriteLogs(role, perms)
        : l.status === "rejected" || l.status === "submitted"
          ? canReviseLog(role, perms, isOwnerOfLog)
          : false;
  /** 有「簽核」才看得到前往審核 / 核定、加簽、撤回核定 */
  const canSign = perms.has("mod.approvals");

  // 這三筆彼此無關,平行撈 — 序列跑等於白等兩趟 round trip。
  //   1. 表報編號需要該案件當日序號 — 算 created_at <= 自己的同日同案 row 數
  //   2. 送出後編輯軌跡(post-submission edits),連 editor 名稱與編輯前快照
  //      (要在 ancestry 之前拿到:快照裡可能引用「現在已經被改掉」的工項,
  //       名稱查表要一起帶)
  //   3. 簽核歷程
  //   4. 這份日誌有沒有「我還沒讀」的簽核意見消息 — 有就在頁首標出來,
  //      並在回應送出後標成已讀(人已經看到了,鈴鐺的紅點不用再留著)
  const [dayCountRes, revisionRes, approvalsRes, unreadMessages, proxyNames] = await Promise.all([
    supabase
      .from("daily_logs")
      .select("id", { count: "exact", head: true })
      .eq("case_id", l.case_id)
      .eq("log_date", l.log_date)
      .lte("created_at", l.created_at),
    supabase
      .from("daily_log_revisions")
      .select(
        "id, log_id, editor_id, editor_role, edited_at, log_status_at_edit, changed_fields, reason, snapshot, editor:profiles!editor_id(full_name)"
      )
      .eq("log_id", id)
      .order("edited_at", { ascending: false }),
    supabase
      .from("log_approvals")
      .select("*")
      .eq("log_id", id)
      .order("created_at", { ascending: true }),
    findUnreadForRelated(supabase, actor.id, id),
    // 代理日誌:填表人 + 請假主任的名字(主任 / 現場人員讀不到別人的 profile,另外查)
    proxyForId
      ? loadProfileNames([l.supervisor_id, proxyForId])
      : Promise.resolve(new Map<string, string>()),
  ]);
  const proxyFillerLabel = proxyForId
    ? formatProxyFiller(
        (l.supervisor_id ? proxyNames.get(l.supervisor_id) : null) ?? "代理人",
        proxyNames.get(proxyForId) ?? "主任",
      )
    : null;
  const daySeq = dayCountRes.count ?? 1;
  const revisionRows = revisionRes.data;
  const approvals = approvalsRes.data;

  // 看過就算讀過 — 標已讀放 after(),不擋畫面;失敗頂多紅點多留一次。
  if (unreadMessages.length > 0) {
    const unreadIds = unreadMessages.map((m) => m.id);
    after(async () => {
      await supabase
        .from("app_messages")
        .update({ read_at: new Date().toISOString() })
        .in("id", unreadIds)
        .eq("profile_id", actor.id);
    });
  }

  const workItemIds = [
    ...new Set([
      ...(l.work_items ?? []).map((w) => w.work_item_id),
      ...((revisionRows ?? []) as { snapshot?: DailyLogSnapshot }[]).flatMap((r) =>
        (r.snapshot?.work_items ?? []).map((w) => w.work_item_id),
      ),
    ]),
  ];
  const [ancestry, editorNames] = await Promise.all([
    fetchWorkItemAncestry(supabase, workItemIds),
    // 編輯軌跡的編輯人:主任 / 代理人讀不到別人的 profile(RLS),embed 在他們那邊是空的
    // → 以前助理改過的地方,主任看到的編輯人是「已離職 / 未命名」
    loadProfileNames([
      ...((revisionRows ?? []) as { editor_id: string | null }[]).map((r) => r.editor_id),
      // 今日上工名單的姓名(同一個原因:主任讀不到別人的 profile)
      ...crewOf(l.manpower),
    ]),
  ]);
  const crewHalf = crewHalfOf(l.manpower);
  const crewNames = crewOf(l.manpower).map((uid) => editorNames.get(uid) ?? "已刪除的員工");
  const crewHalfNames = crewHalf.map((uid) => editorNames.get(uid) ?? "已刪除的員工");
  const crewFullNames = crewOf(l.manpower)
    .filter((uid) => !crewHalf.includes(uid))
    .map((uid) => editorNames.get(uid) ?? "已刪除的員工");
  const wiMap = new Map<string, WorkItemRow>();
  for (const [id, n] of ancestry) {
    wiMap.set(id, { id, name: n.name, unit: n.unit, tender_code: n.tender_code });
  }
  // 把 log 的 work_items 依 case_work_items.item_type 拆三組:合約內 / 合約外 / 未簽約
  const contractWorkItems: DailyLogWorkItem[] = [];
  const extraWorkItems: DailyLogWorkItem[] = [];
  const unsignedWorkItems: DailyLogWorkItem[] = [];
  for (const w of l.work_items ?? []) {
    const t = ancestry.get(w.work_item_id)?.item_type;
    if (t === "extra") extraWorkItems.push(w);
    else if (t === "unsigned") unsignedWorkItems.push(w);
    else contractWorkItems.push(w);
  }
  const workItemGroups = groupWorkItemsByAncestor(
    contractWorkItems,
    (w) => w.work_item_id,
    ancestry
  );

  const apList = (approvals ?? []) as LogApproval[];

  type RevisionRow = {
    id: string;
    editor_id: string | null;
    editor_role: string;
    edited_at: string;
    log_status_at_edit: string;
    changed_fields: DailyLogEditableField[];
    reason: string | null;
    snapshot: DailyLogSnapshot | null;
    editor: { full_name: string | null } | { full_name: string | null }[] | null;
  };
  const revisionRowList = (revisionRows ?? []) as unknown as RevisionRow[];
  const revisions = revisionRowList.map((r) => {
    const editor = Array.isArray(r.editor) ? r.editor[0] : r.editor;
    return {
      id: r.id,
      editorName:
        (r.editor_id ? editorNames.get(r.editor_id) : null) ??
        editor?.full_name ??
        "（已離職 / 未命名）",
      editorRole: r.editor_role,
      editedAt: r.edited_at,
      logStatusAtEdit: r.log_status_at_edit,
      changedFields: r.changed_fields ?? [],
      reason: r.reason,
    };
  });

  // 前後對照:snapshot 是「該次編輯之前」的內容,最新一筆的「之後」就是現值。
  // 舊資料(2026-08 之前)沒有存 snapshot 的情況也要能過 — 缺的就跳過不做對照。
  const currentSnapshot: DailyLogSnapshot = {
    log_date: l.log_date,
    weather: l.weather ?? null,
    manpower: l.manpower ?? {},
    work_items: l.work_items ?? [],
    extra_items: l.extra_items ?? [],
    unsigned_items: l.unsigned_items ?? [],
    photos: normalizeLogPhotos(l.photos),
    vendor_notices: l.vendor_notices ?? null,
    notes: l.notes ?? null,
  };
  const diffById = new Map(
    buildRevisionDiffs(
      revisionRowList.map((r) => ({
        id: r.id,
        snapshot: r.snapshot as DailyLogSnapshot,
        changedFields: r.changed_fields ?? [],
      })),
      currentSnapshot,
      (wid) => {
        const n = ancestry.get(wid);
        return n ? { name: n.name, unit: n.unit } : null;
      },
    )
      .filter((d) => revisionRowList.find((r) => r.id === d.id)?.snapshot)
      .map((d) => [d.id, d] as const),
  );

  // 「經助理修改」標籤:只要有任何一次是辦公室助理改的就掛。
  const editedByOffice = revisionRowList.some(
    (r) => r.editor_role === "office_staff",
  );

  const s = STATUS[l.status] ?? STATUS.draft;
  const remainingDays = getRemainingDays(l.cases?.expected_end, l.log_date);
  const rawLogPhotos = normalizeLogPhotos(l.photos);

  // Storage 已轉 private → signed URL(5 min)。歷史資料 path 是完整 public URL,
  // 新資料是 storage path,helper 同時吃兩種。
  // 簽核紀錄的簽名圖也轉 signed URL — 與照片同時簽,兩個 bucket 互不相干
  const sigInputs = apList
    .map((a) => a.signature_url)
    .filter((s): s is string => !!s);
  const [photoSignedMap, sigSignedMap] = await Promise.all([
    getSignedUrls(
      "daily-photos",
      rawLogPhotos.map((p) => p.path),
      // 1h:照片牆有 lazy/分批載入,使用者看頁面超過 5 分鐘再展開,
      // 縮圖才請求 — 5 分鐘效期會 400 破圖
      3600,
    ),
    getSignedUrls("signatures", sigInputs),
  ]);
  const logPhotos = rawLogPhotos.map((p) => ({
    ...p,
    path: photoSignedMap.get(p.path) ?? p.path,
  }));

  const apListSigned = apList.map((a) => ({
    ...a,
    signature_url: a.signature_url
      ? sigSignedMap.get(a.signature_url) ?? a.signature_url
      : null,
  }));

  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href="/logs" className="hover:text-accent">
          日誌
        </Link>
        <span className="mx-1.5">／</span>
        <span>
          {l.cases?.name ?? "（已刪除）"} ·{" "}
          {formatDateTW(l.log_date)}
        </span>
      </nav>

      <div className="mb-8 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-block rounded-full border px-2.5 py-0.5 text-xs ${s.cls}`}
            >
              {s.label}
              {l.status === "submitted" && l.current_stage
                ? `：${STAGE_LABEL_SHORT[l.current_stage] ?? l.current_stage}`
                : ""}
            </span>
            {isBackfilledLog(l) && (
              <span
                className="inline-block rounded-full border border-warning-line bg-warning-soft px-2.5 py-0.5 text-xs text-warning-strong"
                title="此日誌的施工日期跟實際填寫日期不同（隔天以上補填）"
              >
                補件
              </span>
            )}
            {isNoWorkLog(l.manpower) && (
              <span
                className="inline-block rounded-full border border-info-line bg-info-soft px-2.5 py-0.5 text-xs text-info"
                title="工地主任標記這天沒有施工，日誌不含工項"
              >
                {formatNoWorkLabel(l.manpower)}
              </span>
            )}
            {proxyFillerLabel && (
              <span
                className="inline-block rounded-full border border-info-line bg-info-soft px-2.5 py-0.5 text-xs text-info"
                title="主任請假時，由代理人填寫、簽名送出"
              >
                代理填寫：{proxyFillerLabel}
              </span>
            )}
            {editedByOffice && (
              <a
                href="#edit-trail"
                className="inline-block rounded-full border border-copper-line bg-copper-soft px-2.5 py-0.5 text-xs text-accent transition-colors hover:border-accent hover:text-accent"
                title="送出後由辦公室助理修改過內容，點我看改了哪裡"
              >
                經助理修改
              </a>
            )}
          </div>
          <h1 className="mt-2 text-2xl font-semibold text-primary md:text-3xl">
            {formatDateTW(l.log_date)} ·{" "}
            {l.cases?.name}
          </h1>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-base text-muted-foreground">
            <span>
              表報編號：
              {buildReportNumber({
                caseCode: l.cases?.code ?? null,
                logDate: l.log_date,
                daySeq,
              })}
            </span>
            <span>{getWeekdayLabel(l.log_date)}</span>
            <span>天氣：{formatWeatherSummary(l.weather)}</span>
            {l.manpower?.today_total !== undefined && (
              <span>本日出工 {l.manpower.today_total} 人</span>
            )}
            {l.manpower?.accumulated_total !== undefined && (
              <span>累計出工 {l.manpower.accumulated_total} 人次</span>
            )}
            {!!l.manpower?.day_labor && (
              <span className="text-accent">點工 {l.manpower.day_labor} 人</span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {canEdit && (
            <Button
              asChild
              variant="outline"
              className="border-border"
            >
              <Link href={links.logEdit(id)}>編輯</Link>
            </Button>
          )}
          {/* 代理人的草稿:代理結束(假單取消 / 退回)後不能再改,但要刪得掉 */}
          {l.status === "draft" &&
            isOwnerOfLog &&
            (canEdit || role === "field_assistant") && (
            <form action={deleteLogAction}>
              <input type="hidden" name="logId" value={id} />
              <button
                type="submit"
                className="inline-flex h-9 items-center rounded-md border border-border bg-white px-3 text-sm text-destructive hover:bg-danger-soft"
              >
                刪除草稿
              </button>
            </form>
          )}
          {/* 審閱人加簽(2026-09-13):辦公室審核通過後隨時可簽,這一輪簽過就不再顯示 */}
          {role === "reviewer" &&
            canSign &&
            canEndorseLog(l) &&
            !apList.some(
              (a) =>
                a.stage === "review" &&
                a.approver_id === user!.id &&
                (!l.submitted_at || a.created_at >= l.submitted_at),
            ) && (
              <Button
                asChild
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                <Link href={links.approval(id)}>加簽</Link>
              </Button>
            )}
          {l.status === "submitted" &&
            !!l.current_stage &&
            canSign &&
            STAGE_FOR_ROLE[role] === l.current_stage && (
            <Button
              asChild
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              <Link href={links.approval(id)}>
                前往{STAGE_LABEL_SHORT[l.current_stage] ?? "簽核"}
              </Link>
            </Button>
          )}
          {/* PDF 下載要有「施工日誌」(pdf-actions);代理人看不到按鈕 */}
          {l.status === "approved" && perms.has("mod.logs") && (
            <PdfDownloadButton
              logId={id}
              hasPdf={!!l.pdf_path}
              pdfStatus={l.pdf_status}
              pdfError={l.pdf_error}
            />
          )}
          {/* 已核定的日誌不開放直接編輯 — 要改先撤回到審核關(助理 / 老闆) */}
          {l.status === "approved" &&
            canSign &&
            (role === "office_staff" || role === "owner") && (
              <RevokeApprovalButton logId={id} />
            )}
          {canWriteLogs(role, perms) && (
            <Button
              asChild
              variant="outline"
              className="border-border"
            >
              <Link href={links.logNew({ from: id })}>複製為新日誌</Link>
            </Button>
          )}
        </div>
      </div>

      {/* 有人在這份日誌上留了意見、而我還沒讀過 — 擺在最上面,
          不然它只會躺在頁面最底下的簽核歷程裡(業主 2026-08 回報的原始問題)。 */}
      {unreadMessages.length > 0 && (
        <div className="mb-6">
          <NextStepHint
            tone="warning"
            title={
              unreadMessages.every((m) => m.event_type === "log_edited")
                ? "這份日誌有更動"
                : "簽核人留了意見"
            }
          >
            <div className="space-y-2">
              {unreadMessages.map((m) => (
                <div key={m.id}>
                  <p className="text-sm font-medium">{m.title}</p>
                  {m.body && (
                    <p className="mt-0.5 whitespace-pre-line text-sm leading-relaxed">
                      {m.body}
                    </p>
                  )}
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs opacity-80">
              完整紀錄見
              <a href="#approval-trail" className="underline underline-offset-2">
                「簽核歷程」
              </a>
              {revisions.length > 0 && (
                <>
                  ；改了哪裡看
                  <a href="#edit-trail" className="underline underline-offset-2">
                    「編輯軌跡」
                  </a>
                </>
              )}
              。
            </p>
          </NextStepHint>
        </div>
      )}

      {/* 下一步提示 — 依日誌狀態給不同訊息 */}
      {l.status === "draft" && isOwnerOfLog && canEdit && (
        <div className="mb-6">
          <NextStepHint tone="warning" title="尚未送出">
            這份還是草稿，核定人不會收到。確認內容後請按右上「編輯」→ 表單底「送出核定」。
          </NextStepHint>
        </div>
      )}
      {/* 簽核中的 status hint:依 current_stage × 角色 細分 */}
      {l.status === "submitted" && (() => {
        const stage = l.current_stage;
        const myStage = canSign ? (STAGE_FOR_ROLE[role] ?? null) : null;
        const isMyTurn = stage && myStage === stage;
        const short = stage ? STAGE_LABEL_SHORT[stage] ?? "簽核" : "簽核";
        if (isMyTurn) {
          return (
            <div className="mb-6">
              <NextStepHint tone="info" title={`待你${short}`}>
                這份等你處理，點右上「前往{short}」進入。
              </NextStepHint>
            </div>
          );
        }
        return (
          <div className="mb-6">
            <NextStepHint
              tone="info"
              title={`已送出，目前在「${stage ? STAGE_ACTOR_LABEL[stage] : "?"}」階段`}
            >
              {stage === "audit"
                ? "辦公室助理審核中。"
                : stage === "approve"
                ? "核定人核定中，簽名後即完成並產生 PDF。"
                : "等待中。"}
            </NextStepHint>
          </div>
        );
      })()}
      {/* 代理人:假單被取消 / 退回,代理結束 — 這份自己不能再改了 */}
      {role === "field_assistant" &&
        isOwnerOfLog &&
        (l.status === "draft" || l.status === "rejected") &&
        !proxyCanStillEdit && (
          <div className="mb-6">
            <NextStepHint tone="warning" title="代理已結束">
              主任的請假已取消或退回（或這天不在請假期間內），代理也跟著結束，這份日誌你不能再改了。
              {l.status === "draft"
                ? "用不到的草稿可以按右上「刪除草稿」刪掉。"
                : "需要處理請聯絡辦公室。"}
            </NextStepHint>
          </div>
        )}
      {l.status === "rejected" && canEdit && (
        <div className="mb-6">
          <NextStepHint tone="warning" title="已被退回">
            {isOwnerOfLog
              ? "請看「簽核歷程」的退回原因，點右上「編輯」修正後，在表單底按「送出核定」重新送審。"
              : "請看「簽核歷程」的退回原因，點右上「編輯」修正後按「存檔並重新送出」，日誌會回到你這關重新審核。"}
          </NextStepHint>
        </div>
      )}
      {l.status === "approved" && (
        <div className="mb-6">
          <NextStepHint tone="success" title="已核定">
            這份已完成核定，簽名與時間記錄在「簽核歷程」。對應工項的「累計完成」也已更新。
          </NextStepHint>
        </div>
      )}

      {/* 電腦:左邊是日誌內容,右邊是案件資料與簽核歷程;手機維持一路往下 */}
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-[auto_1fr] lg:gap-x-10 xl:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="lg:col-start-2 lg:row-start-1">
      <Section title="表頭摘要">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-1">
          <InfoCard label="工程名稱" value={l.cases?.name ?? "—"} />
          <InfoCard label="承攬廠商名稱" value={l.cases?.company ?? "—"} />
          <InfoCard label="預定完工日期" value={l.cases?.expected_end ?? "—"} />
          <InfoCard
            label="剩餘工期"
            value={remainingDays === null ? "—" : `${remainingDays} 天`}
          />
        </div>
      </Section>
      </div>

      <div className="min-w-0 lg:col-start-1 lg:row-span-2 lg:row-start-1">
      <Section title={`一、依施工計畫書執行按圖施工概況 (${contractWorkItems.length})`}>
        {!contractWorkItems.length ? (
          <p className="text-sm text-muted-foreground">
            {isNoWorkLog(l.manpower)
              ? `${formatNoWorkLabel(l.manpower)}，沒有施作工項`
              : "未填合約內工項"}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="min-w-full text-base">
              <thead>
                <tr className="bg-primary text-primary-foreground">
                  <th className="h-12 px-4 text-left text-sm font-medium tracking-wider lg:whitespace-nowrap">
                    項次
                  </th>
                  <th className="h-12 px-4 text-left text-sm font-medium tracking-wider lg:whitespace-nowrap">
                    工項
                  </th>
                  <th className="h-12 px-4 text-right text-sm font-medium tracking-wider lg:whitespace-nowrap">
                    當日完成
                  </th>
                  <th className="h-12 px-4 text-left text-sm font-medium tracking-wider lg:whitespace-nowrap">
                    備註
                  </th>
                </tr>
              </thead>
              <tbody>
                {workItemGroups.map((g, gi) => (
                  <GroupRows
                    key={g.groupId ?? `orphan-${gi}`}
                    group={g}
                    wiMap={wiMap}
                    cols={4}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="二、外包人員及機具管理">
        <div className="space-y-5">
          {/* 今日上工名單(2026-12):打卡自動勾 + 主任補,出勤登記頁拿來當線索 */}
          {crewNames.length > 0 && (
            <div className="rounded-md border border-border bg-surface px-4 py-3">
              <p className="text-sm font-medium text-primary">
                今日上工 {crewNames.length} 人
                {crewHalfNames.length > 0 && (
                  <span className="font-normal text-muted-foreground">（{crewHalfNames.length} 人半天）</span>
                )}
              </p>
              {crewHalfNames.length > 0 ? (
                <dl className="mt-1.5 space-y-1 text-sm">
                  {crewFullNames.length > 0 && (
                    <div className="flex gap-2">
                      <dt className="shrink-0 text-primary">全天</dt>
                      <dd className="text-muted-foreground">{crewFullNames.join("、")}</dd>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <dt className="shrink-0 text-accent">半天</dt>
                    <dd className="text-muted-foreground">{crewHalfNames.join("、")}</dd>
                  </div>
                </dl>
              ) : (
                <p className="mt-1.5 text-sm text-muted-foreground">{crewNames.join("、")}</p>
              )}
            </div>
          )}
          {/* 點工:臨時人力,只請款不簽約 → 與出工人數分開列 */}
          {(!!l.manpower?.day_labor || !!l.manpower?.day_labor_note) && (
            <div className="rounded-md border border-border bg-surface px-4 py-3">
              <p className="text-sm font-medium text-primary">
                點工 {l.manpower?.day_labor ?? 0} 人
                {l.manpower?.day_labor_accumulated !== undefined && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    （累計 {l.manpower.day_labor_accumulated} 人次，不併入出工人次）
                  </span>
                )}
              </p>
              {l.manpower?.day_labor_note && (
                <p className="mt-1.5 whitespace-pre-line text-sm text-muted-foreground">
                  {l.manpower.day_labor_note}
                </p>
              )}
            </div>
          )}
          <ExtraItemsTable
            rows={l.manpower?.subcontractors ?? []}
            cols={[
              { key: "trade", label: "工別" },
              { key: "today", label: "本日人數", align: "right" },
              { key: "accumulated", label: "累計人數", align: "right" },
            ]}
          />
          <SubVendorList list={cleanSubVendors(l.manpower?.sub_vendors)} />
          <ExtraItemsTable
            rows={l.manpower?.machines ?? []}
            cols={[
              { key: "name", label: "機具名稱" },
              { key: "today", label: "本日使用數量", align: "right" },
              { key: "accumulated", label: "累計使用數量", align: "right" },
            ]}
          />
        </div>
      </Section>

      {l.vendor_notices && (
        <Section title="三、通知協力廠商辦理事項">
          <p className="whitespace-pre-line text-sm">{l.vendor_notices}</p>
        </Section>
      )}

      {unsignedWorkItems.length > 0 && (
        <Section title={`四、未簽約施工內容（${unsignedWorkItems.length}）`}>
          <NewExtraUnsignedTable
            rows={unsignedWorkItems}
            wiMap={wiMap}
          />
        </Section>
      )}

      {extraWorkItems.length > 0 && (
        <Section title={`合約外項目（${extraWorkItems.length}）`}>
          <NewExtraUnsignedTable
            rows={extraWorkItems}
            wiMap={wiMap}
          />
        </Section>
      )}

      {/* 舊資料相容：升等前 jsonb 內的 free-form 合約外/未簽約 */}
      {l.extra_items?.length > 0 && (
        <Section title={`合約外（舊格式）（${l.extra_items.length}）`}>
          <ExtraItemsTable
            rows={l.extra_items}
            cols={[
              { key: "name", label: "施工項目" },
              { key: "unit", label: "單位" },
              { key: "qty", label: "數量", align: "right" },
              { key: "headcount", label: "人數", align: "right" },
              { key: "location", label: "位置" },
              { key: "requested_by", label: "甲方交辦" },
              { key: "reason", label: "事由" },
            ]}
          />
        </Section>
      )}

      {l.unsigned_items?.length > 0 && (
        <Section title={`未簽約（舊格式）（${l.unsigned_items.length}）`}>
          <ExtraItemsTable
            rows={l.unsigned_items}
            cols={[
              { key: "name", label: "施工項目" },
              { key: "unit", label: "單位" },
              { key: "qty", label: "數量", align: "right" },
              { key: "headcount", label: "人數", align: "right" },
              { key: "category", label: "類別" },
              { key: "quote_amount", label: "報價金額", align: "right" },
              { key: "reason", label: "事由" },
            ]}
          />
        </Section>
      )}

      {/* 照片 */}
      <Section title={`照片 (${logPhotos.length})`}>
        {!logPhotos.length ? (
          <p className="text-sm text-muted-foreground">沒有照片</p>
        ) : (
          <PhotoGallery photos={logPhotos} layout="grid" />
        )}
      </Section>

      {/* 備註 */}
      {l.notes && (
        <Section title="五、重要事項紀錄">
          <p className="whitespace-pre-line text-sm">{l.notes}</p>
        </Section>
      )}

      {/* 送出後編輯軌跡 — 只在有編輯時顯示。
          業主要求:不用很顯眼,但要看得到改了哪裡、原本寫什麼(小字)。 */}
      {revisions.length > 0 && (
        <div id="edit-trail" className="scroll-mt-20">
          <Section title={`編輯軌跡 (${revisions.length})`}>
            <ul className="space-y-2">
              {revisions.map((r) => {
                const diff = diffById.get(r.id);
                return (
                  <li
                    key={r.id}
                    className="rounded-md border border-border bg-card px-3 py-2 text-sm"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-medium text-primary">
                        {r.editorName}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {ROLE_LABEL[r.editorRole] ?? r.editorRole}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        編輯時狀態：
                        {STATUS_AT_EDIT_LABEL[r.logStatusAtEdit] ?? r.logStatusAtEdit}
                      </span>
                      <span className="ml-auto text-xs text-muted-foreground">
                        {formatTW(r.editedAt)}
                      </span>
                    </div>
                    {r.changedFields.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {r.changedFields.map((f) => (
                          <span
                            key={f}
                            className="inline-block rounded-full border border-border bg-surface px-2 py-0.5 text-xs text-muted-foreground"
                          >
                            {FIELD_LABEL[f] ?? f}
                          </span>
                        ))}
                      </div>
                    )}
                    {diff && diff.changes.length > 0 && (
                      <div className="mt-2 border-t border-dashed border-border pt-2">
                        <RevisionDiffRows changes={diff.changes} />
                      </div>
                    )}
                    {!diff && (
                      <p className="mt-1.5 text-xs text-muted-foreground/80">
                        （這次編輯早於前後對照功能上線，只留下變動欄位）
                      </p>
                    )}
                    {r.reason && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        備註：{r.reason}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </Section>
        </div>
      )}

      </div>

      {/* 簽核歷程 — id 給站內消息 / 上方 banner 深連過來(scroll-mt 避開固定 header) */}
      <div id="approval-trail" className="scroll-mt-20 lg:col-start-2 lg:row-start-2">
      <Section title="簽核歷程">
        {!apList.length ? (
          <p className="text-sm text-muted-foreground">尚未送出</p>
        ) : (
          <ul className="space-y-2">
            {apListSigned.map((a) => (
              <li
                key={a.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-card px-3 py-2 text-sm"
              >
                <span className="font-medium text-primary">
                  {a.stage === "fill" && proxyFillerLabel
                    ? "填表（代理人）"
                    : STAGE_LABEL[a.stage] ?? a.stage}
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-xs ${
                    a.decision === "approved"
                      ? "border-success-line bg-success-soft text-success"
                      : "border-danger-line bg-danger-soft text-destructive"
                  }`}
                >
                  {a.decision === "approved" ? "通過" : "退回"}
                </span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {formatTW(a.created_at)}
                </span>
                {/* 意見不再是灰色小字 — 這正是業主寫了、底下的人卻沒看到的東西 */}
                {a.comment && (
                  <div className="basis-full rounded-md border border-copper-line bg-copper-soft px-3 py-2">
                    <span className="text-xs font-medium text-accent">
                      意見
                    </span>
                    <p className="mt-0.5 whitespace-pre-line text-sm leading-relaxed text-foreground">
                      {a.comment}
                    </p>
                  </div>
                )}
                {a.signature_url && !/^https?:|^data:/.test(a.signature_url) && (
                  // 簽名檔只有本人與辦公室讀得到(migration-2.18),主任看別人的日誌時只寫有簽
                  <span className="text-xs text-muted-foreground">已簽名</span>
                )}
                {a.signature_url && /^https?:|^data:/.test(a.signature_url) && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={a.signature_url}
                    alt="簽名"
                    className="basis-full rounded-md border border-border bg-white p-2 max-h-24 object-contain"
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-7">
      <h2 className="mb-3 text-base font-semibold text-primary md:text-lg">{title}</h2>
      {children}
    </section>
  );
}

function GroupRows({
  group,
  wiMap,
  cols,
}: {
  group: WorkItemGroup<DailyLogWorkItem>;
  wiMap: Map<string, WorkItemRow>;
  cols: number;
}) {
  const showHeader = !group.selfOnly && group.groupName;
  return (
    <>
      {showHeader && (
        <tr className="border-b border-border bg-background">
          <td
            colSpan={cols}
            className="px-4 py-2 text-sm font-semibold text-primary"
          >
            <span className="mr-2 text-xs font-normal text-muted-foreground">
              大項
            </span>
            {group.groupTenderCode && (
              <span className="mr-2 font-mono text-xs text-muted-foreground">
                {group.groupTenderCode}
              </span>
            )}
            {group.groupName}
          </td>
        </tr>
      )}
      {group.items.map((w) => {
        const wi = wiMap.get(w.work_item_id);
        return (
          <tr key={w.work_item_id} className="border-b border-border">
            <td className="px-4 py-2 align-top font-mono text-sm text-muted-foreground">
              {wi?.tender_code ?? "—"}
            </td>
            <td className="px-4 py-2 align-top">
              {wi?.name ?? "（已刪除工項）"}
            </td>
            <td className="px-4 py-2 align-top text-right tabular-nums">
              {formatLogQty(w.qty, w.qty_mode, wi?.unit ?? null)}
            </td>
            <td className="px-4 py-2 align-top text-sm text-muted-foreground">
              {w.note ?? ""}
            </td>
          </tr>
        );
      })}
    </>
  );
}

function formatLogQty(
  qty: number,
  mode: "absolute" | "percent" | undefined,
  unit: string | null
): string {
  if (mode === "percent") {
    const pct = Math.round(qty * 100);
    return unit ? `${pct}% (${unit})` : `${pct}%`;
  }
  return `${qty}${unit ? " " + unit : ""}`;
}

function InfoCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border bg-white px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-sm font-medium text-primary">{value}</div>
    </div>
  );
}

/** 合約外 / 未簽約 在 log 內的呈現 — 從 daily_logs.work_items + case_work_items 解。
 *  欄位:工項名 / 單位 / 當日完成 / 備註(輕量,跟合約內表結構接近)。 */
function NewExtraUnsignedTable({
  rows,
  wiMap,
}: {
  rows: DailyLogWorkItem[];
  wiMap: Map<string, WorkItemRow>;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <table className="min-w-full text-base">
        <thead>
          <tr className="bg-primary text-primary-foreground">
            <th className="h-12 px-4 text-left text-sm font-medium tracking-wider lg:whitespace-nowrap">工項</th>
            <th className="h-12 px-4 text-left text-sm font-medium tracking-wider lg:whitespace-nowrap">單位</th>
            <th className="h-12 px-4 text-right text-sm font-medium tracking-wider lg:whitespace-nowrap">當日完成</th>
            <th className="h-12 px-4 text-left text-sm font-medium tracking-wider lg:whitespace-nowrap">備註</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((w, i) => {
            const meta = wiMap.get(w.work_item_id);
            return (
              <tr key={`${w.work_item_id}-${i}`} className="border-b border-border">
                <td className="px-4 py-2 align-top">
                  <div>{meta?.name ?? "（已刪除）"}</div>
                </td>
                <td className="px-4 py-2 align-top">{meta?.unit ?? "—"}</td>
                <td className="px-4 py-2 text-right align-top tabular-nums">
                  {formatLogQty(w.qty, w.qty_mode, meta?.unit ?? null)}
                </td>
                <td className="px-4 py-2 align-top text-sm text-muted-foreground">
                  {w.note ?? ""}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
