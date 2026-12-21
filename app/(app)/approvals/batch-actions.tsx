"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import SignatureCanvas from "react-signature-canvas";
import { useBodyScrollLock, useEscToClose } from "@/lib/use-modal-behavior";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  batchApproveAction,
  forceRejectStuckLogAction,
  forceDeleteStuckLogAction,
} from "./[id]/actions";
import {
  stampSignatureAction,
  uploadSignatureAction,
} from "../logs/[id]/photo-actions";
import {
  formatNoWorkLabel,
  formatWeatherSummary,
  isNoWorkLog,
} from "@/lib/daily-log";
import { formatDateTW } from "@/lib/datetime";
import {
  clearRememberedSig,
  readRememberedSig,
  writeRememberedSig,
} from "@/lib/remembered-signature";
import type { ApprovalStage, DailyLog, UserRole } from "@/lib/types";
import { links } from "@/lib/links";
import { BRAND } from "@/lib/brand-colors";

type LogRow = DailyLog & {
  cases: { name: string; code: string | null } | null;
  profiles: { full_name: string } | null;
};

const VERB: Record<ApprovalStage, string> = {
  fill: "送出",
  review: "審閱通過",
  audit: "審核通過",
  approve: "核定通過",
};

// 「記住本次簽名」的 localStorage 已抽到 lib/remembered-signature.ts,
// approval-actions / new-log-form 都共用同一個 60-min cache。

type QuickFilter = "all" | "no_photos" | "no_items" | "stuck_7d";

