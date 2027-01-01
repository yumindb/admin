"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import SignatureCanvas from "react-signature-canvas";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  readRememberedSig,
  writeRememberedSig,
  clearRememberedSig,
} from "@/lib/remembered-signature";
import { Label } from "@/components/ui/label";
import {
  WorkItemsPicker,
  type PickerItem,
  type PickerValue,
  type OverflowAttempt,
} from "@/components/work-items-picker";
import type { CaseFormData } from "@/lib/logs/case-form-data";
import { loadCaseFormDataAction } from "./case-data-actions";
import { loadCrewDataAction, type CrewData } from "./crew-actions";
import { CrewPicker } from "./crew-picker";
import { ExtraItemsEditor, type ColumnDef } from "@/components/extra-items-editor";
import { SubVendorFields } from "@/components/sub-vendors";
import { MAX_SUB_VENDORS, subVendorsError, type SubVendor } from "@/lib/logs/sub-vendors";
import {
  AddTempWorkItemDialog,
  type AddTempCreated,
} from "@/components/add-temp-work-item-dialog";
import { CheckCircle2, Pencil, Plus } from "lucide-react";
import { PhotoAnnotator } from "@/components/photo-annotator";
import { NextStepHint } from "@/components/next-step-hint";
import { getCompanyShort } from "@/lib/companies";
import { preparePhotoForUpload } from "@/lib/compress-photo";
import { PhotoLightbox } from "@/components/photo-lightbox";
import { useBodyScrollLock, useEscToClose } from "@/lib/use-modal-behavior";
import { saveLogAction } from "./actions";
import { useSilentLocationOnce } from "@/lib/use-geolocation";
import {
  deletePhotoAction,
  refreshPhotoUrlsAction,
  uploadPhotoAction,
  uploadSignatureAction,
} from "../[id]/photo-actions";
import {
  buildReportNumber,
  getRemainingDays,
  getWeekdayLabel,
  sameLocalDate,
  todayLocalDate,
  serializeWeather,
  WEATHER_OPTIONS,
  NO_WORK_REASONS,
  subcontractorKey,
} from "@/lib/daily-log";
import {
  defaultProxyLogDate,
  formatDateWindow,
  windowCoversDate,
} from "@/lib/leave-proxy";
import { formatTW } from "@/lib/datetime";
import type {
  DailyLogExtraItem,
  DailyLogMachine,
  DailyLogSubcontractor,
  DailyWeather,
  DailyLogUnsignedItem,
  FieldReportPhoto,
  LogPhoto,
} from "@/lib/types";
import { accountDraftKey, readAccountDraft } from "@/lib/form-draft";
import { links } from "@/lib/links";
import { BRAND } from "@/lib/brand-colors";

/**
 * 案件下拉選單用的輕量資料 — 工項與累計「不」放這裡。
 *
 * 那些改成只帶「當下選中的那一案」(props.caseData),換案時再用
 * loadCaseFormDataAction 補抓。原本一次帶所有 active 案件的全部工項
 * (真實標單一案 1200+ 筆)進 client props,手機開表單要等很久。
 */
export type CaseOption = {
  id: string;
  name: string;
  code: string | null;
  company: string;
  location: string | null;
  expectedEnd: string | null;
  /** 合約內工項數量 — 只給選單顯示「N 個工項可填」,不含工項本體 */
  workItemCount: number;
  /** 最近 60 天寫過 → 清單上標「最近寫過」 */
  recent?: boolean;
};

export type PendingFieldReport = {
  id: string;
  caseId: string;
  note: string;
  photos: FieldReportPhoto[];
  /** 回報裡記的下包廠商,併進來時整筆帶過去 */
  subs?: SubVendor[];
  authorName: string;
  createdAt: string;
};

/** 現場回報的合併方式。photos 一律進照片區。
 * notes:文字接到「重要事項紀錄」+ 照片進照片區
 * photos-only:文字捨棄,只併照片(用在沒文字 / 不想帶文字)
 *
 * 拿掉「extra/unsigned」直送 picker 的選項 — 那條路徑混淆「事件紀錄」與
 * 「要追進度的工項」兩個心智模型,且自動截 30 字當工項名容易誤建。
 * 真的要把 report 變成合約外/未簽約工項,使用 section 4/5 的「+ 新增臨時項」。 */
type MergeDest = "notes" | "photos-only";

const MERGE_DEST_OPTIONS: {
  value: MergeDest;
  label: string;
  /** 此選項是否需要 report 有文字才能用 */
  requiresText: boolean;
}[] = [
  { value: "notes", label: "文字 + 照片一起合併", requiresText: true },
  { value: "photos-only", label: "只合併照片", requiresText: false },
];

function defaultDestFor(r: PendingFieldReport): MergeDest {
  return r.note.trim() ? "notes" : "photos-only";
}

