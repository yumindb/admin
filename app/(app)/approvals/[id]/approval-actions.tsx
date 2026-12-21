"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import SignatureCanvas from "react-signature-canvas";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  approveStageAction,
  endorseLogAction,
  rejectStageAction,
  nextPendingRedirect,
  getPendingCount,
} from "./actions";
import {
  stampSignatureAction,
  uploadSignatureAction,
} from "../../logs/[id]/photo-actions";
import {
  readRememberedSig,
  writeRememberedSig,
  clearRememberedSig,
} from "@/lib/remembered-signature";
import type { ApprovalStage } from "@/lib/types";
import { STAGE_VERB } from "@/lib/approvals/stages";
import { BRAND } from "@/lib/brand-colors";

const VERB = STAGE_VERB;

export function ApprovalActions({
  logId,
  stage,
  stampUrl,
  accountId,
  mode: panelMode = "stage",
}: {
  logId: string;
  stage: ApprovalStage;
  /** 簽名圖章預覽 URL(已上傳的人才有;2026-07 Phil 先試用)。有值時預設用蓋章。 */
  stampUrl?: string | null;
  /** 登入中的帳號 — 記住的簽名依帳號分開存 */
  accountId: string;
  /**
   * "stage" = 關卡簽核(通過 / 退回,推進流程);
   * "endorse" = 審閱人加簽(2026-09-13):只簽名 + 選填意見,不能退回、不動流程
   */
  mode?: "stage" | "endorse";
}) {
  const router = useRouter();
  const endorse = panelMode === "endorse";
  const sigRef = useRef<SignatureCanvas>(null);
  const [mode, setMode] = useState<"approve" | "reject">("approve");
  // 簽名方式:有圖章的人預設蓋章(這正是圖章的目的 — 免手寫),可切回手寫
  const [signMethod, setSignMethod] = useState<"stamp" | "draw">(
    stampUrl ? "stamp" : "draw",
  );
  const [comment, setComment] = useState("");
  // 退回原因 chip 改成 toggle:每個 chip 可獨立選/取消,送出時與自由文字合併
  const [selectedChips, setSelectedChips] = useState<string[]>([]);
  // 「記住簽名」勾選 — 預設根據是否已有 cache 推斷:有就維持勾,沒就不勾
  const [remember, setRemember] = useState(false);
  const [hasStoredSig, setHasStoredSig] = useState(false);
  const [isPending, startTransition] = useTransition();

  // mount 時若有 60min 內的快取簽名 → 自動套用 + 預設「記住」也勾上
  // (signMethod 進 deps:從「蓋章」切回「手寫」時 canvas 才剛 mount,要重套)
  useEffect(() => {
    if (mode !== "approve" || signMethod !== "draw") return;
    const stored = readRememberedSig(accountId);
    if (stored && sigRef.current) {
      try {
        sigRef.current.fromDataURL(stored.dataUrl);
        setRemember(true);
        setHasStoredSig(true);
      } catch {
        // canvas 還沒 mount 完成 — 略過
      }
    }
  }, [mode, signMethod, accountId]);

  function toggleChip(chip: string) {
    setSelectedChips((prev) =>
      prev.includes(chip) ? prev.filter((c) => c !== chip) : [...prev, chip],
    );
  }

  // chips 與自由文字合併:chips 用「、」串,後接自由文字(若有)
  function buildRejectComment(): string {
    const chipPart = selectedChips.join("、");
    const freeText = comment.trim();
    if (chipPart && freeText) return `${chipPart}\n${freeText}`;
    return chipPart || freeText;
  }

  function clearSig() {
    sigRef.current?.clear();
    setHasStoredSig(false);
  }

  function handleApprove() {
    const useStamp = signMethod === "stamp" && !!stampUrl;
    if (!useStamp) {
      if (sigRef.current?.isEmpty()) {
        toast.error(`請在下方簽名再${VERB[stage]}`);
        return;
      }
    }
    let signaturePromise: Promise<string>;
    if (useStamp) {
      // 蓋章:server 端把圖章複製成本次簽核的快照檔
      signaturePromise = (async () => {
        const res = await stampSignatureAction();
        if (!res.ok) throw new Error(res.error);
        return res.path;
      })();
    } else {
      const dataUrl = sigRef.current?.toDataURL("image/png");
      if (!dataUrl) {
        toast.error("簽名讀取失敗，請重試");
        return;
      }
      // 套用 remember 設定 — 勾選保留 60min,取消勾就清掉 cache
      if (remember) writeRememberedSig(accountId, dataUrl);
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
      let signatureUrl: string;
      try {
        signatureUrl = await signaturePromise;
      } catch (e) {
        toast.error((e as Error).message);
        return;
      }
      if (endorse) {
        const res = await endorseLogAction({
          logId,
          signatureUrl,
          comment: comment.trim() || undefined,
        });
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        toast.success("已加簽", {
          description: "只記錄在系統裡，不會印在 PDF 上",
        });
        router.push("/approvals");
        router.refresh();
        return;
      }
      const res = await approveStageAction({
        logId,
        signatureUrl,
        comment: comment.trim() || undefined,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      // 加進度計數 — Phil 想知道「+1 / 還剩 N 份」
      const remaining = await getPendingCount(logId);
      const tail =
        remaining > 0 ? `還剩 ${remaining} 份，跳下一份…` : "待簽的都處理完了";
      toast.success(`已${VERB[stage]}`, { description: tail });
      await nextPendingRedirect(logId);
    });
  }

  function handleReject() {
    const finalComment = buildRejectComment();
    if (!finalComment) {
      toast.error("退回時請填寫原因");
      return;
    }
    startTransition(async () => {
      const res = await rejectStageAction({ logId, comment: finalComment });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const remaining = await getPendingCount(logId);
      toast.success("已退回", {
        description:
          remaining > 0 ? `還剩 ${remaining} 份，跳下一份…` : "全部處理完了",
      });
      await nextPendingRedirect(logId);
    });
  }

  return (
    <div className="rounded-lg border border-border bg-card p-5 md:p-6">
      {/* 加簽沒有「退回」— 那是關卡的事;審閱人只能簽名 + 留意見 */}
      {!endorse && (
      <div className="mb-4 inline-flex rounded-md border border-border p-1">
        <button
          type="button"
          onClick={() => setMode("approve")}
          className={`inline-flex min-h-11 items-center rounded-sm px-5 text-sm transition-colors ${
            mode === "approve"
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          通過
        </button>
        <button
          type="button"
          onClick={() => setMode("reject")}
          className={`inline-flex min-h-11 items-center rounded-sm px-5 text-sm transition-colors ${
            mode === "reject"
              ? "bg-destructive text-white"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          退回
        </button>
      </div>
      )}

      {mode === "approve" ? (
        <div>
          {/* 有圖章的人:蓋章 / 手寫 切換(2026-07 Phil 先試用) */}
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
            <div>
              <p className="mb-2 text-sm text-muted-foreground">
                將以下方的簽名圖章簽署，PDF 會呈現這個簽名
              </p>
              <div className="rounded-md border border-border bg-white p-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={stampUrl} alt="簽名圖章" className="mx-auto max-h-32" />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                想換圖：到「我的帳號」→「簽名圖章」更換
              </p>
            </div>
          ) : (
            <>
              <p className="mb-2 text-sm text-muted-foreground">
                在下方手寫板簽名後按「{VERB[stage]}」
              </p>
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
                      // 響應式高度:橫向手機 / 矮螢幕用較小高度避免擠出畫面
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
            </>
          )}

          {/* 意見 =「通過,但下次注意一下」。2026-08-04 前這欄寫了沒人看得到
              (只躺在日誌最底下的簽核歷程),現在填了會發站內消息給主任
              與前面關卡的經手人 — 文案要講清楚,不然沒人知道它會送出去。 */}
          <label className="mt-3 block text-sm text-muted-foreground">
            意見（選填）— 填了會發消息通知主任，他一登入就看得到
            <Textarea
              rows={2}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="例如：這幾張照片再補拍清楚一點、下次記得填點工人數"
              className="mt-1.5"
            />
          </label>

          <Button
            size="xl"
            onClick={handleApprove}
            disabled={isPending}
            className="mt-4 w-full bg-primary text-primary-foreground hover:bg-primary/90"
          >
            {isPending ? "處理中…" : VERB[stage]}
          </Button>
        </div>
      ) : (
        <div>
          <p className="mb-2 text-sm text-muted-foreground">
            選常用原因（可複選），或自由輸入
          </p>
          <div className="mb-3 flex flex-wrap gap-2">
            {[
              "照片不夠清楚",
              "工項數量怪怪的",
              "請補拍照片",
              "工項漏報",
              "備註不清楚",
              "跟我口頭交代不一樣",
              "天氣對不上",
              "外包人數對不起來",
            ].map((r) => {
              const active = selectedChips.includes(r);
              return (
                <button
                  key={r}
                  type="button"
                  onClick={() => toggleChip(r)}
                  aria-pressed={active}
                  className={`min-h-[44px] rounded-md border px-3 text-sm transition-colors ${
                    active
                      ? "border-destructive bg-danger-soft text-destructive"
                      : "border-border bg-white text-foreground hover:bg-surface"
                  }`}
                >
                  {active ? "✓ " : ""}
                  {r}
                </button>
              );
            })}
          </div>

          {/* 已選 chip 列在 textarea 上方，點即可移除 */}
          {selectedChips.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5 rounded-md border border-border bg-surface px-2 py-2">
              <span className="self-center text-xs text-muted-foreground">
                已選原因：
              </span>
              {selectedChips.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => toggleChip(r)}
                  className="inline-flex items-center gap-1 rounded-full border border-destructive/40 bg-white px-2 py-0.5 text-xs text-destructive hover:bg-danger-soft"
                  aria-label={`移除「${r}」`}
                >
                  {r}
                  <span aria-hidden>×</span>
                </button>
              ))}
            </div>
          )}

          <Textarea
            rows={3}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="自由輸入補充說明（與上方 chips 一起送出）…"
          />
          <Button
            size="xl"
            onClick={handleReject}
            disabled={isPending || !buildRejectComment()}
            className="mt-4 w-full bg-destructive text-white hover:bg-danger-strong"
          >
            {isPending ? "處理中…" : "退回"}
          </Button>
        </div>
      )}

    </div>
  );
}