export function BatchApprovalsList({
  logs,
  stage,
  role,
  stampUrl,
  officeEditedIds,
  initialSelected,
  accountId,
  stuckDays: stuckLimit,
}: {
  logs: LogRow[];
  stage: ApprovalStage;
  role: UserRole;
  /** 簽名圖章預覽 URL(owner 先試用;有值時批簽 modal 預設用蓋章) */
  stampUrl?: string | null;
  /** 送出後被辦公室助理改過的日誌 id — 列表掛「經助理修改」標籤 */
  officeEditedIds?: string[];
  /** 一進來就勾好的日誌(AI 問答整理的批簽,?select=) */
  initialSelected?: string[];
  /** 登入中的帳號 — 記住的簽名依帳號分開存 */
  accountId: string;
  /** 卡幾天可以強制退回 / 刪除(提醒設定) */
  stuckDays: { reject: number; remove: number };
}) {
  const officeEdited = useMemo(
    () => new Set(officeEditedIds ?? []),
    [officeEditedIds],
  );
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialSelected ?? []));
  const [showModal, setShowModal] = useState(false);
  // 強制處理 modal:點到哪份日誌就跳出
  const [forceTarget, setForceTarget] = useState<LogRow | null>(null);
  // 辦公室助理視角:5+ 份時要能快速找「該補件的」
  const [search, setSearch] = useState("");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");

  const canForceAction = role === "office_staff" || role === "owner";

  // 套搜尋(案件名 / 案號 / 主任)
  const q = search.trim().toLowerCase();
  const now = Date.now();
  const filteredLogs = logs.filter((l) => {
    if (q) {
      const hay = [l.cases?.name, l.cases?.code, l.profiles?.full_name]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (quickFilter === "no_photos" && (l.photos?.length ?? 0) > 0) return false;
    if (quickFilter === "no_items" && (l.work_items?.length ?? 0) > 0) return false;
    if (quickFilter === "stuck_7d") {
      if (!l.submitted_at) return false;
      const ageMs = now - new Date(l.submitted_at).getTime();
      if (ageMs < stuckLimit.reject * 24 * 60 * 60 * 1000) return false;
    }
    return true;
  });

  // 計算「等了 N 天」用,只算 submitted 後
  function daysSinceSubmit(l: LogRow): number | null {
    if (!l.submitted_at) return null;
    const ms = now - new Date(l.submitted_at).getTime();
    return Math.floor(ms / (24 * 60 * 60 * 1000));
  }

  const allChecked = filteredLogs.length > 0 && selected.size === filteredLogs.length;
  const someChecked = selected.size > 0 && !allChecked;

  function toggleAll() {
    if (allChecked) {
      setSelected(new Set());
    } else {
      setSelected(new Set(filteredLogs.map((l) => l.id)));
    }
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // 各 quick filter 對應的待簽數量
  const counts: Record<QuickFilter, number> = {
    all: logs.length,
    no_photos: logs.filter((l) => (l.photos?.length ?? 0) === 0).length,
    no_items: logs.filter((l) => (l.work_items?.length ?? 0) === 0).length,
    stuck_7d: logs.filter((l) => {
      const d = daysSinceSubmit(l);
      return d !== null && d >= stuckLimit.reject;
    }).length,
  };

  return (
    <>
      {/* 搜尋 + Quick filter chips */}
      <div className="mb-3 space-y-2 rounded-md border border-border bg-card px-3 py-2.5 md:px-4 lg:flex lg:items-center lg:gap-6 lg:space-y-0">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="案件名稱、案號、工地主任"
          className="h-11 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
        />
        <div className="flex flex-wrap items-center gap-1.5 text-xs lg:shrink-0">
          <span className="text-muted-foreground">快速篩選：</span>
          {(
            [
              ["all", "全部"],
              ["no_photos", "無照片"],
              ["no_items", "無工項"],
              ["stuck_7d", `卡 ${stuckLimit.reject} 天以上`],
            ] as [QuickFilter, string][]
          ).map(([key, label]) => {
            const active = quickFilter === key;
            const c = counts[key];
            return (
              <button
                key={key}
                type="button"
                onClick={() => setQuickFilter(key)}
                className={`inline-flex min-h-9 items-center gap-1 rounded-full border px-3 py-1.5 transition-colors ${
                  active
                    ? "border-accent bg-background text-primary"
                    : "border-border bg-white text-foreground hover:border-accent"
                } ${key !== "all" && c > 0 ? "font-medium" : ""}`}
              >
                <span>{label}</span>
                <span className="tabular-nums text-muted-foreground">{c}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 全選 + 批簽工具列 */}
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-border bg-card px-3 py-2.5 md:px-4">
        <label className="inline-flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={allChecked}
            ref={(el) => {
              if (el) el.indeterminate = someChecked;
            }}
            onChange={toggleAll}
            className="size-5 cursor-pointer accent-primary"
            aria-label="全選"
          />
          <span>全選</span>
        </label>
        <span className="text-sm text-muted-foreground">
          已選 {selected.size} / {filteredLogs.length}
          {filteredLogs.length !== logs.length && (
            <span className="ml-1 text-muted-foreground">
              （共 {logs.length}）
            </span>
          )}
        </span>
        <Button
          type="button"
          disabled={selected.size === 0}
          onClick={() => setShowModal(true)}
          className="ml-auto bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-border disabled:text-muted-foreground"
        >
          批簽選取（{selected.size}）
        </Button>
      </div>

      {filteredLogs.length === 0 && (
        <div className="rounded-lg border border-dashed border-border bg-card px-6 py-10 text-center text-sm text-muted-foreground">
          沒有符合篩選的日誌。試試清除條件或切換 quick filter。
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {filteredLogs.map((l) => {
          const checked = selected.has(l.id);
          return (
            <div
              key={l.id}
              className={`group relative rounded-lg border bg-card transition-colors ${
                checked
                  ? "border-accent ring-1 ring-accent/40"
                  : "border-border hover:border-accent"
              }`}
            >
              <label className="absolute left-0 top-0 z-10 inline-flex size-12 cursor-pointer items-center justify-center md:size-14">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleOne(l.id)}
                  className="size-5 cursor-pointer accent-primary"
                  aria-label={`勾選 ${l.cases?.name ?? "未命名案件"} ${l.log_date}`}
                />
              </label>
              <Link
                href={links.approval(l.id)}
                className="block p-5 pl-12 md:p-6 md:pl-14"
              >
                <div className="mb-1 flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm text-muted-foreground">
                      {l.cases?.code ?? "未編號"}
                    </div>
                    <h3 className="text-lg font-semibold text-primary md:text-xl">
                      {l.cases?.name ?? "（已刪除案件）"}
                    </h3>
                  </div>
                  <div className="text-right text-sm text-muted-foreground">
                    <div>{formatDateTW(l.log_date)}</div>
                    <div>{l.profiles?.full_name ?? "未知主任"}</div>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted-foreground">
                  {isNoWorkLog(l.manpower) ? (
                    <span
                      className="inline-flex items-center rounded-full border border-info-line bg-info-soft px-2 py-0.5 text-xs text-info"
                      title="工地主任標記這天沒有施工，日誌不含工項"
                    >
                      {formatNoWorkLabel(l.manpower)}
                    </span>
                  ) : (
                    <span>{l.work_items?.length ?? 0} 個工項</span>
                  )}
                  <span
                    className={
                      (l.photos?.length ?? 0) === 0
                        ? "font-medium text-destructive"
                        : ""
                    }
                  >
                    {l.photos?.length ?? 0} 張照片
                  </span>
                  {l.weather && <span>{formatWeatherSummary(l.weather)}</span>}
                  {officeEdited.has(l.id) && (
                    <span
                      className="inline-flex items-center rounded-full border border-copper-line bg-copper-soft px-2 py-0.5 text-xs text-accent"
                      title="這份日誌送出後由辦公室助理修改過，詳情頁的「編輯軌跡」有前後對照"
                    >
                      經助理修改
                    </span>
                  )}
                  {(() => {
                    const d = daysSinceSubmit(l);
                    if (d === null || d < 1) return null;
                    const stuck = d >= stuckLimit.reject;
                    const urgent = d >= 2;
                    if (stuck) {
                      return (
                        <span className="inline-flex items-center gap-1 rounded-full border border-destructive bg-destructive px-2.5 py-0.5 text-xs font-semibold text-white">
                          🔥 卡 {d} 天
                        </span>
                      );
                    }
                    return (
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs ${
                          urgent
                            ? "border-danger-line bg-danger-soft text-destructive"
                            : "border-warning-line bg-warning-soft text-warning-strong"
                        }`}
                      >
                        ⏱ 等 {d} 天
                      </span>
                    );
                  })()}
                </div>
              </Link>
              {/* 不用退回也能改(2026-08-04 業主回饋:助理以前只能等老闆退回才編得動)。
                  放在卡片下緣的細長條,不跟「去簽核」搶主要動線。 */}
              {canForceAction && (
                <div className="border-t border-border bg-surface px-5 py-2 md:px-6">
                  <Link
                    href={links.logEdit(l.id)}
                    className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-accent hover:underline"
                  >
                    ✎ 直接修改這份（不用退回，改動會留紀錄）
                  </Link>
                </div>
              )}
              {(() => {
                const d = daysSinceSubmit(l);
                if (!canForceAction || d === null || d < stuckLimit.reject) return null;
                return (
                  <div className="border-t border-border bg-surface px-5 py-2 md:px-6">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setForceTarget(l);
                      }}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-destructive hover:underline"
                    >
                      🔥 卡 {d} 天 — 強制處理（退回 / 刪除）
                    </button>
                  </div>
                );
              })()}
            </div>
          );
        })}
      </div>

      {forceTarget && (
        <ForceActionModal
          log={forceTarget}
          stuckDays={daysSinceSubmit(forceTarget) ?? 0}
          deletableDays={stuckLimit.remove}
          onClose={() => setForceTarget(null)}
          onDone={() => {
            setForceTarget(null);
            router.refresh();
          }}
        />
      )}

      {showModal && (
        <BatchApprovalModal
          logIds={Array.from(selected)}
          stage={stage}
          stampUrl={stampUrl}
          accountId={accountId}
          onClose={() => setShowModal(false)}
          onDone={(result) => {
            // 成功的清掉勾選,並 refresh server data
            if (result.ok.length > 0) {
              setSelected((prev) => {
                const next = new Set(prev);
                for (const id of result.ok) next.delete(id);
                return next;
              });
              router.refresh();
            }
          }}
        />
      )}
    </>
  );
}

function BatchApprovalModal({
  logIds,
  stage,
  stampUrl,
  accountId,
  onClose,
  onDone,
}: {
  logIds: string[];
  stage: ApprovalStage;
  stampUrl?: string | null;
  accountId: string;
  onClose: () => void;
  onDone: (result: {
    ok: string[];
    failed: { logId: string; reason: string }[];
  }) => void;
}) {
  const sigRef = useRef<SignatureCanvas>(null);
  const [comment, setComment] = useState("");
  const [remember, setRemember] = useState(false);
  // 有圖章的人預設蓋章,可切回手寫(與單筆簽核一致)
  const [signMethod, setSignMethod] = useState<"stamp" | "draw">(
    stampUrl ? "stamp" : "draw",
  );
  const [result, setResult] = useState<{
    ok: string[];
    failed: { logId: string; reason: string }[];
  } | null>(null);
  const [isPending, startTransition] = useTransition();
  // 鎖背景捲動 + ESC 關閉(pending 中不關)
  useBodyScrollLock(true);
  useEscToClose(true, onClose, !isPending);

  // 點開即還原(若 60 分鐘內有記住的簽名)。
  // signMethod 進 deps:預設蓋章時 canvas 沒 mount,切到手寫才套
  useEffect(() => {
    if (signMethod !== "draw") return;
    const stored = readRememberedSig(accountId);
    if (stored && sigRef.current) {
      // SignatureCanvas 提供 fromDataURL
      try {
        sigRef.current.fromDataURL(stored.dataUrl);
        setRemember(true);
      } catch {
        // ignore
      }
    }
  }, [signMethod, accountId]);

  function clearSig() {
    sigRef.current?.clear();
  }

  function submit() {
    const useStamp = signMethod === "stamp" && !!stampUrl;
    if (!useStamp && sigRef.current?.isEmpty()) {
      toast.error("請先簽名");
      return;
    }
    const dataUrl = useStamp ? null : sigRef.current?.toDataURL("image/png");
    if (!useStamp && !dataUrl) {
      toast.error("簽名讀取失敗，請重試");
      return;
    }

    startTransition(async () => {
      // 1) 拿本批共用的簽名 signed URL:蓋章走 server 複製,手寫走上傳
      let signatureUrl: string;
      if (useStamp) {
        const res = await stampSignatureAction();
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        signatureUrl = res.path;
      } else {
        const fd = new FormData();
        fd.set("dataUrl", dataUrl!);
        const upload = await uploadSignatureAction(fd);
        if (!upload.ok) {
          toast.error(upload.error);
          return;
        }
        // 記住或清除暫存(只有手寫需要)
        if (remember) writeRememberedSig(accountId, dataUrl!);
        else clearRememberedSig(accountId);
        signatureUrl = upload.path;
      }

      // 2) 批處理
      const res = await batchApproveAction({
        logIds,
        signatureUrl,
        comment: comment.trim() || undefined,
      });
      setResult(res);
      onDone(res);
    });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="批簽"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isPending) onClose();
      }}
    >
      <div className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto overscroll-contain rounded-t-lg bg-white p-5 shadow-xl md:rounded-lg md:p-6">
        <div className="mb-3 flex items-start justify-between gap-2">
          <h2 className="text-lg font-semibold text-primary md:text-xl">
            批簽 {logIds.length} 份
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isPending}
            className="text-muted-foreground hover:text-foreground disabled:opacity-50"
            aria-label="關閉"
          >
            ×
          </button>
        </div>

        {!result ? (
          <>
            <p className="mb-2 text-sm text-muted-foreground">
              簽一次，套用到 {logIds.length} 份。每份各自寫一筆紀錄共用同張簽名。
            </p>

            {stampUrl && (
              <div className="mb-3 inline-flex rounded-md border border-border p-1">
                {(
                  [
                    { value: "stamp", label: "蓋簽名圖章" },
                    { value: "draw", label: "手寫簽名" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() => setSignMethod(m.value)}
                    aria-pressed={signMethod === m.value}
                    className={`inline-flex min-h-10 items-center rounded-sm px-4 text-sm transition-colors ${
                      signMethod === m.value
                        ? "bg-accent text-white"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            )}

            {stampUrl && signMethod === "stamp" ? (
              <div className="rounded-md border border-border bg-white p-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={stampUrl} alt="簽名圖章" className="mx-auto max-h-28" />
              </div>
            ) : (
              <>
                <div
                  className="rounded-md border border-border bg-white"
                  style={{ touchAction: "none" }}
                >
                  <SignatureCanvas
                    ref={sigRef}
                    penColor={BRAND.navy}
                    minWidth={2}
                    maxWidth={4}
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
                      checked={remember}
                      onChange={(e) => setRemember(e.target.checked)}
                      className="size-4 cursor-pointer accent-primary"
                    />
                    <span>下次簽核也用這個簽名（60 分鐘內）</span>
                  </label>
                  <button
                    type="button"
                    onClick={clearSig}
                    disabled={isPending}
                    className="inline-flex min-h-11 items-center rounded-md px-3 text-sm text-muted-foreground hover:bg-background hover:text-accent disabled:opacity-50"
                  >
                    清除重簽
                  </button>
                </div>
              </>
            )}

            {/* 批簽的意見會逐份發消息給各自的主任(站內消息不吃 LINE 額度) */}
            <label className="mt-3 block text-sm text-muted-foreground">
              意見（選填，所有勾選日誌共用）— 填了會發消息通知各自的主任
              <Textarea
                rows={2}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="例如：這批照片再補拍清楚一點"
                className="mt-1.5"
              />
            </label>

            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={isPending}
                onClick={onClose}
                className="border-border"
              >
                取消
              </Button>
              <Button
                size="xl"
                onClick={submit}
                disabled={isPending}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {isPending ? "批簽中…" : `${VERB[stage]} ${logIds.length} 份`}
              </Button>
            </div>
          </>
        ) : (
          <BatchResultView
            result={result}
            stage={stage}
            onClose={onClose}
          />
        )}
      </div>
    </div>
  );
}

function BatchResultView({
  result,
  stage,
  onClose,
}: {
  result: {
    ok: string[];
    failed: { logId: string; reason: string }[];
  };
  stage: ApprovalStage;
  onClose: () => void;
}) {
  const verb = VERB[stage];
  return (
    <div>
      <div className="mb-3 rounded-md border border-border border-l-4 border-l-success bg-card px-3 py-2.5 text-sm text-foreground">
        成功簽名 {result.ok.length} 份{verb}。
        {result.failed.length > 0 && (
          <span className="ml-2 text-destructive">
            失敗 {result.failed.length} 份。
          </span>
        )}
      </div>
      {result.failed.length > 0 && (
        <div className="mb-3 rounded-md border border-border border-l-4 border-l-destructive bg-card p-3 text-sm">
          <div className="mb-1.5 font-medium text-destructive">失敗清單</div>
          <ul className="space-y-1">
            {result.failed.map((f) => (
              <li
                key={f.logId}
                className="flex flex-wrap items-center gap-x-2 text-destructive"
              >
                <Link
                  href={links.approval(f.logId)}
                  className="font-mono text-xs underline-offset-2 hover:underline"
                  title={f.logId}
                >
                  {f.logId.slice(0, 8)}…
                </Link>
                <span className="text-xs">— {f.reason}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">
            提示：狀態被他人變更通常是因為其他簽核者剛好同步處理。請重新整理列表後再試。
          </p>
        </div>
      )}
      <div className="flex justify-end">
        <Button
          type="button"
          onClick={onClose}
          className="bg-primary text-primary-foreground hover:bg-primary/90"
        >
          關閉
        </Button>
      </div>
    </div>
  );
}

/**
 * 卡住日誌強制處理 modal:
 *   - 卡得夠久(提醒設定的天數):可「強制退回填表人」(寫原因,日誌回到 draft 讓填表人重整 / 刪除)
 *   - 卡得更久:另開「直接刪除」(極端情況,audit trigger 留證)
 * 兩個動作都要求二次確認,避免誤刪。
 */
function ForceActionModal({
  log,
  stuckDays,
  deletableDays,
  onClose,
  onDone,
}: {
  log: LogRow;
  stuckDays: number;
  /** 卡幾天才能刪除 */
  deletableDays: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const [mode, setMode] = useState<"reject" | "delete">("reject");
  const [reason, setReason] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [isPending, startTransition] = useTransition();
  // 鎖背景捲動 + ESC 關閉(pending 中不關)
  useBodyScrollLock(true);
  useEscToClose(true, onClose, !isPending);
  const canDelete = stuckDays >= deletableDays;
  const caseLabel = log.cases?.name ?? "（未命名案件）";
  const dateLabel = formatDateTW(log.log_date);

  function submit() {
    startTransition(async () => {
      if (mode === "reject") {
        const r = await forceRejectStuckLogAction({
          logId: log.id,
          comment: reason.trim(),
        });
        if (!r.ok) {
          toast.error(r.error);
          return;
        }
        toast.success("已強制退回填表人");
        onDone();
      } else {
        if (confirmText.trim() !== "刪除") {
          toast.error("請輸入「刪除」二字確認");
          return;
        }
        const r = await forceDeleteStuckLogAction({ logId: log.id });
        if (!r.ok) {
          toast.error(r.error);
          return;
        }
        toast.success("已刪除日誌（有留操作紀錄）");
        onDone();
      }
    });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="強制處理卡住日誌"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isPending) onClose();
      }}
    >
      <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-lg bg-white p-5 shadow-xl md:rounded-lg md:p-6">
        <div className="mb-3 flex items-start justify-between gap-2">
          <h2 className="text-lg font-semibold text-primary md:text-xl">
            強制處理（卡 {stuckDays} 天）
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isPending}
            className="text-muted-foreground hover:text-foreground disabled:opacity-50"
            aria-label="關閉"
          >
            ×
          </button>
        </div>

        <div className="mb-4 rounded-md border border-border bg-surface px-3 py-2 text-sm">
          <div className="font-medium text-primary">{caseLabel}</div>
          <div className="text-muted-foreground">
            {dateLabel} · {log.profiles?.full_name ?? "未知填表人"}
          </div>
        </div>

        <div
          role="tablist"
          aria-label="處理方式"
          className="mb-4 inline-flex w-full rounded-md border border-border bg-card p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "reject"}
            onClick={() => setMode("reject")}
            className={`flex-1 rounded-[5px] px-3 py-1.5 text-sm font-medium ${
              mode === "reject"
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-muted-foreground hover:bg-background"
            }`}
          >
            退回填表人
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "delete"}
            onClick={() => canDelete && setMode("delete")}
            disabled={!canDelete}
            title={
              canDelete
                ? "整份刪除（會留操作紀錄）"
                : `卡 ${deletableDays} 天以上才能刪除`
            }
            className={`flex-1 rounded-[5px] px-3 py-1.5 text-sm font-medium ${
              mode === "delete"
                ? "bg-destructive text-white shadow-sm"
                : "text-muted-foreground hover:bg-background"
            } ${!canDelete ? "cursor-not-allowed opacity-50" : ""}`}
          >
            刪除整份
          </button>
        </div>

        {mode === "reject" ? (
          <>
            <p className="mb-2 text-sm text-muted-foreground">
              日誌會退回成「草稿」狀態，填表人可以重整或自行刪除。會留一筆退回紀錄。
            </p>
            <Textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="退回原因（必填，例：放太久沒處理，請填表人確認後重送）"
              className="mb-4"
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={isPending}
                onClick={onClose}
                className="border-border"
              >
                取消
              </Button>
              <Button
                type="button"
                onClick={submit}
                disabled={isPending || !reason.trim()}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {isPending ? "處理中…" : "強制退回"}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="mb-3 rounded-md border border-border border-l-4 border-l-destructive bg-card px-3 py-2.5 text-sm text-destructive">
              ⚠ 此動作會 <strong>永久刪除整份日誌</strong>（含照片、簽名、簽核紀錄）。
              系統會留下完整的操作紀錄（誰、何時、刪了什麼）。
              一般情況請選「退回填表人」。
            </div>
            <p className="mb-2 text-sm text-muted-foreground">
              請輸入「<strong>刪除</strong>」二字確認：
            </p>
            <input
              type="text"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder="刪除"
              className="mb-4 h-11 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-destructive focus-visible:ring-2 focus-visible:ring-danger-line"
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={isPending}
                onClick={onClose}
                className="border-border"
              >
                取消
              </Button>
              <Button
                type="button"
                onClick={submit}
                disabled={isPending || confirmText.trim() !== "刪除"}
                className="bg-destructive text-white hover:bg-danger-strong"
              >
                {isPending ? "刪除中…" : "確認刪除"}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
