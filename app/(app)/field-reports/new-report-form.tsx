"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CasePicker, type CasePickerOption } from "@/components/case-picker";
import { PhotoLightbox } from "@/components/photo-lightbox";
import { PhotoAnnotator } from "@/components/photo-annotator";
import { Pencil } from "lucide-react";
import { deletePhotoAction, uploadPhotoAction } from "../logs/[id]/photo-actions";
import { createFieldReportAction, updateFieldReportAction } from "./actions";
import { flushReports } from "./send-report";
import { NextStepHint } from "@/components/next-step-hint";
import { useSilentLocationOnce } from "@/lib/use-geolocation";
import { evaluateGeofence } from "@/lib/geo";
import { isOfflineErrorMessage, newClientId } from "@/lib/offline-clock-queue";
import { preparePhotoForUpload } from "@/lib/compress-photo";
import {
  enqueueReport,
  listPendingReports,
  MAX_REPORT_ATTEMPTS,
  type PendingReport,
} from "@/lib/offline-report-queue";
import { SubVendorFields } from "@/components/sub-vendors";
import { cleanSubVendors, subVendorsError, type SubVendor } from "@/lib/logs/sub-vendors";
import type { FieldReportPhoto } from "@/lib/types";
import { accountDraftKey, readAccountDraft } from "@/lib/form-draft";
import { links } from "@/lib/links";

export type CaseOption = CasePickerOption;

type Props = {
  cases: CaseOption[];
  /** 登入者 id — 草稿依帳號分開存,共用手機時不會看到別人的 */
  accountId: string;
  presetCaseId?: string;
  reportId?: string;
  /** 主任、領班:多問有沒有下包廠商進場 */
  askSubs?: boolean;
  initial?: {
    caseId: string;
    note: string;
    photos: FieldReportPhoto[];
    subs?: SubVendor[];
  };
};

// localStorage key prefix:
// - new: yumin-fr-draft-new
// - edit: yumin-fr-draft-<reportId>
// 每個 reportId 各存自己,避免新表單還原時撞到編輯草稿
// 後面再接帳號(見 lib/form-draft.ts)
const DRAFT_KEY_PREFIX = "yumin-fr-draft-";

type DraftPayload = {
  caseId: string;
  note: string;
  photos: FieldReportPhoto[];
  subs?: SubVendor[];
};

function readDraft(baseKey: string, accountId: string): DraftPayload | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = readAccountDraft(window.localStorage, baseKey, accountId);
    if (!raw) return null;
    const obj = JSON.parse(raw) as DraftPayload;
    if (typeof obj?.caseId !== "string" || typeof obj?.note !== "string") return null;
    if (!Array.isArray(obj.photos)) return null;
    return obj;
  } catch {
    return null;
  }
}

/**
 * 現場工人填回報用 — 一頁式、大按鈕、極簡步驟。
 * 1) 選案場 (彈出 sheet)
 * 2) 寫文字 (大 textarea,可空)
 * 3) 加照片 (大按鈕;每張可寫一句)
 * 4) 送出 — 若離線會自動進 IndexedDB queue,連線回來自動送
 */
