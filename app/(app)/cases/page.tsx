import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { taipeiDate } from "@/lib/leave-proxy";
import { loadAlertThresholds } from "@/lib/alerts/settings";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { normalizeLogPhotos } from "@/lib/daily-log";
import { getSignedUrls } from "@/lib/supabase/storage";
import { Button } from "@/components/ui/button";
import { CasesOverviewList } from "@/components/cases-overview-list";
import {
  COUNTED_LOG_STATUS_LIST,
  computeCaseProgress,
  daysSince,
  isCaseBehind,
  plannedDaysBetween,
  primaryProgressPct,
  type CaseStats,
} from "@/lib/case-progress";
import { tryGetActor } from "@/lib/auth/require-role";
import { noAccessPath } from "@/lib/perms/page";
import { getPerms } from "@/lib/perms/server";
import {
  CasesKpiBar,
  type CasesKpis,
} from "@/components/cases-kpi-bar";
import type {
  Case,
  CaseWorkItem,
  DailyLog,
  DailyLogExtraItem,
  DailyLogUnsignedItem,
  LogPhoto,
} from "@/lib/types";

const PHOTO_PREVIEW_MAX = 4;
// 防爆上限:資料長大到這個量級時,目前的 client-side stats 計算會慢到不可用,
// 但網頁不會直接掛 — 顯示 banner 提醒管理員「該升級分頁了」。
const CASE_HARD_LIMIT = 200;

type Search = Promise<{ status?: string; q?: string }>;

