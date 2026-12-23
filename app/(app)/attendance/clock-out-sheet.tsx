"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Camera, NotebookPen, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { taipeiClock, taipeiDay } from "@/lib/attendance/punch";
import { preparePhotoForUpload } from "@/lib/compress-photo";
import type { NewClock } from "@/lib/offline-clock-queue";
import { removeReport } from "@/lib/offline-report-queue";
import { useBodyScrollLock } from "@/lib/use-modal-behavior";
import { sendStoredReport, storeReport } from "../field-reports/send-report";

/** 正要離開的工地;day = 那一段是哪一天(YYYY-MM-DD) */
export type Leaving = { case_id: string; label: string; day: string };

/**
 * 按下「下班打卡」或「到下一個工地」那一刻的卡:時間在那時候就定了,回報寫再久也不會變晚。
 * 到下一個工地的時候,卡是下一個工地的上班卡,回報是正要離開的那一個(leaving)。
 */
export type ClockOutIntent = { clock: NewClock; pressedAt: string; leaving?: Leaving };

/** 更新前存在手機裡的沒有 leaving:那時候只有下班會問,離開的就是下班卡那個工地 */
export function leavingOf({ clock, pressedAt, leaving }: ClockOutIntent): Leaving | null {
  if (leaving) return leaving;
  if (!clock.case_id) return null;
  return { case_id: clock.case_id, label: clock.site_label ?? "", day: taipeiDay(pressedAt) };
}

const MAX_PHOTOS = 6;

/**
 * 離開工地先回報(2026-12-23):下班、到下一個工地都會問,一個工地問一次。
 *
 * 順序:回報先存進手機 → 打卡 → 送回報。
 *   - 卡跟回報分開送,回報傳不上去不影響卡
 *   - 送到一半斷線或關掉:卡與回報都還在手機裡,各自補送;重送不會變兩筆
 *   - 主任可以改成寫施工日誌:先打卡,再打開日誌;已經寫了幾句的話一起送成回報,日誌裡帶得進去
 *   - 卡打不進去(打卡功能關掉之類)→ 留在這一頁,寫好的內容不會不見
 */