export function NewReportForm({ cases, accountId, presetCaseId, reportId, initial, askSubs = false }: Props) {
  const router = useRouter();
  const draftBaseKey = `${DRAFT_KEY_PREFIX}${reportId ?? "new"}`;
  const draftKey = accountDraftKey(draftBaseKey, accountId);
  const [caseId, setCaseId] = useState(initial?.caseId ?? presetCaseId ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [photos, setPhotos] = useState<FieldReportPhoto[]>(initial?.photos ?? []);
  const [subs, setSubs] = useState<SubVendor[]>(initial?.subs ?? []);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const [isPending, startTransition] = useTransition();
  const [lightboxPath, setLightboxPath] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [autosaved, setAutosaved] = useState(false);
  // 本次階段上傳到 Storage 的 path,使用者按 × 時要連 Storage 一起刪。
  const sessionUploadsRef = useRef<Set<string>>(new Set());
  // 這一則的編號:送出去但沒收到回覆、改成離線存檔時沿用同一個,伺服器才不會多一則
  const clientIdRef = useRef<string | null>(null);
  // 隱式 GPS 戳記:已授權才靜默取(未授權不彈視窗、不擋送出)
  const silentLoc = useSilentLocationOnce();

  // 人已在某工地範圍內 → 自動選好該案場(跟打卡頁的自動推薦同一套邏輯)。
  // 只在草稿還原完、沒有 preset、使用者也還沒自己選時做一次;選錯隨時可改。
  const autoPickedRef = useRef(false);
  useEffect(() => {
    if (autoPickedRef.current || !hydrated || !silentLoc || caseId || reportId) return;
    const candidates = cases
      .map((c) => ({
        id: c.id,
        ev: evaluateGeofence(
          {
            lat: c.lat ?? null,
            lng: c.lng ?? null,
            geofence_radius_m: c.geofence_radius_m ?? 300,
          },
          { lat: silentLoc.lat, lng: silentLoc.lng },
        ),
      }))
      .filter((x) => x.ev.withinGeofence && x.ev.distanceM !== null)
      .sort((a, b) => (a.ev.distanceM ?? 0) - (b.ev.distanceM ?? 0));
    if (candidates.length > 0) {
      autoPickedRef.current = true;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 同步外部系統(GPS)的一次性預選
      setCaseId(candidates[0].id);
    }
  }, [hydrated, silentLoc, caseId, reportId, cases]);

  // 離線排隊狀態(僅新建時走 queue;編輯不排隊 — 已存在的 record 等連線好再改即可)
  const [pending, setPending] = useState<PendingReport[]>([]);
  const [flushing, setFlushing] = useState(false);

  // Mount: 還原草稿 + 撈離線佇列 + 嘗試 flush
  useEffect(() => {
    const draft = readDraft(draftBaseKey, accountId);
    if (draft) {
      // 新表單才還原草稿;編輯模式以 server initial 為準
      if (!reportId) {
        if (draft.caseId) setCaseId(draft.caseId);
        if (draft.note) setNote(draft.note);
        if (draft.photos.length) setPhotos(draft.photos);
        if (askSubs) setSubs(cleanSubVendors(draft.subs));
        setAutosaved(true);
      }
    }
    setHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshPending = useCallback(async () => {
    try {
      const { mine } = await listPendingReports(accountId);
      setPending(mine);
    } catch {
      // IndexedDB 不可用 → 靜默,離線排隊不可用
    }
  }, [accountId]);

  // 補送語意(離線守門、重試上限、網路錯誤不 bump)統一在
  // send-report.ts 的 flushReports — 與列表頁的待送卡片、打卡頁共用
  const flushingRef = useRef(false);
  const flushQueue = useCallback(async () => {
    if (flushingRef.current) return;
    flushingRef.current = true;
    setFlushing(true);
    try {
      const { sent } = await flushReports(accountId);
      await refreshPending();
      // 真的有補送成功才重抓頁面 — 以前每次打開這頁都無條件 refresh,
      // 整個頁面(含 layout 的待辦數字)在伺服器上多跑一遍,手機上等於每次都載兩次
      if (sent > 0) router.refresh();
    } finally {
      flushingRef.current = false;
      setFlushing(false);
    }
  }, [refreshPending, router, accountId]);

  useEffect(() => {
    void refreshPending();
    void flushQueue();
    const handler = () => {
      void flushQueue();
    };
    window.addEventListener("online", handler);
    return () => window.removeEventListener("online", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounce 寫 localStorage(等 hydrated 才開始)
  useEffect(() => {
    if (!hydrated || reportId) return; // 編輯模式不存草稿
    const t = setTimeout(() => {
      try {
        if (!caseId && !note && photos.length === 0 && subs.length === 0) {
          localStorage.removeItem(draftKey);
          setAutosaved(false);
          return;
        }
        localStorage.setItem(
          draftKey,
          JSON.stringify({ caseId, note, photos, subs } satisfies DraftPayload),
        );
        setAutosaved(true);
      } catch {
        // quota exceeded — 靜默
      }
    }, 400);
    return () => clearTimeout(t);
  }, [hydrated, reportId, draftKey, caseId, note, photos, subs]);

  async function onPickPhotos(files: FileList | null) {
    if (!files?.length) return;
    const imageFiles = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!imageFiles.length) return;

    setUploading(true);
    setProgress({ done: 0, total: imageFiles.length });

    // 先壓縮、壓完仍超過上限才跳過 — 以前反過來(超過 8MB 直接跳過,
    // 根本沒進壓縮),2026-08 業主截圖回報後改正
    const prepared: File[] = [];
    for (const r of await Promise.all(imageFiles.map(preparePhotoForUpload))) {
      if (r.ok) {
        prepared.push(r.file);
      } else {
        toast.error(r.error, { description: "已跳過此張" });
        setProgress((p) => ({ ...p, done: p.done + 1 }));
      }
    }
    if (!prepared.length) {
      setUploading(false);
      setProgress({ done: 0, total: 0 });
      return;
    }

    const results = await Promise.all(
      prepared.map(async (f) => {
        const fd = new FormData();
        fd.set("file", f);
        try {
          const res = await uploadPhotoAction(fd);
          setProgress((p) => ({ ...p, done: p.done + 1 }));
          return res;
        } catch (e) {
          setProgress((p) => ({ ...p, done: p.done + 1 }));
          return {
            ok: false as const,
            error: (e as Error).message ?? "上傳失敗",
          };
        }
      })
    );

    const newPhotos: FieldReportPhoto[] = [];
    let firstError: string | null = null;
    let failedCount = 0;
    for (const r of results) {
      if (r.ok && r.path) newPhotos.push({ path: r.path, caption: "" });
      else if (!r.ok) {
        failedCount += 1;
        if (!firstError) firstError = r.error;
      }
    }
    if (newPhotos.length) {
      for (const p of newPhotos) sessionUploadsRef.current.add(p.path);
      setPhotos((arr) => [...arr, ...newPhotos]);
    }
    if (firstError) {
      const isOffline = isOfflineErrorMessage(firstError);
      toast.error(
        failedCount > 1 ? `${failedCount} 張照片上傳失敗` : "照片上傳失敗",
        {
          description: isOffline
            ? "目前訊號不穩，連上網路後再加一次照片"
            : firstError,
        },
      );
    }
    setUploading(false);
    setProgress({ done: 0, total: 0 });
  }

  function removePhoto(idx: number) {
    const target = photos[idx];
    setPhotos((arr) => arr.filter((_, i) => i !== idx));
    if (target && sessionUploadsRef.current.has(target.path)) {
      sessionUploadsRef.current.delete(target.path);
      void deletePhotoAction(target.path);
    }
  }

  function setCaption(idx: number, caption: string) {
    setPhotos((arr) => arr.map((p, i) => (i === idx ? { ...p, caption } : p)));
  }

  // ---- 照片標註:標註另存新檔,original_path 永遠指向未標註的原圖 ----
  const [annotatingIdx, setAnnotatingIdx] = useState<number | null>(null);
  const [annotSaving, setAnnotSaving] = useState(false);
  const annotating = annotatingIdx !== null ? photos[annotatingIdx] : null;

  async function saveAnnotation(blob: Blob) {
    if (annotatingIdx === null || !annotating) return;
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
      setPhotos((arr) =>
        arr.map((p, i) =>
          i === annotatingIdx
            ? { path: res.path, caption: p.caption, original_path: originalPath }
            : p,
        ),
      );
      // 重新標註:上一版標註檔若是本次表單產生的,直接清掉(原圖不動)
      if (annotating.original_path && sessionUploadsRef.current.has(oldPath)) {
        sessionUploadsRef.current.delete(oldPath);
        void deletePhotoAction(oldPath);
      }
      setAnnotatingIdx(null);
      toast.success("標註已儲存，原始照片有保留");
    } finally {
      setAnnotSaving(false);
    }
  }

  function clearDraft() {
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // ignore
    }
  }

  async function queueOffline(reason: string) {
    try {
      await enqueueReport(accountId, {
        id: clientIdRef.current ?? undefined,
        case_id: caseId,
        note,
        photos,
        ...(subs.length > 0 ? { subs } : {}),
        submit_lat: silentLoc?.lat ?? null,
        submit_lng: silentLoc?.lng ?? null,
        submit_accuracy_m: silentLoc?.accuracy_m ?? null,
      });
      await refreshPending();
      toast.warning("回報已離線存檔", {
        description: `${reason} — 連上網路後回到「現場回報」頁會自動補送`,
      });
      // 排隊成功 — 清掉表單 + 草稿讓使用者繼續寫下一筆
      clearDraft();
      setCaseId("");
      setNote("");
      setPhotos([]);
      setSubs([]);
      clientIdRef.current = null;
      sessionUploadsRef.current.clear();
    } catch {
      toast.error("離線排隊失敗", {
        description: "這個瀏覽器不能離線存資料，請連上網路或換一個瀏覽器再試",
      });
    }
  }

  function submit() {
    if (!caseId) {
      toast.error("請先選案場");
      return;
    }
    if (!note.trim()) {
      toast.error("請寫說明，只有照片不算回報");
      return;
    }
    const wrong = subVendorsError(subs);
    if (wrong) {
      toast.error(wrong);
      return;
    }

    // 顯式離線:不打 server 直接排隊(只在新建時排;編輯不適用)
    if (!reportId && typeof navigator !== "undefined" && !navigator.onLine) {
      void queueOffline("目前離線");
      return;
    }

    startTransition(async () => {
      // 僅「建立」時帶 submitLocation;更新時不重寫(保留原始位置)
      const submitLocation = silentLoc
        ? { lat: silentLoc.lat, lng: silentLoc.lng, accuracy_m: silentLoc.accuracy_m }
        : null;
      const payload = { caseId, note, photos, subs };
      clientIdRef.current ??= newClientId();
      try {
        const res = reportId
          ? await updateFieldReportAction({ ...payload, reportId })
          : await createFieldReportAction({
              ...payload,
              submitLocation,
              accountId,
              clientId: clientIdRef.current,
            });
        if (!res.ok) {
          toast.error(res.error ?? "送出失敗");
          return;
        }
        toast.success(reportId ? "回報已更新" : "回報已送出");
        clearDraft();
        router.push(links.fieldReport(res.reportId!));
      } catch (e) {
        const msg = (e as Error).message ?? "未知錯誤";
        if (!reportId && isOfflineErrorMessage(msg)) {
          await queueOffline("送出失敗");
        } else {
          toast.error("送出失敗", { description: msg });
        }
      }
    });
  }

  const canSubmit = !!caseId && note.trim().length > 0;

  return (
    <div className="space-y-5">
      {/* 離線排隊 — 有待送出時顯示 */}
      <PendingReportsCard pending={pending} flushing={flushing} onRetry={flushQueue} />

      {/* 電腦:左邊選案場、寫字,右邊放照片;手機一路往下 */}
      <div className="space-y-5 lg:grid lg:grid-cols-2 lg:items-start lg:gap-8 lg:space-y-0">
      <div className="space-y-5">
      {/* 1. 案場 */}
      <CasePicker cases={cases} value={caseId} onChange={setCaseId} />

      {/* 2. 文字 — 必填:回報以說明為主,照片為輔(2026-12-28 Phil) */}
      <div>
        <textarea
          rows={5}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          aria-label="說明"
          aria-describedby="report-note-rule"
          placeholder="誰、在哪裡、做什麼、做到哪裡？&#10;例：2F 浴室防水第二道塗完，明天試水"
          className="block w-full resize-y rounded-lg border-2 border-border bg-white px-4 py-4 text-lg lg:min-h-64 leading-relaxed outline-none focus-visible:border-accent"
        />
        <p id="report-note-rule" className="mt-1.5 text-sm text-muted-foreground">
          以說明為主，照片為輔。只有照片、說明看不出做了什麼，不算回報。
        </p>
      </div>

      {(askSubs || subs.length > 0) && <SubVendorFields value={subs} onChange={setSubs} disabled={isPending} />}

      </div>

      <div className="space-y-5">
      {/* 3. 照片 — 大按鈕 */}
      <label className="flex w-full cursor-pointer items-center justify-center gap-3 rounded-lg border-2 border-dashed border-accent/50 bg-surface px-5 py-6 text-center lg:py-10 transition-colors hover:border-accent hover:bg-background active:bg-surface-hover">
        <span className="text-3xl" aria-hidden>📷</span>
        <span className="text-xl font-semibold text-primary">
          {uploading
            ? `上傳中… ${progress.done}/${progress.total}`
            : photos.length > 0
              ? "再加照片"
              : "拍照 / 加照片"}
        </span>
        <input
          type="file"
          accept="image/*"
          multiple
          onChange={(e) => onPickPhotos(e.target.files)}
          disabled={uploading}
          className="sr-only"
        />
      </label>

      {photos.length > 0 && (
        <ul className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {photos.map((p, idx) => (
            <li
              key={p.path + idx}
              className="overflow-hidden rounded-lg border-2 border-border bg-card"
            >
              <div className="relative bg-background">
                <button
                  type="button"
                  onClick={() => setLightboxPath(p.path)}
                  className="block h-40 w-full cursor-zoom-in"
                  aria-label="放大檢視"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={p.path}
                    alt=""
                    className="mx-auto block h-40 w-full object-contain"
                  />
                </button>
                <button
                  type="button"
                  onClick={() => removePhoto(idx)}
                  className="absolute right-2 top-2 inline-flex size-11 items-center justify-center rounded-full bg-black/70 text-2xl text-white shadow-md hover:bg-black/85 active:bg-black"
                  aria-label="刪除這張"
                >
                  ×
                </button>
                <button
                  type="button"
                  onClick={() => setAnnotatingIdx(idx)}
                  className="absolute bottom-2 right-2 inline-flex min-h-11 items-center gap-1 rounded-full bg-black/70 px-3.5 text-sm text-white shadow-md hover:bg-black/85 active:bg-black"
                >
                  <Pencil className="size-4" />
                  {p.original_path ? "重新標註" : "標註"}
                </button>
              </div>
              <input
                value={p.caption}
                onChange={(e) => setCaption(idx, e.target.value)}
                placeholder="（選填） 這張照片想說什麼？"
                className="block w-full border-t-2 border-border bg-white px-4 py-3 text-base outline-none focus-visible:border-accent"
              />
            </li>
          ))}
        </ul>
      )}
      </div>
      </div>

      {!reportId && autosaved && (
        <p className="text-center text-xs text-muted-foreground">
          ✓ 已自動暫存到此手機，下次回來會還原
        </p>
      )}

      {!reportId && (
        <NextStepHint tone="info">
          送出後工地主任填日誌時會看到，可以勾選併進去。還沒併進日誌前都能編輯或刪除。
        </NextStepHint>
      )}

      {/* 4. 送出 — sticky 緊貼底部 tab bar 上緣 */}
      <div
        className="sticky -mx-4 mt-6 border-t border-border bg-background px-4 py-4 shadow-[0_-2px_8px_rgba(0,0,0,0.04)] md:bottom-0 md:mx-0 md:rounded-lg md:border-2 md:bg-card md:px-5 md:shadow-none lg:static lg:border-0 lg:bg-transparent lg:p-0"
        style={{ bottom: "calc(67px + env(safe-area-inset-bottom))" }}
      >
        <button
          type="button"
          onClick={submit}
          disabled={!canSubmit || isPending || uploading}
          className="block h-16 w-full rounded-lg bg-primary text-xl lg:ml-auto lg:h-14 lg:w-80 lg:text-lg font-semibold text-primary-foreground shadow-md transition-all hover:bg-primary/90 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
        >
          {isPending ? "送出中…" : reportId ? "儲存變更" : "送出回報"}
        </button>
      </div>

      <PhotoLightbox
        photos={photos}
        path={lightboxPath}
        onChange={setLightboxPath}
      />

      {/* 照片標註 — 永遠從原圖(original_path ?? path)畫起,存檔另存新圖 */}
      {annotating && (
        <PhotoAnnotator
          src={annotating.original_path ?? annotating.path}
          onSave={(blob) => void saveAnnotation(blob)}
          onCancel={() => setAnnotatingIdx(null)}
          saving={annotSaving}
        />
      )}
    </div>
  );
}

function PendingReportsCard({
  pending,
  flushing,
  onRetry,
}: {
  pending: PendingReport[];
  flushing: boolean;
  onRetry: () => void;
}) {
  if (pending.length === 0) return null;
  const failed = pending.filter((p) => p.attempts >= MAX_REPORT_ATTEMPTS);
  return (
    <section className="rounded-md border border-border border-l-4 border-l-warning bg-card p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-primary">
          離線回報待送出 （{pending.length} 筆）
          {flushing && <span className="ml-2 text-xs">送出中…</span>}
        </h3>
        <button
          type="button"
          onClick={onRetry}
          disabled={flushing}
          className="inline-flex items-center rounded-md border border-border bg-card px-3 py-1 text-xs text-primary hover:border-copper hover:bg-surface disabled:opacity-50"
        >
          立即重試
        </button>
      </div>
      <ul className="space-y-1 text-xs text-foreground">
        {pending.map((p) => {
          const time = new Date(p.client_created_at).toLocaleTimeString("zh-TW", {
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
            timeZone: "Asia/Taipei",
          });
          const photoCount = p.photos.length + (p.files?.length ?? 0);
          const photosLabel = photoCount > 0 ? `，${photoCount} 張照片` : "";
          return (
            <li key={p.id} className="break-words">
              · {time} 建立{photosLabel}
              {p.attempts > 0 && (
                <span className="ml-1">
                  （試了 {p.attempts}/{MAX_REPORT_ATTEMPTS} 次{p.last_error ? `:${p.last_error}` : ""}）
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {failed.length > 0 && (
        <p className="mt-2 text-xs text-destructive">
          ⚠ 有 {failed.length} 筆已重試 {MAX_REPORT_ATTEMPTS} 次失敗，請聯絡辦公室手動補登。
        </p>
      )}
    </section>
  );
}