export default async function CasesOverviewPage({
  searchParams,
}: {
  searchParams: Search;
}) {
  const params = await searchParams;
  // 狀態只有清單上那一排在選。預設「進行中」,這時不撈結案的(省下它們的日誌與工項)
  const withClosed = params.status === "closed" || params.status === "all";
  const q = (params.q ?? "").trim();
  const isSearching = q.length > 0;

  const supabase = await createClient();
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  const perms = await getPerms(actor);
  // 沒有「案件」的人(現場人員)帶到 /my-cases — 那邊用打卡 / 回報歷史列出自己的案場
  if (!perms.has("mod.cases")) {
    redirect(perms.has("mod.my-cases") ? "/my-cases" : noAccessPath("mod.cases"));
  }
  const canCreateCase = perms.has("cases.manage");

  // 1) 案件:
  //    - 預設只撈 active + paused,選「結案」「全部」才撈 closed
  //    - 有 q 關鍵字時:跨「全部狀態」搜尋(連結案都查得到),仍 hard-limit 200 筆
  //    - closed 案件通常 90% 的列表時間都不需要看,排除掉就大幅減少後續日誌與工項的撈取量
  let caseQuery = supabase
    .from("cases")
    .select("*")
    .order("started_at", { ascending: false, nullsFirst: false })
    .limit(CASE_HARD_LIMIT);
  if (isSearching) {
    // 名稱 / 案號 / 地點 / 業主皆模糊搜
    const safe = q.replace(/[%_\\]/g, (m) => "\\" + m);
    const pattern = `%${safe}%`;
    caseQuery = caseQuery.or(
      `name.ilike.${pattern},code.ilike.${pattern},location.ilike.${pattern},client.ilike.${pattern}`,
    );
  } else if (!withClosed) {
    caseQuery = caseQuery.in("status", ["active", "paused"]);
  }
  const [{ data: cases, error }, limits, { data: tallyRows }] = await Promise.all([
    caseQuery,
    loadAlertThresholds(supabase),
    // 每個狀態、每間公司各幾件:沒撈進來的結案案件也要數得到,不然「結案」永遠是 0
    fetchAllRows((from, to) =>
      supabase
        .from("cases")
        .select("id, status, company")
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);
  const caseIds = (cases ?? []).map((c) => c.id as string);
  const hitLimit = (cases ?? []).length >= CASE_HARD_LIMIT;

  // 2) 工項 / 日誌只撈這些 case 的(進度需要全期日誌才能算累計完成量,不限時間)
  //    fetchAllRows:單一真實標單就 1200+ 工項,直接查會被 PostgREST 1000 筆上限截斷
  const [{ data: workItems }, { data: logs }] = caseIds.length
    ? await Promise.all([
        fetchAllRows((from, to) =>
          supabase
            .from("case_work_items")
            // total_price / skipped:進度改成產值加權 + 排除略過項後需要
            .select("id, case_id, item_type, quantity, total_price, skipped, created_by, created_at")
            .in("case_id", caseIds)
            .order("id", { ascending: true })
            .range(from, to),
        ),
        fetchAllRows((from, to) =>
          supabase
            .from("daily_logs")
            .select(
              "id, case_id, status, work_items, extra_items, unsigned_items, photos, log_date",
            )
            .in("case_id", caseIds)
            // 除了草稿都撈:退回中的日誌照樣算進度(見 lib/case-progress.ts),
            // 卡片上的「日誌」筆數也因此包含退回中的那幾份
            .in("status", COUNTED_LOG_STATUS_LIST)
            .order("log_date", { ascending: false })
            .order("id", { ascending: true })
            .range(from, to),
        ),
      ])
    : [{ data: [] }, { data: [] }];

  const allCases = (cases ?? []) as Case[];
  const allItems = (workItems ?? []) as Pick<
    CaseWorkItem,
    "id" | "case_id" | "item_type" | "quantity" | "total_price" | "skipped" | "created_by" | "created_at"
  >[];
  const allLogs = (logs ?? []) as Pick<
    DailyLog,
    | "case_id"
    | "status"
    | "work_items"
    | "extra_items"
    | "unsigned_items"
    | "photos"
    | "log_date"
  >[];

  // 預先彙整每個案件的 stats
  const statsByCase = new Map<string, CaseStats>();
  const today = new Date();
  for (const c of allCases) {
    statsByCase.set(c.id, {
      itemCount: 0,
      logCount: 0,
      progressPct: null,
      itemProgressPct: null,
      extraCount: 0,
      unsignedCount: 0,
      photos: [],
      photoTotal: 0,
      startedDaysAgo: daysSince(c.started_at, today),
      plannedDays: plannedDaysBetween(c.started_at, c.expected_end),
    });
  }

  // 工項數(僅葉節點:item / spec / manual)+ 案件級的合約外/未簽約計數
  for (const it of allItems) {
    const s = statsByCase.get(it.case_id);
    if (!s) continue;
    if (it.item_type === "item" || it.item_type === "spec" || it.item_type === "manual") {
      s.itemCount += 1;
    } else if (it.item_type === "extra") {
      s.extraCount += 1;
    } else if (it.item_type === "unsigned") {
      s.unsignedCount += 1;
    }
  }

  // 日誌數 / 已登記合約外 / 未簽約
  // 額外:本週日誌數
  const now = new Date();
  const weekAgo = new Date(now);
  weekAgo.setDate(weekAgo.getDate() - 7);
  // 上面的數字卡只算沒結案的,切換狀態時數字才不會跟著跳
  const closedIds = new Set(allCases.filter((c) => c.status === "closed").map((c) => c.id));
  let weekLogCount = 0;
  // 本月新登記的合約外／未簽約:跟報表同一個算法(/reports/unsigned?period=month),
  // 所以主任也只算自己登記的
  const thisMonth = taipeiDate(now.toISOString()).slice(0, 7);
  const monthUnsignedCount = allItems.filter(
    (it) =>
      (it.item_type === "extra" || it.item_type === "unsigned") &&
      !it.skipped &&
      !closedIds.has(it.case_id) &&
      (actor.role !== "site_supervisor" || it.created_by === actor.id) &&
      taipeiDate(it.created_at).startsWith(thisMonth),
  ).length;

  for (const log of allLogs) {
    if (!log.case_id) continue;
    const s = statsByCase.get(log.case_id);
    if (!s) continue;
    s.logCount += 1;
    const inKpi = !closedIds.has(log.case_id);
    // 舊資料相容:legacy jsonb 內的 free-form 合約外/未簽約 也計入(避免雙重計算的話可省略)
    s.extraCount += ((log.extra_items ?? []) as DailyLogExtraItem[]).length;
    const unsigned = (log.unsigned_items ?? []) as DailyLogUnsignedItem[];
    s.unsignedCount += unsigned.length;

    // log_date 是 YYYY-MM-DD 字串;轉成 Date 比對
    const logDate = log.log_date ? new Date(log.log_date) : null;
    if (inKpi && logDate && !Number.isNaN(logDate.getTime())) {
      if (logDate >= weekAgo) weekLogCount += 1;
    }

    // 收集照片
    const photos = normalizeLogPhotos(log.photos);
    if (photos.length > 0) {
      s.photoTotal += photos.length;
      if (s.photos.length < PHOTO_PREVIEW_MAX) {
        for (const p of photos) {
          if (s.photos.length >= PHOTO_PREVIEW_MAX) break;
          s.photos.push(p);
        }
      }
    }

  }

  // 進度 — 產值加權為主、工項完成率為輔(算法在 lib/case-progress.ts,三個頁面共用)
  const progressByCase = computeCaseProgress(allItems, allLogs);
  for (const [caseId, s] of statsByCase) {
    const p = progressByCase.get(caseId);
    s.progressPct = primaryProgressPct(p);
    s.itemProgressPct = p?.itemPct ?? null;
  }

  // 取 signed URL
  const allPreviewPaths: string[] = [];
  for (const s of statsByCase.values()) {
    for (const p of s.photos) allPreviewPaths.push(p.path);
  }
  const previewSignedMap = await getSignedUrls(
    "daily-photos",
    allPreviewPaths
  );
  for (const s of statsByCase.values()) {
    s.photos = s.photos.map((p): LogPhoto => ({
      ...p,
      path: previewSignedMap.get(p.path) ?? p.path,
    }));
  }

  // KPI 計算
  const activeCases = allCases.filter((c) => c.status === "active");
  let behindCount = 0;
  for (const c of activeCases) {
    const s = statsByCase.get(c.id);
    if (s && isCaseBehind(s, limits.behind_gap_pp)) behindCount += 1;
  }
  const kpis: CasesKpis = {
    activeCount: activeCases.length,
    behindCount,
    weekLogCount,
    monthUnsignedCount,
  };

  const statsRecord: Record<string, CaseStats> = {};
  for (const [k, v] of statsByCase) statsRecord[k] = v;

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-primary md:text-3xl">
            案件總覽
          </h1>
          <p className="mt-1.5 text-base text-muted-foreground">
            裕民工務目前管理的案件，可依公司／狀態篩選與排序
          </p>
        </div>
        {canCreateCase && (
          <Button
            asChild
            size="lg"
            className="bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <Link href="/cases/new">+ 開新案</Link>
          </Button>
        )}
      </div>

      <CasesKpiBar kpis={kpis} />

      {hitLimit && (
        <div className="mb-4 rounded-md border border-border border-l-4 border-l-warning bg-card px-4 py-3 text-sm text-foreground">
          <strong>已達顯示上限：</strong>目前只顯示前 {CASE_HARD_LIMIT} 筆案件
          （依開工日排序）。
          {isSearching ? "關鍵字再打多一點，會更好找。" : "再多的請用下方的搜尋。"}
        </div>
      )}

      {error && (
        <p className="mb-4 rounded-md border border-border border-l-4 border-l-destructive bg-card px-3 py-2 text-sm text-destructive">
          載入失敗：{error.message}
        </p>
      )}

      <CasesOverviewList
        cases={allCases}
        statsMap={statsRecord}
        tally={
          isSearching
            ? allCases
            : ((tallyRows ?? []) as Pick<Case, "id" | "status" | "company">[])
        }
        behindGapPp={limits.behind_gap_pp}
        searching={isSearching}
      />
    </div>
  );
}
