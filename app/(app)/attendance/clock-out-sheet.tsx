"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Camera, NotebookPen, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { SubVendorFields } from "@/components/sub-vendors";
import { taipeiClock } from "@/lib/attendance/punch";
import { preparePhotoForUpload } from "@/lib/compress-photo";
import type { NewClock } from "@/lib/offline-clock-queue";
import { subVendorsError, type SubVendor } from "@/lib/logs/sub-vendors";
import { removeReport } from "@/lib/offline-report-queue";
import { useBodyScrollLock } from "@/lib/use-modal-behavior";
import { sendStoredReport, storeReport } from "../field-reports/send-report";

/** 今天去過、還沒回報的一個工地;day = 那一班是哪一天(YYYY-MM-DD) */
export type ReportSite = { case_id: string; label: string; day: string };

/**
 * 按下「下班打卡」那一刻的卡:時間在那時候就定了,回報寫再久也不會變晚。
 * sites = 這一班要回報的工地(照去的順序),at = 問到第幾個。卡跟著第一個一起打。
 */
export type ClockOutIntent = { clock: NewClock; sites: ReportSite[]; at: number };

const MAX_PHOTOS = 6;

/**
 * 收工回報(2026-12-27 Phil):換工地不問,打下班卡時把今天去過、還沒回報的工地一個一個問完。
 * 這個視窗一次問一個工地;第一個連下班卡一起送,後面的只送回報(alreadyPunched)。
 *
 * 順序:回報先存進手機 → 打卡 → 送回報。
 *   - 卡跟回報分開送,回報傳不上去不影響卡
 *   - 送到一半斷線或關掉:卡與回報都還在手機裡,各自補送;重送不會變兩筆
 *   - 說明一定要寫,只有照片不算回報
 *   - 主任可以改成寫施工日誌:先打卡,再打開日誌;已經寫了幾句或拍了照的話一起送成回報,日誌裡帶得進去
 *   - 卡打不進去(打卡功能關掉之類)→ 留在這一頁,寫好的內容不會不見
 */
export function ClockOutSheet({
  accountId,
  clock,
  site,
  nth,
  total,
  alreadyPunched,
  logHref,
  logStarted,
  logWritten,
  askSubs,
  punch,
  onClose,
}: {
  accountId: string;
  clock: NewClock;
  site: ReportSite;
  /** 第幾個工地 / 一共幾個 */
  nth: number;
  total: number;
  /** 下班卡在前一個工地就打好了,這裡只剩回報 */
  alreadyPunched: boolean;
  /** 寫這個工地的施工日誌要去哪;null = 不能寫日誌的人 */
  logHref: string | null;
  /** 今天已經存了草稿 */
  logStarted: boolean;
  /** 問到一半去把日誌寫完了再回來 → 不用再回報,只剩打卡 */
  logWritten: boolean;
  /** 主任、領班:多問有沒有下包廠商進場 */
  askSubs: boolean;
  punch: (clock: NewClock) => Promise<boolean>;
  /** reportSent = 這次有回報送到伺服器;openLog = 接著打開日誌;stay = 還沒要下班,卡沒有打 */
  onClose: (done: { reportSent: boolean; openLog?: string; stay?: boolean }) => void;
}) {
  const pressedAt = clock.client_created_at;
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<{ file: File; url: string }[]>([]);
  const [step, setStep] = useState<"idle" | "photos" | "punching" | "reporting">("idle");
  const [punched, setPunched] = useState(alreadyPunched);
  /** 這個工地的回報送過一次、沒送成 */
  const [retrying, setRetrying] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const urls = useRef<string[]>([]);
  useBodyScrollLock(true);

  useEffect(() => {
    const list = urls.current;
    return () => list.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  const [subs, setSubs] = useState<SubVendor[]>([]);
  const busy = step !== "idle";
  const hasReport = text.trim() !== "";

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
    const wrong = withReport ? subVendorsError(subs) : null;
    if (wrong) {
      toast.error(wrong);
      return;
    }
    setStep(punched ? "reporting" : "punching");
    let reportSent = false;
    try {
      const report = withReport
        ? await storeReport(accountId, {
            case_id: site.case_id,
            client_created_at: pressedAt,
            note: text.trim(),
            photos: [],
            files: photos.map((p) => ({ blob: p.file, name: p.file.name })),
            ...(subs.length > 0 ? { subs } : {}),
            // 人在最後一個工地打下班卡,前面工地的回報不能帶這裡的位置
            ...(site.case_id === clock.case_id
              ? { submit_lat: clock.lat, submit_lng: clock.lng, submit_accuracy_m: clock.accuracy_m }
              : { submit_lat: null, submit_lng: null, submit_accuracy_m: null }),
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
          setRetrying(true);
          toast.error("下班卡已經打了，回報沒送出去", { description: res.error });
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
      aria-label="下班回報"
      className="fixed inset-0 z-50 flex flex-col bg-black/40"
    >
      <div className="mt-auto max-h-[92dvh] w-full overflow-y-auto overscroll-contain rounded-t-2xl bg-card p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:m-auto md:max-w-lg md:rounded-2xl">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-semibold text-primary">
              {retrying
                ? "卡打好了，再送一次回報"
                : punched
                  ? "今天在這裡做了什麼？"
                  : `${taipeiClock(pressedAt)} 下班，今天在這裡做了什麼？`}
            </h2>
            <p className="mt-1 break-words text-base font-medium text-foreground">{site.label}</p>
            {total > 1 && (
              <p className="mt-0.5 text-sm text-muted-foreground">
                今天去過的工地要各回報一次，這是第 {nth} 個，共 {total} 個
              </p>
            )}
          </div>
          {!punched && (
            <button
              type="button"
              onClick={() => onClose({ reportSent: false, stay: true })}
              disabled={busy}
              aria-label="還沒要下班，關掉"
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
              onClick={() => (punched ? onClose({ reportSent: false }) : void finish(false))}
              className="mt-4 h-16 w-full rounded-lg text-xl font-semibold"
            >
              {punched ? (nth < total ? "下一個工地" : "好") : busy ? "打卡中…" : "下班打卡"}
            </Button>
          </>
        )}
        {!logWritten && (
        <>
        {logHref && !retrying && (
          <>
            <Button
              type="button"
              disabled={busy}
              onClick={() => void finish(hasReport || photos.length > 0, true)}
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
          aria-describedby="site-report-rule"
          placeholder="誰、在哪裡、做什麼、做到哪裡？"
          className={`text-lg ${logHref && !retrying ? "mt-1.5" : "mt-4"}`}
        />
        <p id="site-report-rule" className="mt-1.5 text-sm text-muted-foreground">
          以說明為主，照片為輔。只有照片、說明看不出做了什麼，不算回報。
        </p>

        {askSubs && (
          <div className="mt-2">
            <SubVendorFields value={subs} onChange={setSubs} disabled={busy} />
          </div>
        )}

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
              ? "回報送出中…"
              : retrying
                ? "再送一次回報"
                : punched
                  ? "送出回報"
                  : "送出回報並下班"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => (punched ? onClose({ reportSent: false }) : void finish(false))}
          className="mt-3 h-14 w-full rounded-lg text-lg"
        >
          {punched ? "這個工地先不回報" : "這個工地先不回報，下班打卡"}
        </Button>
        </>
        )}
      </div>
    </div>
  );
}