export function ClockOutSheet({
  accountId,
  clock,
  pressedAt,
  leaving,
  reportedCount,
  logHref,
  logStarted,
  logWritten,
  punch,
  onClose,
}: {
  accountId: string;
  clock: NewClock;
  pressedAt: string;
  leaving: Leaving;
  reportedCount: number;
  /** 寫這個工地的施工日誌要去哪;null = 不能寫日誌的人 */
  logHref: string | null;
  /** 今天已經存了草稿 */
  logStarted: boolean;
  /** 問到一半去把日誌寫完了再回來 → 不用再回報,只剩打卡 */
  logWritten: boolean;
  punch: (clock: NewClock) => Promise<boolean>;
  /** reportSent = 這次有回報送到伺服器;openLog = 接著打開日誌 */
  onClose: (done: { reportSent: boolean; openLog?: string }) => void;
}) {
  /** 不是下班,是要去下一個地方 */
  const moving = clock.event_type === "clock_in";
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<{ file: File; url: string }[]>([]);
  const [step, setStep] = useState<"idle" | "photos" | "punching" | "reporting">("idle");
  /** 卡已經打好,只剩回報沒送成 */
  const [punched, setPunched] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const urls = useRef<string[]>([]);
  useBodyScrollLock(true);

  useEffect(() => {
    const list = urls.current;
    return () => list.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  const busy = step !== "idle";
  const hasReport = text.trim() !== "" || photos.length > 0;

  async function pick(files: FileList | null) {
    if (!files?.length) return;
    setStep("photos");
    const images = Array.from(files)
      .filter((f) => f.type.startsWith("image/"))
      .slice(0, MAX_PHOTOS - photos.length);
    const added: { file: File; url: string }[] = [];
    for (const f of images) {
      const res = await preparePhotoForUpload(f);
      if (!res.ok) {
        toast.error("有一張照片太大，沒有加進來");
        continue;
      }
      const url = URL.createObjectURL(res.file);
      urls.current.push(url);
      added.push({ file: res.file, url });
    }
    setPhotos((p) => [...p, ...added]);
    setStep("idle");
    if (input.current) input.current.value = "";
  }

  async function finish(withReport: boolean, thenLog = false) {
    setStep(punched ? "reporting" : "punching");
    let reportSent = false;
    try {
      const report = withReport
        ? await storeReport(accountId, {
            case_id: leaving.case_id,
            client_created_at: pressedAt,
            note: text.trim(),
            photos: [],
            files: photos.map((p) => ({ blob: p.file, name: p.file.name })),
            submit_lat: clock.lat,
            submit_lng: clock.lng,
            submit_accuracy_m: clock.accuracy_m,
          })
        : null;
      if (!punched) {
        const ok = await punch(clock);
        if (!ok) {
          if (report?.stored) {
            await removeReport(report.item.id).catch(() => {});
          }
          return;
        }
        setPunched(true);
      }
      if (report) {
        setStep("reporting");
        const res = await sendStoredReport(accountId, report);
        if (res.status === "failed") {
          toast.error("卡已經打了，回報沒送出去", { description: res.error });
          return;
        }
        reportSent = res.status === "sent";
        if (reportSent) toast.success("回報送出了");
        else toast.success("回報先存在手機裡", { description: "有網路會自動送出" });
      }
      if (thenLog && logHref) {
        if (navigator.onLine) {
          onClose({ reportSent, openLog: logHref });
          return;
        }
        toast("現在沒有網路，打不開日誌", { description: "有網路之後到「日誌」再寫" });
      }
      onClose({ reportSent });
    } finally {
      setStep("idle");
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="離開工地回報"
      className="fixed inset-0 z-50 flex flex-col bg-black/40"
    >
      <div className="mt-auto max-h-[92dvh] w-full overflow-y-auto overscroll-contain rounded-t-2xl bg-card p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:m-auto md:max-w-lg md:rounded-2xl">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-semibold text-primary">
              {punched
                ? "卡打好了，再送一次回報"
                : `${taipeiClock(pressedAt)} ${moving ? "離開，在這裡做了什麼？" : "下班，今天做了什麼？"}`}
            </h2>
            <p className="mt-1 break-words text-base font-medium text-foreground">{leaving.label}</p>
            {moving && (
              <p className="mt-0.5 break-words text-sm text-muted-foreground">接著到 {clock.site_label || "下一個地方"}</p>
            )}
            {reportedCount > 0 && (
              <p className="mt-0.5 text-sm text-muted-foreground">這裡今天已經回報過 {reportedCount} 則</p>
            )}
          </div>
          {!punched && (
            <button
              type="button"
              onClick={() => onClose({ reportSent: false })}
              disabled={busy}
              aria-label={moving ? "還沒要離開，關掉" : "還沒要下班，關掉"}
              className="-mr-2 -mt-2 inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-background disabled:opacity-50"
            >
              <X className="size-6" aria-hidden />
            </button>
          )}
        </div>

        {logWritten && (
          <>
            <p className="mt-4 text-base text-foreground">施工日誌寫好了，不用再回報。</p>
            <Button
              type="button"
              disabled={busy}
              onClick={() => void finish(false)}
              className="mt-4 h-16 w-full rounded-lg text-xl font-semibold"
            >
              {busy ? "打卡中…" : moving ? "打卡離開" : "下班打卡"}
            </Button>
          </>
        )}
        {!logWritten && (
        <>
        {logHref && !punched && (
          <>
            <Button
              type="button"
              disabled={busy}
              onClick={() => void finish(hasReport, true)}
              className="mt-4 h-14 w-full rounded-lg text-lg font-semibold"
            >
              <NotebookPen className="size-5" aria-hidden />
              {logStarted ? "接著寫施工日誌" : "寫施工日誌"}
            </Button>
            <p className="mt-4 text-sm text-muted-foreground">或簡單回報</p>
          </>
        )}

        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          maxLength={2000}
          disabled={busy}
          aria-label="回報內容"
          placeholder="一句話就好，或拍一張照片"
          className={`text-lg ${logHref && !punched ? "mt-1.5" : "mt-4"}`}
        />

        <ul className="mt-3 grid grid-cols-4 gap-2">
          {photos.map((p) => (
            <li key={p.url} className="relative aspect-square overflow-hidden rounded-md border border-border">
              {/* eslint-disable-next-line @next/next/no-img-element -- 手機裡的照片預覽 */}
              <img src={p.url} alt="" className="size-full object-cover" />
              <button
                type="button"
                disabled={busy}
                onClick={() => setPhotos((list) => list.filter((x) => x.url !== p.url))}
                aria-label="拿掉這張"
                className="absolute right-0 top-0 inline-flex size-11 items-start justify-end p-1"
              >
                <span className="rounded-full bg-black/60 p-1 text-white">
                  <X className="size-4" aria-hidden />
                </span>
              </button>
            </li>
          ))}
          {photos.length < MAX_PHOTOS && (
            <li className={photos.length === 0 ? "col-span-4" : "aspect-square"}>
              <label className="flex size-full min-h-14 cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-border-strong text-base text-primary has-disabled:opacity-50">
                <Camera className="size-5 text-copper" aria-hidden />
                <span className={photos.length === 0 ? "" : "sr-only"}>
                  {step === "photos" ? "處理照片中…" : "拍照或選照片"}
                </span>
                <input
                  ref={input}
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={busy}
                  onChange={(e) => void pick(e.target.files)}
                  className="sr-only"
                />
              </label>
            </li>
          )}
        </ul>

        <Button
          type="button"
          disabled={busy || !hasReport}
          onClick={() => void finish(true)}
          className="mt-4 h-16 w-full rounded-lg text-xl font-semibold"
        >
          {step === "punching"
            ? "打卡中…"
            : step === "reporting"
              ? "卡打好了，回報送出中…"
              : punched
                ? "再送一次回報"
                : moving
                  ? "送出回報並離開"
                  : "送出回報並下班"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => (punched ? onClose({ reportSent: false }) : void finish(false))}
          className="mt-3 h-14 w-full rounded-lg text-lg"
        >
          {punched ? "不回報了" : moving ? "這次先不回報，直接離開" : "這次先不回報，直接下班"}
        </Button>
        </>
        )}
      </div>
    </div>
  );
}
