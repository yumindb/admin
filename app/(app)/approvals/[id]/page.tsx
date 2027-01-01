import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { requirePage } from "@/lib/perms/page";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { formatDateTW } from "@/lib/datetime";
import { ApprovalActions } from "./approval-actions";
import { SignSection } from "./sign-section";
import { ExtraItemsTable } from "@/components/extra-items-table";
import { SubVendorList } from "@/components/sub-vendors";
import { cleanSubVendors } from "@/lib/logs/sub-vendors";
import { PhotoGallery } from "@/components/photo-gallery";
import { NextStepHint } from "@/components/next-step-hint";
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
import {
  fetchWorkItemAncestry,
  groupWorkItemsByAncestor,
} from "@/lib/work-item-grouping";
import { getSignedUrl, getSignedUrls } from "@/lib/supabase/storage";
import { STAGE_FOR_ROLE } from "@/lib/approvals/stages";
import { canEndorseLog, findEndorsedLogIds } from "@/lib/approvals/review-stage";
import { buildRevisionDiffs } from "@/lib/log-diff";
import { RevisionDiffRows } from "@/components/revision-diff";
import { formatTW } from "@/lib/datetime";
import type { ApprovalStage, DailyLog, UserRole } from "@/lib/types";
import type { WorkItemGroup } from "@/lib/work-item-grouping";
import type {
  DailyLogEditableField,
  DailyLogSnapshot,
  DailyLogWorkItem,
} from "@/lib/types";
import { canReviseLog } from "@/lib/logs/access";
import { labelProxyFillers } from "@/lib/logs/proxy";
import { links } from "@/lib/links";

const ROLE_LABEL: Record<string, string> = {
  site_supervisor: "工地主任",
  office_staff: "辦公室助理",
  owner: "核定人",
  reviewer: "審閱人",
  field_assistant: "現場人員",
};

const STAGE_COPY: Record<ApprovalStage, { title: string; verb: string }> = {
  fill: { title: "填寫", verb: "送出" },
  review: { title: "加簽", verb: "加簽" },
  audit: { title: "審核", verb: "審核通過" },
  approve: { title: "核定", verb: "核定通過" },
};

type WorkItemRow = {
  id: string;
  name: string;
  unit: string | null;
  tender_code: string | null;
};