export function NewLogForm({
  cases,
  accountId,
  presetCaseId,
  currentUserName,
  initial,
  logId,
  editMode = "classic",
  logStatus,
  caseData,
  currentDaySeq,
  skipDraftRestore = false,
  proxy,
}: {
  cases: CaseOption[];
  /** 登入者 id — 草稿依帳號分開存,共用手機時不會看到別人的 */
  accountId: string;
  presetCaseId?: string;
  currentUserName: string;
  /**
   * 請假代理人模式(migration-2.43):現場人員替請假的主任填。
   * 日期只能選請假期間;送出時帶 proxyFor;本機草稿依主任分開存。
   */
  proxy?: {
    /** 哪一張假單(本機草稿依這個分開存) */
    leaveId: string;
    supervisorId: string;
    startDate: string;
    endDate: string;
  };
  /** "classic" = 草稿/退回的工地主任流程(會重新送出 + 簽名);
   *  "post-submission" = 已送出後的 silent edit(audit-only,不重啟簽核也不重簽) */
  editMode?: "classic" | "post-submission";
  /** 編輯既有日誌時的當前狀態 — 「已退回」的按鈕與說明跟「簽核中」不一樣 */
  logStatus?: "draft" | "rejected" | "submitted";
  /** 「複製日誌」場景:不還原 / 也不寫 localStorage 草稿,以免覆蓋 prefill 內容 */
  skipDraftRestore?: boolean;
  /**
   * 已載好的案件資料(工項 / 累計 / 當日份數 / 待整合回報),key = caseId。
   * server 只放「一開始就選中的那一案」;主任換案時由本元件補抓後 merge 進來。
   */
  caseData?: Record<string, CaseFormData>;
  /** 編輯既有日誌用：直接傳該日誌在當日的 seq(1-based) */
  currentDaySeq?: number;
  initial?: {
    caseId: string;
    logDate: string;
    weather: DailyWeather;
    manpowerTodayTotal: number;
    /** 本日無施工(編輯既有日誌時從 manpower.no_work 帶入) */
    noWork?: boolean;
    noWorkReason?: string;
    /** 點工人數(臨時人力,只請款不簽約)*/
    manpowerDayLabor?: number;
    manpowerDayLaborNote?: string;
    /** 今日上工名單(編輯既有日誌時從 manpower.crew 帶入) */
    manpowerCrew?: string[];
    /** 名單裡只上半天的人(manpower.crew_half) */
    manpowerCrewHalf?: string[];
    subcontractors: DailyLogSubcontractor[];
    /** 下包廠商進場(manpower.sub_vendors) */
    subVendors?: SubVendor[];
    machines: DailyLogMachine[];
    workItems: PickerValue[];
    /** 編輯時:已選的 合約外 工項(從 work_items jsonb + case_work_items.item_type='extra' 解出) */
    pickedExtra?: PickerValue[];
    /** 編輯時:已選的 未簽約 工項(同上) */
    pickedUnsigned?: PickerValue[];
    extraItems: DailyLogExtraItem[];          // 舊資料相容
    unsignedItems: DailyLogUnsignedItem[];    // 舊資料相容
    photos: LogPhoto[];
    vendorNotices: string;
    notes: string;
    /** migration-2.16 後:歷史日誌可能引用 extra 工項(現在已歸到追加合約),
     *  picker 不顯示這些,但儲存時要原樣帶回 daily_logs.work_items 不丟失。 */
    preservedExtraWorkItems?: import("@/lib/types").DailyLogWorkItem[];
  };
  logId?: string;
}) {
  const router = useRouter();

  // localStorage 自動存草稿:只對新建(沒 logId)生效。
  // ⚠ 不可在 useState initializer 讀 localStorage:server 拿不到 → null,
  //   client hydrate 拿得到 → 不同值,React hydration mismatch。
  //   改在 useEffect on-mount 拿,用 setters 覆寫初始值。
  // v2:photos schema 從 string[] 改為 { path, caption }[],舊草稿不相容直接捨棄
  // v3:合約外/未簽約 從 jsonb editor → picker(case_work_items),舊草稿不相容捨棄
  // 「複製日誌」場景:傳 skipDraftRestore,直接不讀 / 不寫 localStorage,
  //   讓 server 端傳的 initial 完全當主。
  // 代理人的草稿依「哪一張假單」分開存 — 同時有好幾段代理時不會互相蓋掉,
  // 也不會把上一段代理的草稿(日期不在這次請假期間)帶進來。
  // 最後都再接上帳號(見 lib/form-draft.ts)
  const draftBaseKey =
    logId || skipDraftRestore
      ? null
      : proxy
        ? `yumin-newlog-draft-v3-proxy-${proxy.leaveId}`
        : "yumin-newlog-draft-v3";
  const draftKey = draftBaseKey && accountDraftKey(draftBaseKey, accountId);

  const [caseId, setCaseId] = useState(initial?.caseId ?? presetCaseId ?? "");
  // logDate 也不能用 new Date() 當初值(server/client 跨午夜 UTC 會不同),
  // 留空字串等 mount 後在 useEffect 補今天
  const [logDate, setLogDate] = useState(initial?.logDate ?? "");
  const [weather, setWeather] = useState<DailyWeather>(initial?.weather ?? {});
  // 本日無施工(2026-09 業主要求):開啟後工項 / 出工 / 外包區塊收起來,直接簽名送出。
  // 已勾的工項留在 state(取消無施工就回來),但送出時不會帶。
  const [noWork, setNoWork] = useState<boolean>(initial?.noWork ?? false);
  const [noWorkReason, setNoWorkReason] = useState<string>(
    initial?.noWorkReason ?? "",
  );
  const [todayTotalInput, setTodayTotalInput] = useState<string>(
    String(initial?.manpowerTodayTotal ?? "")
  );
  // 今日上工名單(2026-12)。null = 主任還沒動過 → 用「今天在這個工地打過上班卡的人」;
  // 動過(或編輯既有日誌、還原草稿)之後就是他勾的那一份。
  const [crewPicked, setCrewPicked] = useState<string[] | null>(initial?.manpowerCrew ?? null);
  const [crewDataMap, setCrewDataMap] = useState<Record<string, CrewData>>({});
  const crewKey = caseId && logDate ? `${caseId}|${logDate}` : "";
  const crewData = crewKey ? crewDataMap[crewKey] : undefined;
  const crew = useMemo(
    () => crewPicked ?? (crewData ? Object.keys(crewData.clocked) : []),
    [crewPicked, crewData],
  );
  // 名單裡只上半天的人(2026-12-22);取消勾選的人自然不算
  const [crewHalfPicked, setCrewHalfPicked] = useState<string[]>(initial?.manpowerCrewHalf ?? []);
  const crewHalf = useMemo(() => crewHalfPicked.filter((id) => crew.includes(id)), [crewHalfPicked, crew]);
  // 出工人數:主任沒自己填過就跟著上工名單的人數走;填過之後以他填的為準(下面會提示差幾人)
  const [todayTotalAuto, setTodayTotalAuto] = useState<boolean>(!initial?.manpowerTodayTotal);
  const todayTotal = todayTotalAuto && crew.length > 0 ? String(crew.length) : todayTotalInput;
  const setTodayTotal = (v: string) => {
    setTodayTotalAuto(false);
    setTodayTotalInput(v);
  };
  // 點工:臨時加的人力,只請款不簽約 → 與出工人數各自獨立(不併入 today_total)
  const [dayLabor, setDayLabor] = useState<string>(
    initial?.manpowerDayLabor ? String(initial.manpowerDayLabor) : ""
  );
  const [dayLaborNote, setDayLaborNote] = useState<string>(
    initial?.manpowerDayLaborNote ?? ""
  );
  // 點工區塊預設收合;已經有值(編輯既有日誌)就直接展開
  const [dayLaborOpen, setDayLaborOpen] = useState<boolean>(
    !!initial?.manpowerDayLabor || !!initial?.manpowerDayLaborNote?.trim()
  );
  const [subcontractors, setSubcontractors] = useState<DailyLogSubcontractor[]>(
    initial?.subcontractors ?? []
  );
  const [subVendors, setSubVendors] = useState<SubVendor[]>(initial?.subVendors ?? []);
  const [machines, setMachines] = useState<DailyLogMachine[]>(
    initial?.machines ?? []
  );
  const [picked, setPicked] = useState<PickerValue[]>(initial?.workItems ?? []);
  // 合約外 / 未簽約 在新架構是 picker(同 schema 走 daily_logs.work_items)
  const [pickedExtra, setPickedExtra] = useState<PickerValue[]>(
    initial?.pickedExtra ?? [],
  );
  const [pickedUnsigned, setPickedUnsigned] = useState<PickerValue[]>(
    initial?.pickedUnsigned ?? [],
  );
  // 「新增臨時項」即時加入的 extra/unsigned 工項;case 切換時會重設
  const [extraAdded, setExtraAdded] = useState<PickerItem[]>([]);
  const [unsignedAdded, setUnsignedAdded] = useState<PickerItem[]>([]);
  // 高亮 + 滾動到剛新增的工項(臨時項 / overflow split) — 工地主任視角:
  // 新工項加在 picker 很下面,不知道有沒有成功 / 加在哪裡
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  // 新增臨時項 dialog 控制
  const [tempDialogKind, setTempDialogKind] = useState<"extra" | "unsigned" | null>(null);
  // 主任輸入超過契約量時的 dialog 控制(item 1 of 2026-05-08 業主回饋)
  // overflow:此次想填多少 qty,cap:剩餘可填,mode:absolute / percent
  const [overflowAttempt, setOverflowAttempt] = useState<OverflowAttempt | null>(null);
  const [splittingOverflow, setSplittingOverflow] = useState(false);
  // 舊資料相容用:legacy editor(目前僅 read-only 顯示舊草稿 / 來源日誌的 free-form jsonb,新流程不用)
  const [extras, setExtras] = useState<DailyLogExtraItem[]>(
    initial?.extraItems ?? []
  );
  const [unsigned, setUnsigned] = useState<DailyLogUnsignedItem[]>(
    initial?.unsignedItems ?? []
  );
  const [photos, setPhotos] = useState<LogPhoto[]>(initial?.photos ?? []);
  const [vendorNotices, setVendorNotices] = useState(initial?.vendorNotices ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [mergedReportIds, setMergedReportIds] = useState<string[]>([]);
  // 這份日誌是被退回的 — 按鈕文字、提示、存檔後的去向都跟一般編輯不同
  const isRejected = logStatus === "rejected";

  // 案件資料(工項 / 累計 / 待整合回報)按案件延遲載入 —
  // server 只給一開始選中的那一案,換案時補抓。
  const [caseDataMap, setCaseDataMap] = useState<Record<string, CaseFormData>>(
    caseData ?? {},
  );
  // 進行中的那一案放 ref 不放 state — 只是去重用的旗標,不需要重繪
  const inFlightCaseRef = useRef<string | null>(null);
  // post-submission 編輯儲存前的確認 modal
  const [showPostEditConfirm, setShowPostEditConfirm] = useState(false);
  useBodyScrollLock(showPostEditConfirm);
  useEscToClose(showPostEditConfirm, () => setShowPostEditConfirm(false));
  // 已合併進來的回報快照(含照片) — 用來支援使用者刪掉照片後可以加回來
  const [mergedReportSnapshots, setMergedReportSnapshots] = useState<
    PendingFieldReport[]
  >([]);
  const [selectedReportIds, setSelectedReportIds] = useState<Set<string>>(
    () => new Set()
  );
  // 每筆勾選的回報要把文字併到哪:預設「重要事項」(原行為),也可選「非合約內」/「未簽約」
  const [reportDest, setReportDest] = useState<Map<string, MergeDest>>(
    () => new Map()
  );
  const [uploading, setUploading] = useState(false);
  // 點照片放大檢視用 — 為 null 時不顯示;設成 path 時開啟 lightbox 顯示該張
  const [lightboxPath, setLightboxPath] = useState<string | null>(null);
  // 待整合回報的照片預覽(每則回報自帶照片清單,和上面表單照片的 lightbox 分開)
  const [reportPreview, setReportPreview] = useState<{
    photos: { path: string; caption?: string | null }[];
    path: string;
  } | null>(null);
  const [autosaved, setAutosaved] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [isPending, startTransition] = useTransition();
  const sigRef = useRef<SignatureCanvas>(null);
  // 工地主任 5 點趕填日誌時戴手套畫不出來 — 60min 內套用上次簽名
  const [rememberSig, setRememberSig] = useState(false);
  const [hasStoredSig, setHasStoredSig] = useState(false);
  // 簽名內容在 canvas ref 裡,React 看不到 — 用 onEnd 追蹤「畫過了沒」
  // 給 Section 完成度指示用(清除重簽會歸零)
  const [sigDrawn, setSigDrawn] = useState(false);
  // 隱式 GPS 戳記:已授權才靜默取(未授權不彈視窗、不擋送出)
  const silentLoc = useSilentLocationOnce();
  // 追蹤本次工作階段「在這個表單內上傳」的照片 path,
  // 供使用者按 × 或「取消」時清掉 Storage 內的暫存檔(避免孤兒檔累積)。
  // 不含 initial.photos(那些是已送出記錄、不可亂刪),
  // 也不含從現場回報合併進來的照片(那些是別張表單的 own data)。
  const sessionUploadsRef = useRef<Set<string>>(new Set());

  function clearSig() {
    sigRef.current?.clear();
    setHasStoredSig(false);
    setSigDrawn(false);
  }

  // mount 後嘗試還原 60min 內的快取簽名(canvas ref 還要等下一個 tick)
  useEffect(() => {
    const stored = readRememberedSig(accountId);
    if (!stored) return;
    // 等 SignatureCanvas 渲染後再 setData
    const t = setTimeout(() => {
      try {
        sigRef.current?.fromDataURL(stored.dataUrl);
        setRememberSig(true);
        setHasStoredSig(true);
      } catch {
        // 略過
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  // mount 後:還原 localStorage 草稿 + 補 logDate 預設(今天)
  useEffect(() => {
    const draft = readStoredDraft(draftBaseKey, accountId);
    if (draft) {
      if (draft.caseId !== undefined) setCaseId(draft.caseId);
      if (draft.logDate !== undefined) {
        // 代理人:草稿的日期跑出請假期間(舊草稿)就改回預設日期
        setLogDate(
          proxy && !windowCoversDate(proxy, draft.logDate)
            ? defaultProxyLogDate(proxy, todayLocalDate())
            : draft.logDate,
        );
      }
      if (draft.weather !== undefined) setWeather(draft.weather);
      if (draft.noWork !== undefined) setNoWork(draft.noWork);
      if (draft.noWorkReason !== undefined) setNoWorkReason(draft.noWorkReason);
      if (draft.todayTotal !== undefined) setTodayTotalInput(draft.todayTotal);
      if (draft.todayTotalAuto !== undefined) setTodayTotalAuto(draft.todayTotalAuto);
      if (Array.isArray(draft.crew)) setCrewPicked(draft.crew);
      if (Array.isArray(draft.crewHalf)) setCrewHalfPicked(draft.crewHalf);
      if (draft.dayLabor !== undefined) setDayLabor(draft.dayLabor);
      if (draft.dayLaborNote !== undefined) setDayLaborNote(draft.dayLaborNote);
      // 草稿裡有點工 → 展開,不然還原後看起來像沒填
      if (Number(draft.dayLabor) > 0 || draft.dayLaborNote?.trim()) {
        setDayLaborOpen(true);
      }
      if (draft.subcontractors !== undefined) setSubcontractors(draft.subcontractors);
      if (draft.subVendors !== undefined) setSubVendors(draft.subVendors);
      if (draft.machines !== undefined) setMachines(draft.machines);
      if (draft.picked !== undefined) setPicked(draft.picked);
      if (draft.pickedExtra !== undefined) setPickedExtra(draft.pickedExtra);
      if (draft.pickedUnsigned !== undefined) setPickedUnsigned(draft.pickedUnsigned);
      if (draft.extras !== undefined) setExtras(draft.extras);
      if (draft.unsigned !== undefined) setUnsigned(draft.unsigned);
      if (draft.photos !== undefined) setPhotos(draft.photos);
      if (draft.vendorNotices !== undefined) setVendorNotices(draft.vendorNotices);
      if (draft.notes !== undefined) setNotes(draft.notes);
      if (draft.mergedReportIds !== undefined) setMergedReportIds(draft.mergedReportIds);
      if (draft.mergedReportSnapshots !== undefined)
        setMergedReportSnapshots(draft.mergedReportSnapshots);
      setAutosaved(true);

      // 草稿裡的照片存的是 signed URL(6h 效期):隔天回來已過期,整批重簽;
      // 檔案已被 orphan cron 清掉的(>72h 未送出)從草稿與回報快照移除並提醒,
      // 不然送出(或按快照的「加回來」)會把死路徑寫進 DB。
      // savedAt 距今 < 4h 的草稿 URL 一定還活著(6h 效期),跳過重簽省一趟
      // service-role round-trip — 主任同一天反覆進出表單是最常見情境。
      const draftPhotos = draft.photos ?? [];
      const snapPhotos = (draft.mergedReportSnapshots ?? []).flatMap(
        (s) => s.photos ?? [],
      );
      // original_path(標註前原圖)也要一起重簽 — 重新標註時要載得出來
      const staleUrls = [...draftPhotos, ...snapPhotos]
        .flatMap((p) => [p.path, (p as LogPhoto).original_path])
        .filter((u): u is string => !!u);
      const draftAgeMs =
        typeof draft.savedAt === "number" ? Date.now() - draft.savedAt : Infinity;
      if (staleUrls.length > 0 && draftAgeMs > 4 * 60 * 60 * 1000) {
        void refreshPhotoUrlsAction(staleUrls)
          .then((res) => {
            if (!res.ok) return; // 簽名服務失敗 → 保留原 URL,寧可破圖不誤刪
            const fresh = res.urls;
            const gone = new Set(res.missing);
            const removedCount = staleUrls.filter((u) => gone.has(u)).length;
            if (removedCount > 0) {
              toast.error(
                `草稿裡有 ${removedCount} 張照片放超過三天已被系統清理，請重新上傳`,
              );
            }
            setPhotos((prev) =>
              prev
                .filter((p) => !gone.has(p.path))
                .map((p) => ({
                  ...p,
                  path: fresh[p.path] ?? p.path,
                  ...(p.original_path
                    ? { original_path: fresh[p.original_path] ?? p.original_path }
                    : {}),
                })),
            );
            setMergedReportSnapshots((prev) =>
              prev.map((s) => ({
                ...s,
                // 已刪的也要從快照移除 — 否則會出現在「加回來」清單,
                // 一按又把死路徑塞回 photos
                photos: (s.photos ?? [])
                  .filter((p) => !gone.has(p.path))
                  .map((p) =>
                    fresh[p.path] ? { ...p, path: fresh[p.path] } : p,
                  ),
              })),
            );
          })
          .catch(() => {
            // 離線還原草稿是正常情境 — 靜默保留原 URL
          });
      }
    } else if (!initial?.logDate) {
      // 沒草稿、也沒帶初始值 → logDate 設為今天(台灣時區,不能用 toISOString 的 UTC 日期);
      // 代理人:今天在請假期間內就用今天,請假已過(寬限期補填)就用最後一天
      setLogDate(
        proxy ? defaultProxyLogDate(proxy, todayLocalDate()) : todayLocalDate(),
      );
    }
    setHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // debounce 寫 localStorage(等 hydrated 才開始,避免覆蓋掉 restore 中的 draft)
  useEffect(() => {
    if (!draftKey || !hydrated) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(
          draftKey,
          JSON.stringify({
            caseId, logDate, weather, noWork, noWorkReason,
            todayTotal: todayTotalInput, todayTotalAuto, crew: crewPicked, crewHalf: crewHalfPicked, dayLabor, dayLaborNote,
            subcontractors, subVendors, machines, picked, pickedExtra, pickedUnsigned,
            extras, unsigned,
            photos, vendorNotices, notes,
            mergedReportIds, mergedReportSnapshots,
            savedAt: Date.now(), // 還原時判斷照片 signed URL 是否仍在效期內
          })
        );
        setAutosaved(true);
      } catch {
        // quota exceeded — silently ignore
      }
    }, 600);
    return () => clearTimeout(t);
  }, [
    draftKey, hydrated, caseId, logDate, weather, noWork, noWorkReason,
    todayTotalInput, todayTotalAuto, crewPicked, crewHalfPicked, dayLabor, dayLaborNote,
    subcontractors, subVendors, machines, picked, pickedExtra, pickedUnsigned,
    extras, unsigned, photos,
    vendorNotices, notes, mergedReportIds, mergedReportSnapshots,
  ]);

  const selectedCase = useMemo(
    () => cases.find((c) => c.id === caseId),
    [cases, caseId]
  );

  // 選到還沒載過的案件 → 補抓該案的工項與累計。
  // 已載過的留在 map 裡,來回切換不重打。
  const cd = caseId ? caseDataMap[caseId] : undefined;
  const caseDataLoading = !!caseId && !cd;
  useEffect(() => {
    if (!caseId || caseDataMap[caseId] || inFlightCaseRef.current === caseId) {
      return;
    }
    inFlightCaseRef.current = caseId;
    let cancelled = false;
    (async () => {
      const res = await loadCaseFormDataAction(caseId, logId);
      if (inFlightCaseRef.current === caseId) inFlightCaseRef.current = null;
      if (cancelled) return;
      if (res.ok) {
        setCaseDataMap((m) => ({ ...m, [caseId]: res.data }));
      } else {
        toast.error(res.error || "案件工項載入失敗，請重新整理");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [caseId, caseDataMap, logId]);

  // 今日上工:案件 + 日期換了就補抓人員名單與當天打卡(同一組只抓一次)
  const crewInFlightRef = useRef<string | null>(null);
  const [crewFailed, setCrewFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!crewKey || crewDataMap[crewKey] || crewInFlightRef.current === crewKey) return;
    crewInFlightRef.current = crewKey;
    const [cId, date] = crewKey.split("|");
    let cancelled = false;
    (async () => {
      const res = await loadCrewDataAction(cId, date);
      if (crewInFlightRef.current === crewKey) crewInFlightRef.current = null;
      if (cancelled) return;
      if (res.ok) setCrewDataMap((m) => ({ ...m, [crewKey]: res.data }));
      else setCrewFailed(crewKey);
    })();
    return () => {
      cancelled = true;
    };
  }, [crewKey, crewDataMap]);
  const crewLoading = !!crewKey && !crewData && crewFailed !== crewKey;

  const items = cd?.workItems ?? [];

  // 案件 picker 內的 unsigned PickerItem 列表 = 案件原有 + 本次新增的臨時項
  // 用 useMemo 而非 useEffect 避免 setState-in-effect 的 cascading render
  // 去重必要:server action 成功後 Next.js auto-revalidate 當前 route → server props
  // 已含新項,但 client 的 unsignedAdded state 仍帶同一筆 id → 不去重會雙胞胎
  // (migration-2.16:extra picker 已下架,extraAdded / extraItemsExtra 不再用,但保留 state
  //  以維持 handleOverflow 觸發 createExtraOrUnsignedAction 的相容性 — 也因此 no-op)
  //
  // 業主反饋:未簽約工項的數量本來就只是辦公室初估,現場 +1 不該被擋。
  // 因此在 picker 入口統一把 totalQuantity 設為 null:
  //   - absolute 模式 → 無上限,可一直 +
  //   - percent 模式 → picker 內建仍夾在 1.0 (100%),不受影響
  const unsignedItemsExtra = useMemo(
    () =>
      dedupById([
        ...(cd?.unsignedWorkItems ?? []),
        ...unsignedAdded,
      ]).map((it) => ({ ...it, totalQuantity: null })),
    [cd, unsignedAdded],
  );

  const remainingDays = getRemainingDays(selectedCase?.expectedEnd, logDate);

  // 累計出工人次 = 之前 submitted/approved 日誌的 today_total 加總 + 本日輸入。
  // 編輯模式下 caseData 的累計已排除自己,不會雙倍計算。
  const priorManpower = cd?.priorManpower ?? 0;
  const todayTotalNum = todayTotal ? Number(todayTotal) : 0;
  const accumulatedTotalNum = priorManpower + (Number.isFinite(todayTotalNum) ? todayTotalNum : 0);

  // 點工累計走自己的一條線 — 業主要求與出工人次分開算(點工只請款、不簽合約)
  const priorDayLabor = cd?.priorDayLabor ?? 0;
  const dayLaborNum = dayLabor ? Number(dayLabor) : 0;
  const accumulatedDayLaborNum =
    priorDayLabor + (Number.isFinite(dayLaborNum) ? dayLaborNum : 0);

  // 工別 / 機具 名稱 → 之前累計(目前案件)
  const priorSubMap = cd?.priorSubcontractor;
  const priorMachineMap = cd?.priorMachine;

  // 算「之前 N」+「本日 M」= 累計值。空白 trade 視為 0。
  const accumulatedSubcontractor = (s: DailyLogSubcontractor) => {
    const k = subcontractorKey(s.trade);
    const prior = k ? priorSubMap?.[k] ?? 0 : 0;
    const today =
      typeof s.today === "number" && Number.isFinite(s.today) ? s.today : 0;
    return { prior, today, total: prior + today };
  };
  const accumulatedMachine = (m: DailyLogMachine) => {
    const k = subcontractorKey(m.name);
    const prior = k ? priorMachineMap?.[k] ?? 0 : 0;
    const today =
      typeof m.today === "number" && Number.isFinite(m.today) ? m.today : 0;
    return { prior, today, total: prior + today };
  };

  const subcontractorCols = useMemo<ColumnDef<DailyLogSubcontractor>[]>(
    () => [
      {
        key: "trade",
        label: "工別",
        required: true,
        placeholder: "例：泥作",
        suggestions: COMMON_TRADES,
      },
      { key: "today", label: "本日人數", type: "number", inputMode: "numeric" },
      {
        key: "accumulated",
        label: "累計人數",
        compute: (row) => {
          const k = subcontractorKey(row.trade);
          if (!k) return null;
          return accumulatedSubcontractor(row).total;
        },
        computeHint: (row) => {
          const k = subcontractorKey(row.trade);
          if (!k) return "輸入工別後自動加總";
          const { prior, today } = accumulatedSubcontractor(row);
          return `之前 ${prior} 人次 + 本日 ${today}`;
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [priorSubMap],
  );

  const machineCols = useMemo<ColumnDef<DailyLogMachine>[]>(
    () => [
      {
        key: "name",
        label: "機具名稱",
        required: true,
        placeholder: "例：切割機",
        suggestions: COMMON_MACHINES,
      },
      {
        key: "today",
        label: "本日使用數量",
        type: "number",
        inputMode: "numeric",
      },
      {
        key: "accumulated",
        label: "累計使用數量",
        compute: (row) => {
          const k = subcontractorKey(row.name);
          if (!k) return null;
          return accumulatedMachine(row).total;
        },
        computeHint: (row) => {
          const k = subcontractorKey(row.name);
          if (!k) return "輸入機具名稱後自動加總";
          const { prior, today } = accumulatedMachine(row);
          return `之前 ${prior} + 本日 ${today}`;
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [priorMachineMap],
  );

  // 表報編號需要 案件 + 日期 + 當日序號(NN)
  // 編輯模式直接用後端算好的 currentDaySeq;新建模式用該案的當日份數 +1
  const daySeq = currentDaySeq
    ?? (logDate ? (cd?.dayLogCounts?.[logDate] ?? 0) + 1 : 1);
  const reportNumber =
    selectedCase && logDate
      ? buildReportNumber({
          caseCode: selectedCase.code,
          logDate,
          daySeq,
        })
      : "—（請先選案件）";
  const weekdayLabel = logDate ? getWeekdayLabel(logDate) : "";

  // 切案件時重設工項勾選 + 清掉前一個案的回報勾選與臨時項
  function changeCase(next: string) {
    setCaseId(next);
    setPicked([]);
    setPickedExtra([]);
    setPickedUnsigned([]);
    setExtraAdded([]);
    setUnsignedAdded([]);
    setSelectedReportIds(new Set());
  }

  // 新增臨時項成功後:把新工項加到 picker 列表 + 自動勾選(qty=0 等待輸入)
  function handleTempCreated(kind: "extra" | "unsigned", created: AddTempCreated) {
    const newItem: PickerItem = {
      id: created.id,
      parentId: null,
      depth: 0,
      itemType: "item",
      tenderCode: null,
      name: created.name,
      unit: created.unit,
      totalQuantity: created.quantity,
    };
    const newValue: PickerValue = {
      work_item_id: created.id,
      qty: 0,
      qty_mode: defaultPickerMode(created.unit),
    };
    if (kind === "extra") {
      setExtraAdded((prev) => [...prev, newItem]);
      setPickedExtra((prev) => [...prev, newValue]);
    } else {
      setUnsignedAdded((prev) => [...prev, newItem]);
      setPickedUnsigned((prev) => [...prev, newValue]);
    }
    setHighlightedItemId(created.id);
  }

  // 主任在合約內 picker 輸入超出剩餘量(累計 + 本日 > 契約量)時,開 dialog 詢問是否
  // 把超出部分另建一筆同名「未簽約」工項。dedupe:若已有 modal 開著,忽略後續事件。
  function handleOverflow(attempt: OverflowAttempt) {
    if (overflowAttempt || splittingOverflow) return;
    setOverflowAttempt(attempt);
  }

  // 確認分割:呼叫 server 建一筆 unsigned 工項,把超出量分配到那邊。
  // 原工項已被 picker 自動 cap 在 fillCap,所以這邊只需要建 + 加 picker value。
  async function confirmOverflowSplit() {
    if (!overflowAttempt || !caseId) return;
    const { item, requested, cap, mode } = overflowAttempt;
    const overflow = Math.max(0, requested - cap);
    if (overflow <= 0) {
      setOverflowAttempt(null);
      return;
    }

    setSplittingOverflow(true);
    try {
      // 名稱加「(追加)」後綴 — 跟原工項做識別,辦公室助理事後較容易看懂。
      // 同名重複追加(同案多次超量)時,server 端不擋,各自獨立一筆。
      const newName = `${item.name} （追加）`;
      // 帶過去的 quantity:若原工項是 percent mode,沒有具體單位數量,
      // 預估值帶超出比例(0-1) × 原契約量(若有);否則就帶 overflow 絕對值。
      let estQuantity: number | null = null;
      if (mode === "percent" && item.totalQuantity != null) {
        estQuantity = Number((overflow * item.totalQuantity).toFixed(3));
      } else if (mode === "absolute") {
        estQuantity = overflow;
      }

      const fd = new FormData();
      fd.set("case_id", caseId);
      fd.set("kind", "unsigned");
      fd.set("name", newName);
      fd.set("unit", item.unit ?? "");
      fd.set("quantity", estQuantity != null ? String(estQuantity) : "");
      fd.set("unit_price", "");
      fd.set("brand_note", `自動建立：由「${item.name}」超量轉入，等候辦公室補報價`);
      const { createExtraOrUnsignedAction } = await import(
        "@/app/(app)/cases/[id]/work-items-actions"
      );
      const r = await createExtraOrUnsignedAction(fd);
      if (!r.ok) {
        toast.error("建立追加工項失敗", { description: r.error });
        setOverflowAttempt(null);
        setSplittingOverflow(false);
        return;
      }

      // 新工項放進「未簽約」picker:預設用 absolute mode + 帶上本日超出量。
      // 重要:picker 端 totalQuantity 用 null(無 cap),不然 supervisor 想
      // 再多填一點就會被 fillCap 卡住又跳另一個 overflow dialog。DB 端的
      // quantity 仍存 estQuantity 給辦公室參考用,跟 picker 行為解耦。
      const newItem: PickerItem = {
        id: r.workItemId,
        parentId: null,
        depth: 0,
        itemType: "item",
        tenderCode: null,
        name: newName,
        unit: item.unit,
        totalQuantity: null,
      };
      const newQtyForPicker =
        mode === "percent" && item.totalQuantity != null
          ? Number((overflow * item.totalQuantity).toFixed(3))
          : overflow;
      const newValue: PickerValue = {
        work_item_id: r.workItemId,
        qty: newQtyForPicker,
        qty_mode: "absolute",
      };
      setUnsignedAdded((prev) => [...prev, newItem]);
      setPickedUnsigned((prev) => [...prev, newValue]);
      // 高亮 + 滾動到新工項 — supervisor 視角:新工項加在 picker 很下面,
      // 不知道有沒有加成功
      setHighlightedItemId(r.workItemId);
    } finally {
      setOverflowAttempt(null);
      setSplittingOverflow(false);
    }
  }

  function dismissOverflow() {
    setOverflowAttempt(null);
  }

  // 從已合併進來的現場回報中,挑出「曾被併入但目前不在 photos 裡」的照片;
  // 給使用者一個「加回來」的退路(避免不小心刪掉就再也找不到)
  const missingMergedPhotos = useMemo(() => {
    if (mergedReportSnapshots.length === 0) return [];
    const havePaths = new Set(photos.map((p) => p.path));
    const seen = new Set<string>();
    const out: LogPhoto[] = [];
    for (const r of mergedReportSnapshots) {
      for (const p of r.photos) {
        if (havePaths.has(p.path)) continue;
        if (seen.has(p.path)) continue;
        seen.add(p.path);
        out.push({
          path: p.path,
          caption: p.caption ?? "",
          ...(p.original_path ? { original_path: p.original_path } : {}),
        });
      }
    }
    return out;
  }, [mergedReportSnapshots, photos]);

  // 該案件下未合併過、且使用者本次也還沒勾過合併的回報 — 不分日期全列。
  // (2026-05-08 曾限「與日誌同日」,2026-07-20 業主回饋放寬:主任常要補登
  //  別日的回報照片,改日期太繞。同日排前面,非同日的卡片上有日期標記防誤併。)
  const availableReports = useMemo<PendingFieldReport[]>(() => {
    if (!caseId) return [];
    const list = cd?.pendingReports ?? [];
    const filtered = list.filter((r) => !mergedReportIds.includes(r.id));
    if (!logDate) return filtered;
    // 同日的排前面,其餘維持時間序
    return [
      ...filtered.filter((r) => sameLocalDate(r.createdAt, logDate)),
      ...filtered.filter((r) => !sameLocalDate(r.createdAt, logDate)),
    ];
  }, [caseId, cd, mergedReportIds, logDate]);

  function toggleReportSelection(id: string) {
    setSelectedReportIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const allReportsSelected =
    availableReports.length > 0 &&
    availableReports.every((r) => selectedReportIds.has(r.id));

  function toggleSelectAllReports() {
    setSelectedReportIds(
      allReportsSelected
        ? new Set()
        : new Set(availableReports.map((r) => r.id)),
    );
  }

  function mergeSelectedReports() {
    if (selectedReportIds.size === 0) return;
    const picked = availableReports.filter((r) => selectedReportIds.has(r.id));
    if (picked.length === 0) return;

    function fmtTs(iso: string) {
      return formatTW(iso, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    }

    function buildBlock(r: PendingFieldReport): string {
      const lines = [`【${fmtTs(r.createdAt)} ${r.authorName}】${r.note ?? ""}`.trimEnd()];
      for (const p of r.photos) {
        if (p.caption) lines.push(`  · ${p.caption}`);
      }
      return lines.join("\n");
    }


    // 1. 文字併到「重要事項」(只在 dest='notes' 時);photos-only 文字直接丟
    const noteBlocks: string[] = [];
    for (const r of picked) {
      const dest: MergeDest = reportDest.get(r.id) ?? defaultDestFor(r);
      if (dest === "notes") noteBlocks.push(buildBlock(r));
    }
    if (noteBlocks.length > 0) {
      const joined = noteBlocks.join("\n\n");
      setNotes((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${joined}` : joined));
    }

    // 2. photos: 帶上 caption 一起合併,不重覆 path(共用 storage、不複製)
    //    original_path(回報端有標註過的)也一起帶 — 原圖引用不能斷
    const incoming: LogPhoto[] = picked.flatMap((r) =>
      r.photos.map((p) => ({
        path: p.path,
        caption: p.caption ?? "",
        ...(p.original_path ? { original_path: p.original_path } : {}),
      }))
    );
    if (incoming.length) {
      setPhotos((prev) => {
        const existing = new Set(prev.map((p) => p.path));
        const additions = incoming.filter((p) => !existing.has(p.path));
        return [...prev, ...additions];
      });
    }

    const fromReports = picked.flatMap((r) => r.subs ?? []);
    if (fromReports.length) setSubVendors((prev) => [...prev, ...fromReports].slice(0, MAX_SUB_VENDORS));

    // 3. 紀錄已合併的 report ids,送出時帶到 server action
    setMergedReportIds((prev) => [...prev, ...picked.map((r) => r.id)]);
    setMergedReportSnapshots((prev) => [...prev, ...picked]);
    setSelectedReportIds(new Set());
    setReportDest(new Map());
  }

  function setDestForReport(id: string, dest: MergeDest) {
    setReportDest((prev) => {
      const next = new Map(prev);
      next.set(id, dest);
      return next;
    });
  }

  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  // 失敗的照片留在 list,可以單張重試 — 工地主任視角:
  // 「3/8 成功」訊息消失就找不到哪幾張失敗,被迫整批重來。
  // 改成失敗的標紅卡 + 「重試這張」,不會全部丟掉。
  const [failedUploads, setFailedUploads] = useState<
    { id: string; file: File; error: string }[]
  >([]);

  async function uploadSingleFile(file: File): Promise<
    | { ok: true; path: string }
    | { ok: false; error: string }
  > {
    try {
      const fd = new FormData();
      fd.set("file", file);
      const res = await uploadPhotoAction(fd);
      if (res.ok && res.path) return { ok: true, path: res.path };
      return { ok: false, error: res.ok ? "未取得 path" : res.error };
    } catch (e) {
      return { ok: false, error: (e as Error).message ?? "上傳失敗" };
    }
  }

  async function onUploadPhoto(files: FileList | null) {
    if (!files?.length) return;
    const imageFiles = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!imageFiles.length) return;

    setUploading(true);
    setUploadProgress({ done: 0, total: imageFiles.length });

    // 先壓縮、壓完仍超過上限才跳過 — 以前反過來(超過 8MB 直接跳過,
    // 根本沒進壓縮),2026-08 業主截圖回報後改正
    const preparedFiles: File[] = [];
    for (const r of await Promise.all(imageFiles.map(preparePhotoForUpload))) {
      if (r.ok) {
        preparedFiles.push(r.file);
      } else {
        toast.error(r.error, { description: "已跳過此張" });
        setUploadProgress((p) => ({ ...p, done: p.done + 1 }));
      }
    }
    if (!preparedFiles.length) {
      setUploading(false);
      setUploadProgress({ done: 0, total: 0 });
      return;
    }

    // 並行上傳每張,完成一張就 +1
    const results = await Promise.all(
      preparedFiles.map(async (f) => {
        const res = await uploadSingleFile(f);
        setUploadProgress((p) => ({ ...p, done: p.done + 1 }));
        return { file: f, res };
      })
    );

    const newPaths: string[] = [];
    const newFailed: { id: string; file: File; error: string }[] = [];
    for (const { file, res } of results) {
      if (res.ok) {
        newPaths.push(res.path);
      } else {
        newFailed.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          error: res.error,
        });
      }
    }
    if (newPaths.length) {
      for (const p of newPaths) sessionUploadsRef.current.add(p);
      setPhotos((p) => [
        ...p,
        ...newPaths.map<LogPhoto>((path) => ({ path, caption: "" })),
      ]);
    }
    if (newFailed.length) {
      setFailedUploads((prev) => [...prev, ...newFailed]);
      toast.error(
        newFailed.length > 1
          ? `${newFailed.length} 張照片上傳失敗`
          : "照片上傳失敗",
        { description: "可在下方對該張按「重試這張」" },
      );
    }
    setUploading(false);
    setUploadProgress({ done: 0, total: 0 });
  }

  async function retryFailedUpload(id: string) {
    const entry = failedUploads.find((f) => f.id === id);
    if (!entry) return;
    const res = await uploadSingleFile(entry.file);
    if (res.ok) {
      sessionUploadsRef.current.add(res.path);
      setPhotos((p) => [...p, { path: res.path, caption: "" }]);
      setFailedUploads((prev) => prev.filter((f) => f.id !== id));
      toast.success("這張上傳成功");
    } else {
      setFailedUploads((prev) =>
        prev.map((f) => (f.id === id ? { ...f, error: res.error } : f)),
      );
      toast.error("再次上傳失敗", { description: res.error });
    }
  }

  function removeFailedUpload(id: string) {
    setFailedUploads((prev) => prev.filter((f) => f.id !== id));
  }

  function removePhoto(path: string) {
    setPhotos((arr) => arr.filter((x) => x.path !== path));
    // 只刪本次階段上傳的(initial 或合併進來的不能動)。fire-and-forget,不卡 UI。
    if (sessionUploadsRef.current.has(path)) {
      sessionUploadsRef.current.delete(path);
      void deletePhotoAction(path);
    }
  }

  function setPhotoCaption(path: string, caption: string) {
    setPhotos((arr) =>
      arr.map((p) => (p.path === path ? { ...p, caption } : p))
    );
  }

  // ---- 照片標註:標註另存新檔,original_path 永遠指向未標註的原圖 ----
  const [annotating, setAnnotating] = useState<LogPhoto | null>(null);
  const [annotSaving, setAnnotSaving] = useState(false);

  async function saveAnnotation(blob: Blob) {
    if (!annotating) return;
    setAnnotSaving(true);
    try {
      const fd = new FormData();
      fd.append(
        "file",
        new File([blob], "annotated.jpg", { type: "image/jpeg" }),
      );
      const res = await uploadPhotoAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "標註儲存失敗，請再試一次");
        return;
      }
      sessionUploadsRef.current.add(res.path);
      const oldPath = annotating.path;
      const originalPath = annotating.original_path ?? annotating.path;
      setPhotos((prev) =>
        prev.map((p) =>
          p.path === oldPath
            ? { path: res.path, caption: p.caption, original_path: originalPath }
            : p,
        ),
      );
      // 重新標註:上一版標註檔若是本次表單產生的,直接清掉(原圖不動)
      if (annotating.original_path && sessionUploadsRef.current.has(oldPath)) {
        sessionUploadsRef.current.delete(oldPath);
        void deletePhotoAction(oldPath);
      }
      setAnnotating(null);
      toast.success("標註已儲存，原始照片有保留");
    } finally {
      setAnnotSaving(false);
    }
  }

  function cancel() {
    // 放棄本次表單:把這個工作階段上傳的暫存照片從 Storage 清掉,順便清 localStorage 草稿。
    // 不動 initial.photos(可能是編輯中既有日誌的照片)和合併進來的回報照片(那些有自己的記錄)。
    const toDelete = Array.from(sessionUploadsRef.current);
    sessionUploadsRef.current.clear();
    for (const p of toDelete) void deletePhotoAction(p);
    if (draftKey) {
      try {
        localStorage.removeItem(draftKey);
      } catch {}
    }
    router.push(logId ? links.log(logId) : "/logs");
  }

  function markNoWork() {
    setNoWork(true);
    const pickedCount = picked.length + pickedExtra.length + pickedUnsigned.length;
    if (pickedCount > 0 || todayTotalNum > 0) {
      toast.info(
        "已切成「本日無施工」：勾好的工項與出工人數不會送出（取消無施工會還原）",
      );
    }
  }

  function submit(intent: "draft" | "submit" | "post_edit") {
    if (!caseId) {
      toast.error("請選擇案件");
      return;
    }
    if (proxy && !windowCoversDate(proxy, logDate)) {
      toast.error(
        `代理人只能填主任請假那幾天（${formatDateWindow(proxy)}）的日誌，請改日期`,
      );
      return;
    }
    const totalPicked =
      picked.length + pickedExtra.length + pickedUnsigned.length;
    if (intent === "submit" && totalPicked === 0 && !noWork) {
      toast.error(
        "送出前請至少勾選 1 個工項（合約內 / 合約外 / 未簽約 任一）；今天沒施工請按「本日無施工」",
      );
      return;
    }

    const subsWrong = intent === "draft" || noWork ? null : subVendorsError(subVendors);
    if (subsWrong) {
      toast.error(subsWrong);
      return;
    }

    let signaturePromise: Promise<string | undefined> = Promise.resolve(undefined);
    if (intent === "submit") {
      if (sigRef.current?.isEmpty()) {
        toast.error("送出前請在下方簽名");
        return;
      }
      const dataUrl = sigRef.current?.toDataURL("image/png");
      if (!dataUrl) {
        toast.error("簽名讀取失敗，請重試");
        return;
      }
      // 記住簽名 60 分鐘:工地主任退回後修還能套用、複核也共用
      if (rememberSig) writeRememberedSig(accountId, dataUrl);
      else clearRememberedSig(accountId);
      signaturePromise = (async () => {
        const fd = new FormData();
        fd.set("dataUrl", dataUrl);
        const upload = await uploadSignatureAction(fd);
        if (!upload.ok) throw new Error(upload.error);
        return upload.path;
      })();
    }

    startTransition(async () => {
      let signatureUrl: string | undefined;
      try {
        signatureUrl = await signaturePromise;
      } catch (e) {
        toast.error((e as Error).message);
        return;
      }
      // 把計算出的累計值寫進 row,讓存進 DB / 報表 / PDF 看的都是自動加總
      const subcontractorsToSave = subcontractors.map((s) => ({
        ...s,
        accumulated: accumulatedSubcontractor(s).total,
      }));
      const machinesToSave = machines.map((m) => ({
        ...m,
        accumulated: accumulatedMachine(m).total,
      }));

      // 合約內 + 未簽約 + (歷史 extra 引用) 都進同一個 work_items jsonb
      // (server-side 透過 case_work_items.item_type 判類別)
      // migration-2.16:extra 工項已歸到追加合約,新日誌不會再勾它們,但編輯舊日誌時
      // 用 preservedExtraWorkItems 把舊引用原樣帶回避免進度斷掉。
      const preservedExtraValues: PickerValue[] = (
        initial?.preservedExtraWorkItems ?? []
      ).map((w) => ({
        work_item_id: w.work_item_id,
        qty: w.qty,
        qty_mode: w.qty_mode,
        note: w.note ?? "",
      }));
      const allWorkItems: PickerValue[] = [
        ...picked,
        ...pickedUnsigned,
        ...preservedExtraValues,
      ];

      // 隱式 GPS 戳記只在 submit 時帶(post_edit / draft 都不寫)
      const submitLocation =
        intent === "submit" && silentLoc
          ? { lat: silentLoc.lat, lng: silentLoc.lng, accuracy_m: silentLoc.accuracy_m }
          : null;
      // 本日無施工:工項 / 人數 / 外包一律送空,旗標與原因放 manpower jsonb
      //(不用 migration;server 端會擋「標了無施工卻還帶工項」的矛盾資料)。
      const res = await saveLogAction({
        logId,
        caseId,
        logDate,
        weather: serializeWeather(weather) ?? "",
        manpower: noWork
          ? {
              today_total: 0,
              accumulated_total: priorManpower,
              subcontractors: [],
              machines: [],
              no_work: true,
              no_work_reason: noWorkReason.trim() || undefined,
            }
          : {
              today_total: todayTotal ? Number(todayTotal) : undefined,
              accumulated_total: todayTotal ? accumulatedTotalNum : undefined,
              day_labor: dayLabor ? Number(dayLabor) : undefined,
              day_labor_accumulated: dayLabor ? accumulatedDayLaborNum : undefined,
              day_labor_note: dayLaborNote.trim() || undefined,
              crew: crew.length > 0 ? crew : undefined,
              crew_half: crewHalf.length > 0 ? crewHalf : undefined,
              subcontractors: subcontractorsToSave,
              ...(subVendors.length > 0 ? { sub_vendors: subVendors } : {}),
              machines: machinesToSave,
            },
        workItems: noWork ? [] : allWorkItems,
        extraItems: noWork ? [] : extras,
        unsignedItems: noWork ? [] : unsigned,
        photos,
        vendorNotices,
        notes,
        intent,
        fillSignatureUrl: signatureUrl,
        mergedReportIds,
        submitLocation,
        proxyFor: proxy?.supervisorId ?? null,
      });
      if (!res.ok) {
        toast.error(res.error ?? "儲存失敗");
        return;
      }
      // 清掉本地草稿
      if (draftKey) {
        try {
          localStorage.removeItem(draftKey);
        } catch {}
      }
      const successMsg =
        intent === "submit"
          ? "日誌已送出"
          : intent === "post_edit"
            ? "resubmitted" in res && res.resubmitted
              ? "已重新送出，等辦公室助理審核"
              : "日誌已更新"
            : isRejected
              ? "修改已暫存 — 狀態還是「已退回」，要重新送審請按「送出核定」"
              : "草稿已儲存";
      toast.success(successMsg);
      router.push(links.log(res.logId!));
    });
  }

  return (
    // noValidate + onSubmit preventDefault — 內部所有送出走 onClick handler
    // (draft / submit / post_edit 三個 intent),這層 form 只是給 a11y / iOS
    // 密碼管理器 / 螢幕閱讀器一個正確的「表單」語意上下文。
    // Button 預設已是 type="button",Enter 鍵不會誤觸發第一個按鈕。
    <form
      noValidate
      onSubmit={(e) => e.preventDefault()}
      // 電腦:兩欄。預設每一塊都跨滿,標 half 的小區塊(案件／日期天氣、外包／廠商、重要事項／簽名)左右並排
      className="space-y-4 md:space-y-6 lg:grid lg:grid-flow-row-dense lg:grid-cols-2 lg:gap-6 lg:space-y-0 lg:[&>*]:col-span-2"
    >
      {/* 表頭 — 手機：壓成一張小卡；桌機：完整 grid */}
      <div className="rounded-md border border-border bg-card px-4 py-3 md:hidden">
        <div className="flex items-baseline justify-between gap-2 text-sm">
          <span className="text-xs text-muted-foreground">表報編號</span>
          <span className="font-mono text-sm font-medium text-primary">
            {reportNumber}
          </span>
        </div>
        <div className="mt-1.5 text-sm font-medium text-primary">
          {selectedCase?.name ?? "（先選案件）"}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          <span>{logDate || "—"}{weekdayLabel ? ` ${weekdayLabel}` : ""}</span>
          {selectedCase?.company && <span>· {getCompanyShort(selectedCase.company)}</span>}
          {remainingDays !== null && <span>· 剩餘 {remainingDays} 天</span>}
          <span>· 填表 {currentUserName}</span>
        </div>
      </div>
      {/* 桌機：緊湊 2 行資訊條，不再 8 張卡片佔半個畫面 */}
      <div className="hidden rounded-lg border border-border bg-card px-5 py-4 md:block">
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1.5">
          <HeaderField label="表報編號" value={reportNumber} mono />
          <HeaderField label="日期" value={`${logDate} ${weekdayLabel}`} />
          <HeaderField label="填表" value={currentUserName} />
        </div>
        <div className="mt-2 flex flex-wrap items-baseline gap-x-6 gap-y-1.5">
          <HeaderField
            label="工程"
            value={selectedCase?.name ?? "（先選案件）"}
            highlight
          />
          {selectedCase?.company && (
            <HeaderField label="廠商" value={selectedCase.company} />
          )}
          {selectedCase?.location && (
            <HeaderField label="地點" value={selectedCase.location} />
          )}
          {selectedCase?.expectedEnd && (
            <HeaderField label="預完" value={selectedCase.expectedEnd} />
          )}
          {remainingDays !== null && (
            <HeaderField label="剩餘" value={`${remainingDays} 天`} />
          )}
        </div>
      </div>

      {/* 案件選擇 */}
      <Section half title="案件選擇" done={!!caseId}>
        {cases.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            目前沒有可用案件。請辦公室助理先開案。
          </p>
        ) : (
          <CasePicker
            cases={cases}
            value={caseId}
            onChange={changeCase}
          />
        )}
      </Section>

      {/* 待整合的現場回報 — 選了案件且該案有 pending 回報就出現(不分日期,
          同日排前面;非本日誌日期的卡片帶琥珀色日期標記防誤併) */}
      {caseId && availableReports.length > 0 && (
        <details
          open
          className="rounded-lg border border-border border-l-4 border-l-warning bg-card p-5 md:p-6"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden">
            <h2 className="text-base font-semibold text-primary md:text-lg">
              待整合的現場回報 ({availableReports.length})
            </h2>
            <span className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={(e) => {
                  // 在 summary 裡:擋掉 details 的展開/收合 toggle
                  e.preventDefault();
                  e.stopPropagation();
                  toggleSelectAllReports();
                }}
                className="inline-flex min-h-11 items-center rounded-md px-2 text-xs font-medium text-accent underline underline-offset-2 transition-colors hover:text-accent-hover"
              >
                {allReportsSelected ? "取消全選" : "全選"}
              </button>
              <span className="text-xs text-muted-foreground">點開展開 / 收合</span>
            </span>
          </summary>
          <p className="mt-1 mb-4 text-sm text-muted-foreground">
            勾選後選文字要併到哪一節，再按「合併到此日誌」。照片和說明會一起進照片區，被合併的回報會標為「已併入」不再出現在這。標了日期的是別天的回報，補登時再勾，別併進今天的日誌。
          </p>
          <ul className="space-y-2">
            {availableReports.map((r) => {
              const checked = selectedReportIds.has(r.id);
              const hasText = r.note.trim().length > 0;
              const dest = reportDest.get(r.id) ?? defaultDestFor(r);
              const isOtherDay = !!logDate && !sameLocalDate(r.createdAt, logDate);
              const ts = formatTW(r.createdAt, {
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              });
              return (
                <li key={r.id}>
                  <div
                    className={`rounded-md border bg-white transition-colors ${
                      checked
                        ? "border-accent bg-surface"
                        : "border-border hover:border-accent/40"
                    }`}
                  >
                    <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleReportSelection(r.id)}
                        className="mt-1 size-5 shrink-0 cursor-pointer accent-accent"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          {isOtherDay && (
                            <span className="inline-flex items-center rounded-full border border-warning-line bg-warning-soft px-2 py-0.5 font-medium text-warning-strong">
                              {formatTW(r.createdAt, { month: "numeric", day: "numeric" })} 的回報
                            </span>
                          )}
                          <span>
                            {ts} · {r.authorName}
                            {r.photos.length > 0 && ` · ${r.photos.length} 張照片`}
                          </span>
                        </div>
                        {r.note && (
                          <p className="mt-1 whitespace-pre-line text-sm text-foreground">
                            {r.note}
                          </p>
                        )}
                        {(r.subs ?? []).length > 0 && (
                          <p className="mt-1 break-words text-sm text-muted-foreground">下包廠商：{(r.subs ?? []).map((s) => s.vendor).join("、")}</p>
                        )}
                        {r.photos.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {r.photos.slice(0, 6).map((p, idx) => (
                              <button
                                key={p.path + idx}
                                type="button"
                                title={p.caption || undefined}
                                className="block size-14 cursor-zoom-in overflow-hidden rounded border border-border bg-background"
                                onClick={(e) => {
                                  // 在 checkbox 的 label 裡,擋掉勾選 toggle
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setReportPreview({ photos: r.photos, path: p.path });
                                }}
                                aria-label="放大檢視"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={p.path}
                                  alt=""
                                  loading="lazy"
                                  decoding="async"
                                  className="h-full w-full object-cover"
                                />
                              </button>
                            ))}
                            {r.photos.length > 6 && (
                              <span className="inline-flex size-14 items-center justify-center rounded border border-border bg-white text-xs text-muted-foreground">
                                +{r.photos.length - 6}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </label>
                    {checked && (
                      <div className="border-t border-border/60 bg-surface/60 px-4 py-2">
                        <div
                          role="radiogroup"
                          aria-label="文字併到哪一節"
                          className="flex flex-wrap items-center gap-1.5 text-xs"
                        >
                          <span className="text-warning-strong">文字併到：</span>
                          {MERGE_DEST_OPTIONS.map((opt) => {
                            const disabled = opt.requiresText && !hasText;
                            const active = dest === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                role="radio"
                                aria-checked={active}
                                aria-disabled={disabled || undefined}
                                disabled={disabled}
                                title={disabled ? "此回報無文字，只能合併照片" : undefined}
                                onClick={() => {
                                  if (!disabled) setDestForReport(r.id, opt.value);
                                }}
                                className={`rounded-full border px-2.5 py-1 transition-colors ${
                                  active
                                    ? "border-accent bg-accent text-white"
                                    : disabled
                                      ? "cursor-not-allowed border-divider bg-background text-faint"
                                      : "border-border bg-white text-foreground hover:bg-background"
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="mt-4 flex justify-end">
            <Button
              type="button"
              onClick={mergeSelectedReports}
              disabled={selectedReportIds.size === 0}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              合併到此日誌 ({selectedReportIds.size})
            </Button>
          </div>
        </details>
      )}

      {/* 基本 */}
      <Section half title="日期 / 天氣" done={!!logDate && (!!weather.am || !!weather.pm)}>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="log_date">日期</Label>
            <Input
              id="log_date"
              type="date"
              value={logDate}
              onChange={(e) => setLogDate(e.target.value)}
              min={proxy?.startDate}
              max={proxy?.endDate}
              className="h-12"
            />
            {proxy && (
              <p className="text-sm text-muted-foreground">
                代理期間：{formatDateWindow(proxy)}（只能填這幾天）
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label>天氣（上午 / 下午）</Label>
            <WeatherPicker
              label="上午"
              value={weather.am}
              onChange={(value) => setWeather((prev) => ({ ...prev, am: value }))}
            />
            <WeatherPicker
              label="下午"
              value={weather.pm}
              onChange={(value) => setWeather((prev) => ({ ...prev, pm: value }))}
              copyFromAm={
                weather.am !== undefined && weather.pm !== weather.am
                  ? () => setWeather((prev) => ({ ...prev, pm: prev.am }))
                  : undefined
              }
            />
          </div>
        </div>
      </Section>

      {/* 本日無施工(2026-09 業主要求):下雨 / 放假 / 等材料的日子主任也要送日誌,
          一樣走完整簽核。放在日期天氣之後 — 主任選完「大雨」順手就按得到。
          開啟後 出工 / 一 / 二 / 三 / 四 / 舊資料 這幾區整段收起,只剩照片、重要事項、簽名。 */}
      {noWork ? (
        <section className="rounded-lg border-2 border-primary bg-info-soft p-4 md:p-6">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-primary md:text-lg">
                本日無施工
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                工項、出工人數、外包與機具都會以「無」送出，簽核流程跟平常一樣。照片與重要事項還是可以填。
              </p>
            </div>
            <button
              type="button"
              onClick={() => setNoWork(false)}
              className="min-h-11 shrink-0 rounded-md border border-border bg-white px-3 text-sm text-foreground transition-colors hover:border-accent hover:text-accent"
            >
              取消，今天有施工
            </button>
          </div>
          <div className="mt-4 space-y-2">
            <Label htmlFor="no_work_reason">原因（選填）</Label>
            <div className="flex flex-wrap gap-2">
              {NO_WORK_REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setNoWorkReason(noWorkReason === r ? "" : r)}
                  className={`min-h-[44px] rounded-md border px-4 text-sm transition-colors ${
                    noWorkReason === r
                      ? "border-accent bg-accent text-white"
                      : "border-border bg-white text-foreground hover:bg-surface"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <Input
              id="no_work_reason"
              value={noWorkReason}
              onChange={(e) => setNoWorkReason(e.target.value)}
              placeholder="也可以自己打，例：颱風假、業主場地還沒交"
              className="h-11 bg-white"
            />
          </div>
        </section>
      ) : (
        <section className="rounded-lg border border-border bg-card p-4 md:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-primary md:text-lg">
                今天沒有施工？
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                下雨、放假、等材料都算。按一下就不用勾工項，直接簽名送出，一樣走正常簽核。
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={markNoWork}
              className="min-h-11 w-full border-primary text-primary hover:bg-primary/5 hover:text-primary md:w-auto"
            >
              本日無施工
            </Button>
          </div>
        </section>
      )}

      {!noWork && (
      <>
      <Section title="出工人數" done={todayTotalNum > 0 || dayLaborNum > 0}>
        <div className="space-y-5 lg:grid lg:grid-cols-2 lg:gap-x-10 lg:gap-y-5 lg:space-y-0">
          <div className="space-y-2">
            <Label>今日上工</Label>
            <CrewPicker
              data={crewData}
              loading={crewLoading}
              value={crew}
              onChange={(next) => setCrewPicked(next)}
              half={crewHalf}
              onHalfChange={setCrewHalfPicked}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="today_total">本日出工人數</Label>
            <Input
              id="today_total"
              type="number"
              inputMode="numeric"
              min={0}
              value={todayTotal}
              onChange={(e) => setTodayTotal(e.target.value)}
              placeholder="0"
            />
            {!todayTotalAuto && crew.length > 0 && todayTotalNum !== crew.length && (
              <p className="text-xs text-warning-strong">
                上工名單勾了 {crew.length} 人（不含點工）。
                <button
                  type="button"
                  onClick={() => setTodayTotal(String(crew.length))}
                  className="ml-1 min-h-8 underline underline-offset-4 hover:text-accent"
                >
                  改成 {crew.length}
                </button>
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              累計出工人次：
              <span className="ml-1 font-medium text-primary">{accumulatedTotalNum}</span>
              <span className="ml-2 text-muted-foreground/80">
                （此案件之前 {priorManpower} 人次 + 本日 {todayTotalNum || 0} 人，自動加總）
              </span>
            </p>
          </div>

          {/* 點工 — 臨時加的人力,只請款不簽合約,所以跟上面的出工人數各算各的。
              多數日子沒有叫點工,預設收合(手機上不要多兩格永遠空著的欄位);
              有值時(編輯舊日誌 / 還原草稿)自動展開,免得改到一半找不到。 */}
          <details
            open={dayLaborOpen}
            onToggle={(e) => setDayLaborOpen(e.currentTarget.open)}
            className="rounded-md border border-border bg-surface lg:col-span-2"
          >
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 [&::-webkit-details-marker]:hidden">
              <span className="text-sm font-medium text-primary">
                點工（臨時加的人力）
                {!dayLaborOpen && dayLaborNum > 0 && (
                  <span className="ml-2 rounded-full border border-copper-line bg-white px-2 py-0.5 text-xs font-normal text-accent">
                    {dayLaborNum} 人
                  </span>
                )}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {dayLaborOpen ? "收合" : "今天有叫點工再點開"}
              </span>
            </summary>
            <div className="space-y-2 border-t border-border p-4">
            <Label htmlFor="day_labor">本日點工人數</Label>
            <Input
              id="day_labor"
              type="number"
              inputMode="numeric"
              min={0}
              value={dayLabor}
              onChange={(e) => setDayLabor(e.target.value)}
              placeholder="0"
            />
            <p className="text-xs text-muted-foreground">
              累計點工人次：
              <span className="ml-1 font-medium text-primary">{accumulatedDayLaborNum}</span>
              <span className="ml-2 text-muted-foreground/80">
                （此案件之前 {priorDayLabor} 人次 + 本日 {dayLaborNum || 0} 人）
              </span>
            </p>
            <div className="pt-1">
              <Label htmlFor="day_labor_note" className="text-sm">
                點工做什麼
              </Label>
              <Textarea
                id="day_labor_note"
                rows={2}
                className="mt-1.5 bg-white"
                value={dayLaborNote}
                onChange={(e) => setDayLaborNote(e.target.value)}
                placeholder="例：叫 2 個點工幫忙清運三樓拆除廢料"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              點工是臨時找來的人力，只請款、不簽合約，所以跟上面的出工人數分開算。寫清楚做什麼，辦公室才好請款。
            </p>
            </div>
          </details>
        </div>
      </Section>

      <Section
        title="一、依施工計畫書執行按圖施工概況"
        hint="依照表單主體填寫施工項目、當日完成數量與累計進度"
        count={picked.length}
      >
        {!caseId ? (
          <p className="text-sm text-muted-foreground">先選案件才能勾工項</p>
        ) : caseDataLoading ? (
          <p className="text-sm text-muted-foreground">正在載入這個案件的工項…</p>
        ) : (
          <WorkItemsPicker
            items={items}
            value={picked}
            onChange={setPicked}
            aggregates={cd?.aggregates}
            onOverflow={handleOverflow}
            highlightItemId={highlightedItemId}
            onHighlightConsumed={() => setHighlightedItemId(null)}
          />
        )}
      </Section>

      <Section
        half
        title="二、外包人員及機具管理"
        hint="工別和機具分開記"
        count={
          subcontractors.filter((s) => s.trade?.trim()).length +
          subVendors.length +
          machines.filter((m) => m.name?.trim()).length
        }
      >
        <div className="space-y-5">
          <ExtraItemsEditor<DailyLogSubcontractor>
            rows={subcontractors}
            onChange={setSubcontractors}
            empty={EMPTY_SUBCONTRACTOR}
            columns={subcontractorCols}
            addLabel="+ 新增工別"
            emptyHint="今天沒有外包工別就先留空"
          />
          <SubVendorFields value={subVendors} onChange={setSubVendors} />
          <ExtraItemsEditor<DailyLogMachine>
            rows={machines}
            onChange={setMachines}
            empty={EMPTY_MACHINE}
            columns={machineCols}
            addLabel="+ 新增機具"
            emptyHint="今天沒有機具使用就先留空"
          />
        </div>
      </Section>

      <Section half title="三、通知協力廠商辦理事項" done={vendorNotices.trim().length > 0}>
        <Textarea
          rows={3}
          value={vendorNotices}
          onChange={(e) => setVendorNotices(e.target.value)}
          placeholder="例：通知水電廠商明日上午進場、補齊材料…"
        />
      </Section>

      {/* 四、未簽約（unsigned） — picker + 新增臨時項；報價由辦公室之後打包成追加合約。
          (migration-2.16：原本第四節「合約外」改由辦公室助理在案件總覽以「追加合約」管理，
           不再出現在主任的日誌 picker。） */}
      <Section
        title="四、未簽約施工內容"
        hint="尚未報價/打包成追加合約，但現場有施工。報價由辦公室助理事後補，可一次選多筆建立追加合約。"
        count={pickedUnsigned.length}
      >
        {!caseId ? (
          <p className="text-sm text-muted-foreground">先選案件才能勾未簽約項目</p>
        ) : caseDataLoading ? (
          <p className="text-sm text-muted-foreground">正在載入這個案件的未簽約項目…</p>
        ) : (
          <div className="space-y-3">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setTempDialogKind("unsigned")}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-white px-3 py-1.5 text-xs text-foreground transition-colors hover:border-accent hover:text-accent"
              >
                <Plus className="size-3.5" /> 新增未簽約項目
              </button>
            </div>
            {unsignedItemsExtra.length === 0 ? (
              <p className="rounded-md border border-dashed border-border bg-surface px-4 py-6 text-center text-sm text-muted-foreground">
                此案件目前沒有未簽約項目。現場臨時施工時點上方「新增未簽約項目」即時建立。
              </p>
            ) : (
              <WorkItemsPicker
                items={unsignedItemsExtra}
                value={pickedUnsigned}
                onChange={setPickedUnsigned}
                aggregates={cd?.aggregates}
                highlightItemId={highlightedItemId}
                onHighlightConsumed={() => setHighlightedItemId(null)}
              />
            )}
          </div>
        )}
      </Section>

      {tempDialogKind && caseId && (
        <AddTempWorkItemDialog
          open={!!tempDialogKind}
          onClose={() => setTempDialogKind(null)}
          caseId={caseId}
          kind={tempDialogKind}
          onCreated={(item) => handleTempCreated(tempDialogKind, item)}
        />
      )}

      {/* 主任輸入超過契約量時的引導 dialog —
          確認後自動建一筆同名「未簽約」工項並把超出量帶過去，讓報價流程接手。 */}
      {overflowAttempt && (
        <OverflowSplitDialog
          attempt={overflowAttempt}
          isPending={splittingOverflow}
          onConfirm={confirmOverflowSplit}
          onCancel={dismissOverflow}
        />
      )}

      {/* 舊資料相容：legacy jsonb editor — 只在編輯既有日誌且帶有舊資料時才顯示 */}
      {(extras.length > 0 || unsigned.length > 0) && (
        <Section
          title="合約外／未簽約（舊格式）"
          hint="以前填的內容，留著給你對照。新的項目請填在「未簽約施工內容」。"
        >
          {extras.length > 0 && (
            <div className="mb-4">
              <div className="mb-1 text-sm font-medium text-muted-foreground">
                合約外（舊）
              </div>
              <ExtraItemsEditor<DailyLogExtraItem>
                rows={extras}
                onChange={setExtras}
                empty={EMPTY_EXTRA}
                columns={EXTRA_COLS}
                addLabel="+ 新增合約外項目（舊格式）"
                emptyHint=""
              />
            </div>
          )}
          {unsigned.length > 0 && (
            <div>
              <div className="mb-1 text-sm font-medium text-muted-foreground">
                未簽約（舊）
              </div>
              <ExtraItemsEditor<DailyLogUnsignedItem>
                rows={unsigned}
                onChange={setUnsigned}
                empty={EMPTY_UNSIGNED}
                columns={UNSIGNED_COLS}
                addLabel="+ 新增未簽約項目（舊格式）"
                emptyHint=""
              />
            </div>
          )}
        </Section>
      )}
      </>
      )}

      <Section title="照片區" count={photos.length}>
        {/* 不加 capture:主任多半白天拍照、傍晚坐下來從相簿選;
            系統選單本來就有「拍照」選項,加了反而鎖死只能開相機且不能多選 */}
        <input
          type="file"
          accept="image/*"
          multiple
          onChange={(e) => onUploadPhoto(e.target.files)}
          disabled={uploading}
          className="block w-full rounded-md border border-border bg-white p-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-primary file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-primary-foreground hover:file:bg-primary/90"
        />
        <p className="mt-2 text-xs text-muted-foreground">
          手機照片會先在瀏覽器自動壓縮，再上傳到系統，減少現場等待時間。
        </p>
        {uploading && uploadProgress.total > 0 && (
          <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <span>
              上傳中… {uploadProgress.done}/{uploadProgress.total}
            </span>
            <div className="h-1.5 w-32 overflow-hidden rounded-full bg-border">
              <div
                className="h-full bg-accent transition-all"
                style={{
                  width: `${(uploadProgress.done / uploadProgress.total) * 100}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* 失敗的照片留在這裡 — 工地主任現場訊號不穩，讓他可以針對單張重試
            （avoids 整批失敗就全部重來）。重試成功會自動移到下方成功 list。 */}
        {failedUploads.length > 0 && (
          <div className="mt-3 rounded-md border border-border border-l-4 border-l-destructive bg-card p-3">
            <div className="mb-2 text-xs font-medium text-destructive">
              {failedUploads.length} 張照片上傳失敗 — 可單張重試
            </div>
            <ul className="space-y-2">
              {failedUploads.map((f) => (
                <li
                  key={f.id}
                  className="flex items-center justify-between gap-2 rounded-md bg-white px-3 py-2 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground">
                      {f.file.name}
                    </div>
                    <div className="truncate text-xs text-destructive">
                      {f.error}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => retryFailedUpload(f.id)}
                    disabled={uploading}
                    className="inline-flex h-9 shrink-0 items-center rounded-md border border-danger-line bg-white px-3 text-xs font-medium text-destructive hover:bg-danger-soft disabled:opacity-50"
                  >
                    重試這張
                  </button>
                  <button
                    type="button"
                    onClick={() => removeFailedUpload(f.id)}
                    className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-danger-soft hover:text-destructive"
                    aria-label="放棄這張"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {photos.length > 0 && (
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-4">
            {photos.map((p) => (
              <div
                key={p.path}
                className="overflow-hidden rounded-md border border-border bg-white"
              >
                {/* 手機：固定 160px 高、object-contain 不裁切（跟現場回報一樣） */}
                {/* 桌機：維持 1:1 grid 整齊感，object-cover 填滿 */}
                <div className="relative h-40 bg-background md:aspect-square md:h-auto">
                  <button
                    type="button"
                    onClick={() => setLightboxPath(p.path)}
                    className="block h-full w-full cursor-zoom-in"
                    aria-label="放大檢視"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={p.path}
                      alt={p.caption || ""}
                      className="block h-full w-full object-contain md:object-cover"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => removePhoto(p.path)}
                    className="absolute right-1.5 top-1.5 inline-flex size-10 items-center justify-center rounded-full bg-black/70 text-xl text-white shadow-md hover:bg-black/85 active:bg-black"
                    aria-label="刪除"
                  >
                    ×
                  </button>
                  <button
                    type="button"
                    onClick={() => setAnnotating(p)}
                    className="absolute bottom-1.5 right-1.5 inline-flex min-h-10 items-center gap-1 rounded-full bg-black/70 px-3 text-sm text-white shadow-md hover:bg-black/85 active:bg-black"
                  >
                    <Pencil className="size-3.5" />
                    {p.original_path ? "重新標註" : "標註"}
                  </button>
                </div>
                <input
                  type="text"
                  value={p.caption}
                  onChange={(e) => setPhotoCaption(p.path, e.target.value)}
                  placeholder="說明（選填，例：三樓鋼樑焊接）"
                  className="block w-full border-t border-divider bg-white px-2 py-2 text-base outline-none placeholder:text-muted-foreground focus-visible:bg-surface"
                />
              </div>
            ))}
          </div>
        )}

        {/* 從合併進來的現場回報但被刪掉的照片 — 給「不小心刪掉、想加回來」的退路 */}
        {missingMergedPhotos.length > 0 && (
          <div className="mt-4 rounded-md border border-dashed border-border bg-surface p-3">
            <div className="mb-2 text-xs text-muted-foreground">
              從合併進來的現場回報移除過的照片 ({missingMergedPhotos.length}) — 不小心刪掉的可以再加回來
            </div>
            <ul className="grid grid-cols-2 gap-2 md:grid-cols-4">
              {missingMergedPhotos.map((p) => (
                <li
                  key={p.path}
                  className="overflow-hidden rounded-md border border-copper-line bg-white"
                >
                  <div className="relative h-24 bg-background">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={p.path}
                      alt={p.caption}
                      className="h-full w-full object-cover opacity-70"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setPhotos((prev) => [
                        ...prev,
                        {
                          path: p.path,
                          caption: p.caption,
                          ...(p.original_path
                            ? { original_path: p.original_path }
                            : {}),
                        },
                      ])
                    }
                    className="block w-full border-t border-divider bg-white px-2 py-1.5 text-xs font-medium text-accent hover:bg-surface"
                  >
                    + 加回來
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>

      <Section half={editMode === "classic"} title="五、重要事項紀錄" done={notes.trim().length > 0}>
        <Textarea
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="例：下午下大雨停工 / 客戶要求改…"
        />
      </Section>

      {editMode === "classic" && (
        <Section
          half
          title="填表人簽名"
          hint={`填表人：${currentUserName}。送出核定前請在下方手寫簽名；只儲存草稿可不簽。`}
          done={sigDrawn || hasStoredSig}
        >
          <div
            className="rounded-md border border-border bg-white"
            style={{ touchAction: "none" }}
          >
            <SignatureCanvas
              ref={sigRef}
              penColor={BRAND.navy}
              minWidth={2}
              maxWidth={4}
              onEnd={() => setSigDrawn(true)}
              // 手機鍵盤彈出/網址列收合都算 window resize,預設會整張清空簽名
              clearOnResize={false}
              canvasProps={{
                className: "w-full",
                style: {
                  width: "100%",
                  height: "clamp(180px, 28vh, 260px)",
                  touchAction: "none",
                },
              }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between">
            <label className="inline-flex items-center gap-2 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={rememberSig}
                onChange={(e) => setRememberSig(e.target.checked)}
                className="size-4 cursor-pointer accent-primary"
              />
              <span>
                記住簽名（60 分鐘內）
                {hasStoredSig && (
                  <span className="ml-1 text-xs text-success">
                    ✓ 已套用上次
                  </span>
                )}
              </span>
            </label>
            <button
              type="button"
              onClick={clearSig}
              className="inline-flex min-h-11 items-center rounded-md px-3 text-sm text-muted-foreground hover:bg-background hover:text-accent"
            >
              清除重簽
            </button>
          </div>
        </Section>
      )}

      {!logId && autosaved && (
        <p className="text-center text-xs text-muted-foreground">
          ✓ 已自動暫存到此瀏覽器，下次回來會還原
        </p>
      )}

      <NextStepHint tone="info">
        {editMode === "post-submission"
          ? isRejected
            ? "這份日誌被退回了。存檔會直接把它送回辦公室助理重新審核，並記錄一筆編輯軌跡（誰、何時、改了哪些欄位），不需要重新簽名。"
            : "這份日誌已送出。這次的編輯會記錄一筆軌跡（誰、何時、改了哪些欄位）。若內容有變，流程會自動退回到辦公室助理階段重新審核，不需要重新簽名。"
          : isRejected
            ? "改完請按「送出核定」重新送審，記得在上面重新簽名。「暫存修改」只是先存起來，狀態還是「已退回」，沒有人會收到。"
            : "「儲存草稿」可以晚點再回來填，只有你看得到。「送出核定」會送去簽核，送出後若要改要等被退回或請主管退回。"}
      </NextStepHint>

      {/* 動作 — 手機 sticky 緊貼底部 tab bar 上緣；桌機自然落地 */}
      <div
        className="sticky -mx-4 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background px-4 py-4 md:static md:bottom-auto md:mx-0 md:rounded-md md:border md:bg-card md:px-5"
        style={{ bottom: "calc(67px + env(safe-area-inset-bottom))" }}
      >
        <Button
          variant="ghost"
          type="button"
          onClick={cancel}
          disabled={isPending || uploading}
        >
          取消
        </Button>
        <div className="flex flex-wrap gap-3">
          {editMode === "classic" ? (
            <>
              <Button
                variant="outline"
                type="button"
                onClick={() => submit("draft")}
                disabled={isPending || uploading}
                className="border-border"
              >
                {isPending ? "儲存中…" : isRejected ? "暫存修改" : "儲存草稿"}
              </Button>
              <Button
                type="button"
                onClick={() => submit("submit")}
                disabled={isPending || uploading}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {isPending ? "送出中…" : "送出核定"}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              onClick={() => setShowPostEditConfirm(true)}
              disabled={isPending || uploading}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {isPending
                ? "儲存中…"
                : isRejected
                  ? "存檔並重新送出"
                  : "儲存編輯"}
            </Button>
          )}
        </div>
      </div>

      <PhotoLightbox
        photos={photos}
        path={lightboxPath}
        onChange={setLightboxPath}
      />

      {/* 待整合回報的照片 lightbox — 開著時 photos 換成該則回報的清單 */}
      <PhotoLightbox
        photos={reportPreview?.photos ?? []}
        path={reportPreview?.path ?? null}
        onChange={(next) =>
          setReportPreview((prev) =>
            next && prev ? { ...prev, path: next } : null,
          )
        }
      />

      {/* 照片標註 — 永遠從原圖(original_path ?? path)畫起,存檔另存新圖 */}
      {annotating && (
        <PhotoAnnotator
          src={annotating.original_path ?? annotating.path}
          onSave={(blob) => void saveAnnotation(blob)}
          onCancel={() => setAnnotating(null)}
          saving={annotSaving}
        />
      )}

      {showPostEditConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setShowPostEditConfirm(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="post-edit-confirm-title"
        >
          <div
            className="w-full max-w-md rounded-lg border border-border bg-card shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="border-b border-border px-5 py-3">
              <h2
                id="post-edit-confirm-title"
                className="text-base font-semibold text-primary"
              >
                {isRejected ? "確認重新送出" : "確認儲存編輯"}
              </h2>
            </div>
            <div className="px-5 py-4 text-sm leading-relaxed text-foreground">
              {isRejected
                ? "這份日誌之前被退回。存檔後會直接送回辦公室助理重新審核，通過後再交給核定人。是否送出？"
                : "日誌已在簽核流程中。儲存後若內容有變，流程會自動退回到辦公室助理階段，由助理重新審核再交給核定人。是否仍要儲存？"}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowPostEditConfirm(false)}
                className="border-border"
              >
                取消
              </Button>
              <Button
                type="button"
                onClick={() => {
                  setShowPostEditConfirm(false);
                  submit("post_edit");
                }}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {isRejected ? "送出" : "仍要儲存"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </form>
  );
}

function CasePicker({
  cases,
  value,
  onChange,
}: {
  cases: CaseOption[];
  value: string;
  onChange: (next: string) => void;
}) {
  const [query, setQuery] = useState("");
  const selected = cases.find((c) => c.id === value);

  // 案件多時自動啟用搜尋(>= 6 才顯示搜尋框,免得 3-4 個案件還要先輸入)
  const showSearch = cases.length >= 6;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cases;
    return cases.filter((c) => {
      const haystack = `${c.code ?? ""} ${c.name} ${c.company} ${c.location ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [cases, query]);

  // 選中後預設收起列表,只顯示已選 + 「換一個」按鈕,省畫面
  const [browseOpen, setBrowseOpen] = useState(!value);
  useEffect(() => {
    // 切換 value 時:選新的就收起來,清掉就展開
    setBrowseOpen(!value);
  }, [value]);

  // 點某一列(換 / 不換 都算選定動作)→ 收起列表;只在實際換案時才呼叫 onChange
  // (避免不換的情況也觸發 changeCase 把已勾的工項重設掉)
  function handlePick(id: string) {
    if (id !== value) onChange(id);
    setBrowseOpen(false);
  }

  return (
    <div className="space-y-2">
      {selected && !browseOpen ? (
        <div className="flex items-center gap-3 rounded-md border border-accent bg-surface px-3 py-2.5">
          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border-2 border-accent bg-white">
            <span className="size-2.5 rounded-full bg-accent" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="font-mono text-xs text-muted-foreground">
                {selected.code ?? "未編號"}
              </span>
              <span className="break-words text-sm font-semibold text-primary md:text-base">
                {selected.name}
              </span>
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              {selected.workItemCount} 個工項可填
            </div>
          </div>
          <button
            type="button"
            onClick={() => setBrowseOpen(true)}
            className="inline-flex min-h-11 shrink-0 items-center rounded-md px-3 text-sm text-accent hover:bg-background hover:underline"
          >
            換一個
          </button>
        </div>
      ) : (
        <>
          {showSearch && (
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`搜尋案件編號或名稱（共 ${cases.length} 個）`}
              className="h-11 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
            />
          )}
          <div className="max-h-[60vh] divide-y lg:max-h-80 divide-divider overflow-y-auto rounded-md border border-border bg-white">
            {filtered.length === 0 ? (
              <p className="px-3 py-4 text-center text-sm text-muted-foreground">
                找不到符合「{query}」的案件
              </p>
            ) : (
              filtered.map((c) => (
                <label
                  key={c.id}
                  onClick={(e) => {
                    e.preventDefault();
                    handlePick(c.id);
                  }}
                  className={`flex cursor-pointer items-center gap-2.5 px-3 py-2 transition-colors ${
                    value === c.id
                      ? "bg-surface"
                      : "hover:bg-background"
                  }`}
                >
                  <input
                    type="radio"
                    name="case"
                    checked={value === c.id}
                    readOnly
                    tabIndex={-1}
                    className="size-4 shrink-0 cursor-pointer accent-accent"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {c.code ?? "未編號"}
                      </span>
                      <span className="break-words text-sm font-medium text-primary">
                        {c.name}
                      </span>
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {c.recent && <span className="text-accent">最近寫過・</span>}
                      {c.workItemCount} 個工項可填
                    </div>
                  </div>
                </label>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Section({
  title,
  hint,
  done,
  count,
  half = false,
  children,
}: {
  title: string;
  hint?: string;
  /** 電腦版只佔半欄(跟旁邊那塊並排);手機一律整欄 */
  half?: boolean;
  /** 完成度指示:count > 0 顯示數量 chip;否則 done=true 顯示綠勾、
   *  done=false 顯示灰字「未填」;兩者皆未傳(undefined)則不顯示 */
  done?: boolean;
  count?: number;
  children: React.ReactNode;
}) {
  // 主任捲動長表單時,標題右側一眼看出「這區填了沒」
  const filled = done === true || (count !== undefined && count > 0);
  const showEmpty = !filled && (done !== undefined || count !== undefined);
  return (
    <section
      className={`min-w-0 rounded-lg border border-border bg-card p-4 md:p-6 ${half ? "lg:col-span-1!" : ""}`}
    >
      <div className="mb-1 flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-primary md:text-lg">{title}</h2>
        <span className="flex shrink-0 items-center gap-1.5">
          {count !== undefined && count > 0 && (
            <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-accent/12 px-2 text-xs font-semibold text-accent">
              {count}
            </span>
          )}
          {filled && (
            <CheckCircle2 className="size-5 text-success-strong" aria-label="已填" />
          )}
          {showEmpty && <span className="text-xs text-faint">未填</span>}
        </span>
      </div>
      {hint && <p className="mb-3 text-sm text-muted-foreground md:mb-4">{hint}</p>}
      {!hint && <div className="mb-3 md:mb-4" />}
      {children}
    </section>
  );
}

const EMPTY_EXTRA: DailyLogExtraItem = { name: "" };
const EMPTY_UNSIGNED: DailyLogUnsignedItem = { name: "" };

// 工地主任 5 點趕填日誌時最痛的點 — 工別 / 機具還是純打字。
// 列出最常見的選項,點一下就填入(仍可手打 fallback)。
// 依台灣中部住宅裝修工程實務排序(常用在前):
const COMMON_TRADES = [
  "拆除", "泥作", "水電", "木作", "油漆",
  "防水", "鐵件", "玻璃", "鋁窗", "清潔",
];
const COMMON_MACHINES = [
  "切割機", "電鑽", "鷹架", "推車", "抽水機",
  "吊車", "小山貓", "挖土機", "發電機",
];

// 跟 work-items-picker 內 PERCENT_DEFAULT_UNITS 一致;新增臨時項時用同一套規則
const PERCENT_DEFAULT_UNITS = new Set([
  "組", "式", "套", "個", "處", "批", "戶", "棟",
  "件", "台", "部", "項", "座", "間",
]);
function defaultPickerMode(unit: string | null): "absolute" | "percent" {
  if (!unit) return "absolute";
  return PERCENT_DEFAULT_UNITS.has(unit.trim()) ? "percent" : "absolute";
}

/** 以 id 為 key 去重,保留先出現的(server props 優先,client local state 次之) */
function dedupById<T extends { id: string }>(arr: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of arr) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

type StoredDraft = {
  caseId?: string;
  logDate?: string;
  weather?: DailyWeather;
  noWork?: boolean;
  noWorkReason?: string;
  todayTotal?: string;
  todayTotalAuto?: boolean;
  crew?: string[] | null;
  crewHalf?: string[];
  dayLabor?: string;
  dayLaborNote?: string;
  subcontractors?: DailyLogSubcontractor[];
  subVendors?: SubVendor[];
  machines?: DailyLogMachine[];
  picked?: PickerValue[];
  pickedExtra?: PickerValue[];
  pickedUnsigned?: PickerValue[];
  extras?: DailyLogExtraItem[];
  unsigned?: DailyLogUnsignedItem[];
  photos?: LogPhoto[];
  vendorNotices?: string;
  notes?: string;
  mergedReportIds?: string[];
  mergedReportSnapshots?: PendingFieldReport[];
  savedAt?: number;
};

function readStoredDraft(
  baseKey: string | null,
  accountId: string,
): StoredDraft | null {
  if (!baseKey || typeof window === "undefined") return null;
  try {
    const raw = readAccountDraft(window.localStorage, baseKey, accountId);
    if (!raw) return null;
    return JSON.parse(raw) as StoredDraft;
  } catch {
    return null;
  }
}

function InfoCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border bg-white px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-sm font-medium text-primary">{value}</div>
    </div>
  );
}

function HeaderField({
  label,
  value,
  mono,
  highlight,
}: {
  label: string;
  value: string;
  mono?: boolean;
  highlight?: boolean;
}) {
  return (
    <span className="inline-flex items-baseline gap-1.5 text-sm">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span
        className={
          (mono ? "font-mono " : "") +
          (highlight
            ? "text-base font-semibold text-primary"
            : "font-medium text-primary")
        }
      >
        {value}
      </span>
    </span>
  );
}

function WeatherPicker({
  label,
  value,
  onChange,
  copyFromAm,
}: {
  label: string;
  value: DailyWeather["am"] | undefined;
  onChange: (value: DailyWeather["am"] | undefined) => void;
  /** 提供時顯示「同上午」快速鍵 — 點一下把 PM 設成跟 AM 同值 */
  copyFromAm?: () => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-muted-foreground">{label}</span>
        {copyFromAm && (
          <button
            type="button"
            onClick={copyFromAm}
            className="text-xs text-accent hover:underline"
          >
            同上午
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {WEATHER_OPTIONS.map((w) => (
          <button
            key={w}
            type="button"
            onClick={() => onChange(value === w ? undefined : w)}
            className={`min-h-[44px] rounded-md border px-4 text-sm transition-colors ${
              value === w
                ? "border-accent bg-accent text-white"
                : "border-border bg-white text-foreground hover:bg-surface"
            }`}
          >
            {w}
          </button>
        ))}
      </div>
    </div>
  );
}

const EXTRA_COLS: ColumnDef<DailyLogExtraItem>[] = [
  { key: "name", label: "施工項目", required: true, placeholder: "例：浴室牆面打除" },
  { key: "unit", label: "單位", placeholder: "例：㎡ / 式" },
  { key: "qty", label: "數量", type: "number" },
  { key: "headcount", label: "人數", type: "number", inputMode: "numeric" },
  { key: "location", label: "位置", placeholder: "例：1F 廁所" },
  { key: "requested_by", label: "甲方交辦人員", placeholder: "例：王主任" },
  { key: "reason", label: "事由", placeholder: "例：屋主臨時要求改格局" },
];

const UNSIGNED_COLS: ColumnDef<DailyLogUnsignedItem>[] = [
  { key: "name", label: "施工項目", required: true, placeholder: "例：配電盤升級" },
  { key: "unit", label: "單位" },
  { key: "qty", label: "數量", type: "number" },
  { key: "headcount", label: "人數", type: "number", inputMode: "numeric" },
  {
    key: "category",
    label: "類別",
    type: "select",
    options: ["點工", "變更追加"],
  },
  { key: "quote_amount", label: "報價金額（元）", type: "number" },
  { key: "reason", label: "尚未追加 / 報價事由", placeholder: "例：等業主決定材質" },
];

const EMPTY_SUBCONTRACTOR: DailyLogSubcontractor = { trade: "" };
const EMPTY_MACHINE: DailyLogMachine = { name: "" };

/**
 * 主任在合約內 picker 試圖填超過契約量時的引導 dialog。
 * 視覺強調「超出量」+「將去向」,確認後由父元件 server action 建一筆同名「未簽約」工項。
 */
function OverflowSplitDialog({
  attempt,
  isPending,
  onConfirm,
  onCancel,
}: {
  attempt: OverflowAttempt;
  isPending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { item, requested, cap, mode } = attempt;
  useBodyScrollLock(true);
  useEscToClose(true, onCancel, !isPending);
  const overflow = Math.max(0, requested - cap);
  const fmt = (n: number) =>
    mode === "percent" ? `${Math.round(n * 100)}%` : `${n}${item.unit ?? ""}`;
  const overflowLabel = fmt(overflow);
  const capLabel = fmt(cap);

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4"
    >
      <div className="w-full max-w-md rounded-lg border border-accent/40 bg-card shadow-lg">
        <div className="border-b border-border bg-surface px-5 py-3">
          <h3 className="text-lg font-semibold text-primary">超出契約量</h3>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {item.name}
          </p>
        </div>
        <div className="space-y-3 px-5 py-4 text-sm leading-relaxed text-foreground">
          <div className="flex items-baseline justify-between gap-3 rounded-md border border-border bg-white px-3 py-2">
            <span className="text-xs text-muted-foreground">剩餘可填</span>
            <span className="font-medium tabular-nums">{capLabel}</span>
          </div>
          <div className="flex items-baseline justify-between gap-3 rounded-md border border-border border-l-4 border-l-destructive bg-card px-3 py-2">
            <span className="text-xs text-destructive">超出</span>
            <span className="font-semibold tabular-nums text-destructive">
              {overflowLabel}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            建立追加工項 = 超出量自動寫到一筆「{item.name} （追加）」，辦公室之後補報價。
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={isPending}
            className="inline-flex items-center rounded-md border border-border bg-white px-3 py-1.5 text-sm transition-colors hover:border-accent disabled:opacity-50"
          >
            手滑了，只填 {capLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isPending}
            className="inline-flex items-center rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {isPending ? "建立中…" : "建立追加工項"}
          </button>
        </div>
      </div>
    </div>
  );
}