export default async function ApprovalDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // 跟 layout 共用同一次 auth 驗證 + profile 查詢(require-role 的 cache(),鐵則 9)。
  // 以前這裡自己 getUser() 再 `user!.id`:layout 與 page 是平行 render 的,
  // layout 的 redirect 擋不住 page 先炸,session 一失效就是一整頁 500。
  const { actor, perms } = await requirePage("/approvals/[id]");
  const supabase = await createClient();
  const role: UserRole = actor.role;
  // 審閱人的「加簽」不是關卡:同一頁面(摘要 / 工項 / 照片都要看),但不看 current_stage,
  // 改看 canEndorseLog(辦公室審核已通過)+ 這一輪還沒簽過。
  const endorseMode = role === "reviewer";
  const allowedStage = STAGE_FOR_ROLE[role];
  if (!allowedStage && !endorseMode) redirect("/logs");
  // 簽名面板要的 stage:加簽固定寫 review
  const panelStage: ApprovalStage = allowedStage ?? "review";

  // 簽名圖章(owner 先試用):有上傳過 → 簽核卡預設出「蓋章」選項。
  // 6h TTL — Phil 會開著待辦連續簽,5 分鐘效期會破圖
  const stampUrl =
    role === "owner"
      ? await getSignedUrl("signatures", `${actor.id}/stamp.png`, 6 * 60 * 60)
      : null;

  const { data: log } = await supabase
    .from("daily_logs")
    .select(
      "*, cases(id, name, code, company, expected_end), profiles!daily_logs_supervisor_id_fkey(full_name)"
    )
    .eq("id", id)
    .maybeSingle();

  if (!log) notFound();
  // 代理日誌(migration-2.43):填表人顯示「王小明（代理 陳主任）」
  const [l] = await labelProxyFillers([
    log as DailyLog & {
      cases: {
        id: string;
        name: string;
        code: string | null;
        company: string;
        expected_end: string | null;
      } | null;
      profiles: { full_name: string } | null;
    },
  ]);

  // 已處理過或當前不在我的關卡 → 回 detail / 列表
  if (endorseMode) {
    if (!canEndorseLog(l)) redirect(links.log(id));
    const endorsed = await findEndorsedLogIds(supabase, actor.id, [
      { id, submitted_at: l.submitted_at ?? null },
    ]);
    if (endorsed.has(id)) redirect(links.log(id));
  } else {
    if (l.status !== "submitted") redirect(links.log(id));
    if (l.current_stage !== allowedStage) redirect(links.log(id));
  }
  const stageCopy = STAGE_COPY[panelStage];

  // 表報編號需要該案件當日序號 — 算 created_at <= 自己的同日同案 row 數
  const { count: dayCount } = await supabase
    .from("daily_logs")
    .select("id", { count: "exact", head: true })
    .eq("case_id", l.case_id)
    .eq("log_date", l.log_date)
    .lte("created_at", l.created_at);
  const daySeq = dayCount ?? 1;

  // 送出後被誰改過(業主 2026-08:核定前要看得到助理改了哪裡)。
  // 放在 ancestry 前面 — 快照裡的工項也要一起查名稱。
  const { data: revisionRows } = await supabase
    .from("daily_log_revisions")
    .select(
      "id, editor_role, edited_at, changed_fields, snapshot, editor:profiles!editor_id(full_name)"
    )
    .eq("log_id", id)
    .order("edited_at", { ascending: false });
  type RevRow = {
    id: string;
    editor_role: string;
    edited_at: string;
    changed_fields: DailyLogEditableField[];
    snapshot: DailyLogSnapshot | null;
    editor: { full_name: string | null } | { full_name: string | null }[] | null;
  };
  const revRows = (revisionRows ?? []) as unknown as RevRow[];

  const wiIds = [
    ...new Set([
      ...(l.work_items ?? []).map((w) => w.work_item_id),
      ...revRows.flatMap((r) =>
        (r.snapshot?.work_items ?? []).map((w) => w.work_item_id),
      ),
    ]),
  ];
  const ancestry = await fetchWorkItemAncestry(supabase, wiIds);
  const wiMap = new Map<string, WorkItemRow>();
  for (const [id, n] of ancestry) {
    wiMap.set(id, { id, name: n.name, unit: n.unit, tender_code: n.tender_code });
  }
  // 拆三組（同 logs/[id]/page.tsx）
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

  // 前後對照(只在有 snapshot 的紀錄上做;2026-08 之前的舊紀錄沒有)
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
  const revDiffs = buildRevisionDiffs(
    revRows.map((r) => ({
      id: r.id,
      snapshot: r.snapshot as DailyLogSnapshot,
      changedFields: r.changed_fields ?? [],
    })),
    currentSnapshot,
    (wid) => {
      const n = ancestry.get(wid);
      return n ? { name: n.name, unit: n.unit } : null;
    },
  );
  const edits = revRows
    .map((r, i) => {
      const editor = Array.isArray(r.editor) ? r.editor[0] : r.editor;
      return {
        id: r.id,
        editorName: editor?.full_name ?? "（已離職 / 未命名）",
        editorRole: r.editor_role,
        editedAt: r.edited_at,
        changes: r.snapshot ? revDiffs[i].changes : [],
      };
    })
    .filter((e) => e.changes.length > 0);
  const editedByOffice = revRows.some((r) => r.editor_role === "office_staff");

  // 本日無施工(2026-09):零工項是刻意的,摘要卡與「漏填工項」對照都不該當成缺失
  const noWork = isNoWorkLog(l.manpower);

  // 辦公室助理視角：審核時想知道「主任本日漏掉哪些合約內工項」。
  // 撈此案件所有「葉節點 + 合約內」工項，與本份日誌已填的對照，列出未填的。
  // 不算 section 層級（那只是分類，不是工項）。無施工的日誌跳過(會把整案列成漏填)。
  type CaseLeafItem = {
    id: string;
    name: string;
    unit: string | null;
    tender_code: string | null;
  };
  let missingContractItems: CaseLeafItem[] = [];
  if (l.case_id && !noWork) {
    // fetchAllRows:配電盤案 1100+ 可填工項,超 PostgREST 1000 筆上限
    const { data: allCaseItems } = await fetchAllRows((from, to) =>
      supabase
        .from("case_work_items")
        .select("id, name, unit, tender_code, item_type, skipped")
        .eq("case_id", l.case_id)
        .eq("skipped", false)
        .in("item_type", ["item", "spec", "manual"])
        .order("id", { ascending: true })
        .range(from, to),
    );
    const filledIds = new Set(contractWorkItems.map((w) => w.work_item_id));
    missingContractItems = ((allCaseItems ?? []) as Array<{
      id: string;
      name: string;
      unit: string | null;
      tender_code: string | null;
      item_type: string;
    }>)
      .filter((it) => !filledIds.has(it.id))
      .map((it) => ({
        id: it.id,
        name: it.name,
        unit: it.unit,
        tender_code: it.tender_code,
      }));
  }
  const totalLeafItemsCount =
    contractWorkItems.length + missingContractItems.length;
  const filledRatio =
    totalLeafItemsCount > 0
      ? contractWorkItems.length / totalLeafItemsCount
      : null;
  const remainingDays = getRemainingDays(l.cases?.expected_end, l.log_date);
  const rawLogPhotos = normalizeLogPhotos(l.photos);
  const photoSignedMap = await getSignedUrls(
    "daily-photos",
    rawLogPhotos.map((p) => p.path),
    // 1h:照片牆有 lazy/分批載入,使用者看頁面超過 5 分鐘再展開,
    // 縮圖才請求 — 5 分鐘效期會 400 破圖
    3600,
  );
  const logPhotos = rawLogPhotos.map((p) => ({
    ...p,
    path: photoSignedMap.get(p.path) ?? p.path,
  }));

  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href="/approvals" className="hover:text-accent">
          待{stageCopy.title}
        </Link>
        <span className="mx-1.5">／</span>
        <span>
          {l.cases?.name} · {formatDateTW(l.log_date)}
        </span>
      </nav>

      <div className="mb-7">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>{l.cases?.code ?? "未編號"} · {stageCopy.title}階段</span>
          {isBackfilledLog(l) && (
            <span
              className="rounded-full border border-warning-line bg-warning-soft px-2 py-0.5 text-xs text-warning-strong"
              title="此日誌的施工日期跟實際填寫日期不同（隔天以上補填）"
            >
              補件
            </span>
          )}
        </div>
        <div className="mt-1.5 flex flex-wrap items-start justify-between gap-3">
          <h1 className="text-2xl font-semibold text-primary md:text-3xl">
            {l.cases?.name}
          </h1>
          {/* 直接修改(2026-08-04 業主回饋:「辦公室助理要編輯日誌,都只能等我退回
              才能編輯,沒有辦法主任呈上來就編輯」)。
              權限本來就有(saveLogAction 的 post_edit + logs_office_write RLS),
              缺的是這個入口 — 助理整天待在這頁,這裡沒有按鈕等於沒有這個功能。
              改完會寫 daily_log_revisions,審核 / 核定的人看得到前後對照。 */}
          {canReviseLog(role, perms, l.supervisor_id === actor.id) && (
            <Link
              href={links.logEdit(id)}
              className="inline-flex min-h-11 items-center rounded-md border border-border bg-white px-4 text-sm text-foreground transition-colors hover:border-accent hover:text-accent"
            >
              直接修改這份
            </Link>
          )}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-base text-muted-foreground">
          <span>日期：{formatDateTW(l.log_date)}</span>
          <span>{getWeekdayLabel(l.log_date)}</span>
          <span>
            表報編號：
            {buildReportNumber({
              caseCode: l.cases?.code ?? null,
              logDate: l.log_date,
              daySeq,
            })}
          </span>
          <span>
            {l.proxy_for ? "填表" : "工地主任"}：{l.profiles?.full_name ?? "—"}
          </span>
          <span>天氣：{formatWeatherSummary(l.weather)}</span>
        </div>
      </div>

      {/* 電腦:左邊看內容,右邊簽名欄跟著捲動;手機維持看完再簽 */}
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start lg:gap-10 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <div className="min-w-0">
      {/* 簽核摘要卡 — 老闆 2 分鐘決定簽或退要先看到的東西。
          手機上其他七大段預設摺疊，要看細節再點開。 */}
      <SignSection title="簽核摘要" alwaysOpen>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-3 xl:grid-cols-5">
          <SummaryCard
            label="合約內工項"
            value={noWork ? "無施工" : contractWorkItems.length.toString()}
          />
          <SummaryCard
            label="照片"
            value={logPhotos.length.toString()}
            alert={logPhotos.length === 0}
          />
          <SummaryCard
            label="本日出工"
            value={
              l.manpower?.today_total !== undefined
                ? `${l.manpower.today_total} 人`
                : "—"
            }
          />
          <SummaryCard
            label="合約外"
            value={extraWorkItems.length.toString()}
            alert={extraWorkItems.length > 0}
          />
          <SummaryCard
            label="未簽約"
            value={unsignedWorkItems.length.toString()}
            alert={unsignedWorkItems.length > 0}
          />
          {/* 點工只在有填時出現 — 臨時人力要請款,核定前值得看一眼 */}
          {!!l.manpower?.day_labor && (
            <SummaryCard
              label="點工"
              value={`${l.manpower.day_labor} 人`}
              alert
            />
          )}
        </div>
        {noWork && (
          <p className="mt-3 rounded-md border border-info-line bg-info-soft px-4 py-2.5 text-sm text-info">
            <span className="font-medium">{formatNoWorkLabel(l.manpower)}</span>
            ：工地主任標記這天沒有施工，日誌沒有工項與出工人數，照常簽核即可。
          </p>
        )}
        {!!l.manpower?.day_labor_note && (
          <p className="mt-3 rounded-md border border-border bg-surface px-4 py-2.5 text-sm text-muted-foreground">
            <span className="font-medium text-primary">點工工作內容：</span>
            {l.manpower.day_labor_note}
          </p>
        )}
        {/* 送出後被改過 — 簽之前要看得到改了哪裡 */}
        {edits.length > 0 && (
          <div className="mt-3 rounded-md border border-copper-line bg-copper-soft px-4 py-3">
            <p className="text-sm font-medium text-accent">
              {editedByOffice ? "這份日誌經助理修改" : "這份日誌送出後有修改"}
            </p>
            <div className="mt-2 space-y-3">
              {edits.map((e) => (
                <div key={e.id}>
                  <p className="text-xs text-muted-foreground">
                    {e.editorName}（{ROLE_LABEL[e.editorRole] ?? e.editorRole}）・
                    {formatTW(e.editedAt)}
                  </p>
                  <div className="mt-1">
                    <RevisionDiffRows changes={e.changes} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </SignSection>

      <SignSection title="表頭摘要">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <InfoCard label="工程名稱" value={l.cases?.name ?? "—"} />
          <InfoCard label="承攬廠商名稱" value={l.cases?.company ?? "—"} />
          <InfoCard label="預定完工日期" value={l.cases?.expected_end ?? "—"} />
          <InfoCard
            label="剩餘工期"
            value={remainingDays === null ? "—" : `${remainingDays} 天`}
          />
        </div>
      </SignSection>

      <SignSection
        title="一、依施工計畫書執行按圖施工概況"
        count={contractWorkItems.length}
      >
        {!contractWorkItems.length ? (
          <p className="text-sm text-muted-foreground">
            {noWork ? `${formatNoWorkLabel(l.manpower)}，沒有施作工項` : "無合約內工項"}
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
                    完成
                  </th>
                </tr>
              </thead>
              <tbody>
                {workItemGroups.map((g, gi) => (
                  <GroupRows
                    key={g.groupId ?? `orphan-${gi}`}
                    group={g}
                    wiMap={wiMap}
                    cols={3}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* 辦公室助理視角:審核時想知道主任本日漏掉哪些合約內工項。
            不一定每天都要全填(自然不會),但提供一目了然的對照能加快判斷。 */}
        {missingContractItems.length > 0 && (
          <details className="mt-3 rounded-md border border-border bg-surface">
            <summary className="cursor-pointer list-none px-4 py-2.5 text-sm text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden>▸</span>
                本案還有
                <span className="font-medium text-foreground">
                  {missingContractItems.length}
                </span>
                個合約內工項，本日未填
                {filledRatio !== null && (
                  <span className="text-xs text-muted-foreground">
                    （本日填了 {contractWorkItems.length} / {totalLeafItemsCount}，
                    {Math.round(filledRatio * 100)}%）
                  </span>
                )}
              </span>
            </summary>
            <ul className="divide-y divide-border border-t border-border">
              {missingContractItems.slice(0, 50).map((it) => (
                <li
                  key={it.id}
                  className="flex items-center justify-between gap-3 px-4 py-2 text-sm"
                >
                  <span className="flex min-w-0 flex-1 items-baseline gap-2">
                    {it.tender_code && (
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        {it.tender_code}
                      </span>
                    )}
                    <span className="truncate">{it.name}</span>
                  </span>
                  {it.unit && (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {it.unit}
                    </span>
                  )}
                </li>
              ))}
              {missingContractItems.length > 50 && (
                <li className="px-4 py-2 text-xs text-muted-foreground">
                  …共 {missingContractItems.length} 項，僅顯示前 50。
                </li>
              )}
            </ul>
          </details>
        )}
      </SignSection>

      <SignSection title="二、外包人員及機具管理">
        <div className="space-y-5">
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
      </SignSection>

      {l.vendor_notices && (
        <SignSection title="三、通知協力廠商辦理事項">
          <p className="whitespace-pre-line text-sm">{l.vendor_notices}</p>
        </SignSection>
      )}

      {unsignedWorkItems.length > 0 && (
        <SignSection
          title="四、未簽約施工內容"
          count={unsignedWorkItems.length}
          alert="需注意"
        >
          <ApprovalExtraUnsignedTable rows={unsignedWorkItems} wiMap={wiMap} />
        </SignSection>
      )}

      {extraWorkItems.length > 0 && (
        <SignSection
          title="合約外項目"
          count={extraWorkItems.length}
          alert="需注意"
        >
          <ApprovalExtraUnsignedTable rows={extraWorkItems} wiMap={wiMap} />
        </SignSection>
      )}

      {/* 舊資料相容 */}
      {l.extra_items?.length > 0 && (
        <SignSection
          title="合約外（舊格式）"
          count={l.extra_items.length}
        >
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
        </SignSection>
      )}

      {l.unsigned_items?.length > 0 && (
        <SignSection
          title="未簽約（舊格式）"
          count={l.unsigned_items.length}
        >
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
        </SignSection>
      )}

      <SignSection
        title="照片"
        count={logPhotos.length}
        alert={logPhotos.length === 0 ? "無照片" : undefined}
      >
        {!logPhotos.length ? (
          <p className="text-sm text-muted-foreground">無</p>
        ) : (
          // PhotoGallery 自帶 lightbox:核定看照片可以左右滑、縮放,
          // 不再開新分頁(signed URL 過 5 分鐘會 400,斷簽核流程)。
          // initialCount=Infinity:簽核是法律行為,全部照片必須直接可見
          <PhotoGallery photos={logPhotos} initialCount={Infinity} />
        )}
      </SignSection>

      {l.notes && (
        <SignSection title="五、重要事項紀錄">
          <p className="whitespace-pre-line text-sm">{l.notes}</p>
        </SignSection>
      )}

      </div>

      <div className="lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:overflow-y-auto">
      <div className="mb-4">
        <NextStepHint tone="info">
          {endorseMode
            ? `看完內容後簽名，按「加簽」。加簽跟流程無關 —— 不擋核定、簽不簽都可以；簽名與意見只留在系統裡（簽核歷程、我簽過的），不會印在 PDF 上。${
                l.status === "approved" ? "這份已經核定完成，加簽只是補一筆紀錄。" : ""
              }`
            : allowedStage === "approve"
              ? "你簽完這份就完成核定並自動產生 PDF。"
              : `看完內容後簽名，按「${stageCopy.verb}」。小地方按「直接修改這份」自己改就好，要主任重做才用「退回」。`}
        </NextStepHint>
      </div>
      <ApprovalActions
        logId={id}
        stage={panelStage}
        stampUrl={stampUrl}
        accountId={actor.id}
        mode={endorseMode ? "endorse" : "stage"}
      />
      </div>
      </div>
    </div>
  );
}

function SummaryCard({
  label,
  value,
  alert = false,
}: {
  label: string;
  value: string;
  alert?: boolean;
}) {
  return (
    <div
      className={`rounded-md border px-3 py-2.5 ${
        alert
          ? "border-border border-l-4 border-l-destructive bg-card"
          : "border-border bg-white"
      }`}
    >
      <div
        className={`text-xs ${
          alert ? "text-destructive" : "text-muted-foreground"
        }`}
      >
        {label}
      </div>
      <div
        className={`mt-0.5 text-lg font-semibold tabular-nums ${
          alert ? "text-destructive" : "text-primary"
        }`}
      >
        {value}
      </div>
    </div>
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
  const formatQty = (w: DailyLogWorkItem, unit: string | null) => {
    if (w.qty_mode === "percent") {
      return `${Math.round(w.qty * 100)}%${unit ? ` (${unit})` : ""}`;
    }
    return `${w.qty}${unit ? " " + unit : ""}`;
  };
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
            <td className="px-4 py-2 align-top">{wi?.name ?? "—"}</td>
            <td className="px-4 py-2 align-top text-right tabular-nums">
              {formatQty(w, wi?.unit ?? null)}
            </td>
          </tr>
        );
      })}
    </>
  );
}

function InfoCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border bg-white px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-sm font-medium text-primary">{value}</div>
    </div>
  );
}

function ApprovalExtraUnsignedTable({
  rows,
  wiMap,
}: {
  rows: DailyLogWorkItem[];
  wiMap: Map<string, WorkItemRow>;
}) {
  const fmt = (w: DailyLogWorkItem, unit: string | null) => {
    if (w.qty_mode === "percent") {
      return `${Math.round(w.qty * 100)}%${unit ? ` (${unit})` : ""}`;
    }
    return `${w.qty}${unit ? " " + unit : ""}`;
  };
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <table className="min-w-full text-base">
        <thead>
          <tr className="bg-primary text-primary-foreground">
            <th className="h-12 px-4 text-left text-sm font-medium tracking-wider lg:whitespace-nowrap">工項</th>
            <th className="h-12 px-4 text-left text-sm font-medium tracking-wider lg:whitespace-nowrap">單位</th>
            <th className="h-12 px-4 text-right text-sm font-medium tracking-wider lg:whitespace-nowrap">完成</th>
            <th className="h-12 px-4 text-left text-sm font-medium tracking-wider lg:whitespace-nowrap">備註</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((w, i) => {
            const meta = wiMap.get(w.work_item_id);
            return (
              <tr key={`${w.work_item_id}-${i}`} className="border-b border-border">
                <td className="px-4 py-2 align-top">{meta?.name ?? "（已刪除）"}</td>
                <td className="px-4 py-2 align-top">{meta?.unit ?? "—"}</td>
                <td className="px-4 py-2 align-top text-right tabular-nums">
                  {fmt(w, meta?.unit ?? null)}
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
