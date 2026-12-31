"use client";

import { useEffect, useState } from "react";
import { useBodyScrollLock } from "@/lib/use-modal-behavior";
import { BRAND } from "@/lib/brand-colors";

/**
 * 首次登入的角色歡迎小卡 —— 依角色列出「最基本的 3-4 件事」,讓人不被系統嚇到。
 *
 * 顯示時機:登入後任一頁載入時,若這台裝置沒被「以後不再顯示」過就彈一次。
 * 記憶方式:localStorage(裝置-local,不進 DB,不需 migration)。
 *   - 勾「以後不再顯示」→ 永久記住(localStorage)
 *   - 不勾直接關 → 只記這個 session(sessionStorage),下次登入還會親切提醒一次
 *
 * 內容與 /manual.html 的「角色速查卡」同一套,改版時兩邊一起更新。
 */

type Role =
  | "field_assistant"
  | "site_supervisor"
  | "office_staff"
  | "reviewer"
  | "owner";

type CardDef = {
  title: string;
  color: string;
  line: string;
  items: [string, string][];
  manualHash: string;
  /** 教學影片(免登入的 /videos/*.mp4,點了原生播放) — 與 manual.html 速查卡同步 */
  videos: { href: string; label: string }[];
};

const CARDS: Record<Role, CardDef> = {
  field_assistant: {
    title: "現場人員",
    color: BRAND.success,
    line: "你只要顧好兩件事：打卡、拍照回報。",
    items: [
      ["到工地", "首頁按「打卡」→ 上班打卡；到下一個工地再打一次；收工按下班打卡，寫一句今天做了什麼。"],
      ["看到狀況", "首頁按「回報」→ 寫做了什麼、附照片 → 送出。"],
      ["要請假", "首頁下面的「請假」→ 新請假，系統會自動往上送。"],
    ],
    manualHash: "field",
    videos: [
      { href: "/videos/field-basics.mp4", label: "打卡與拍照回報（3 分鐘）" },
      { href: "/videos/field-leave.mp4", label: "用手機請假（1 分半）" },
      { href: "/videos/line-binding.mp4", label: "LINE 通知綁定（2 分鐘）" },
    ],
  },
  site_supervisor: {
    title: "工地主任",
    color: BRAND.info,
    line: "每天收工花五分鐘填一份日誌，就完成大半工作。",
    items: [
      ["填日誌", "「日誌」→ 新日誌：勾工項、按數量、簽名、送出。"],
      ["打卡", "首頁按「打卡」；到下一個工地再打一次。"],
      ["臨時追加的工作", "填日誌時按「新增臨時項」記一筆。"],
      ["幫忙簽假單", "首頁的「請假」出現紅色數字時，點進去核准。"],
    ],
    manualHash: "supervisor",
    videos: [
      { href: "/videos/supervisor-log.mp4", label: "施工日誌從填到送（2 分半）" },
      { href: "/videos/line-binding.mp4", label: "LINE 通知綁定（2 分鐘）" },
    ],
  },
  office_staff: {
    title: "辦公室助理",
    color: BRAND.deepCopper,
    line: "案件和帳的管家 —— 畫面上的紅色數字，點進去處理就對了。",
    items: [
      ["開案 + 匯標單", "「案件總覽」→ 開新案件 → 匯入工項。"],
      ["審核日誌", "「待審核」有紅字 → 點開對數量 → 通過或退回。"],
      ["月底追加收款", "未簽約 → 補單價 → 打包成追加合約。"],
      ["有人忘打卡", "「報表 → 現場出勤」按「補登打卡」。"],
    ],
    manualHash: "office",
    videos: [
      { href: "/videos/office-overview.mp4", label: "系統全覽（3 分鐘，建議電腦看）" },
      { href: "/videos/line-binding.mp4", label: "LINE 通知綁定（2 分鐘）" },
    ],
  },
  reviewer: {
    title: "審閱人",
    color: BRAND.slate,
    line: "辦公室審核過的日誌，想簽就簽；簽名只留在系統，不會印在 PDF 上。",
    items: [
      ["加簽日誌", "上方「加簽」→ 點開看內容 → 簽名（可留意見）。簽不簽都不影響流程。"],
      ["看歷史", "「日誌」和「案件總覽」都看得到，只是不能改。"],
      ["要請假", "「請假」→ 新請假，直接送給核定人。"],
    ],
    manualHash: "reviewer",
    videos: [
      { href: "/videos/line-binding.mp4", label: "LINE 通知綁定（2 分鐘）" },
    ],
  },
  owner: {
    title: "核定人",
    color: BRAND.navy,
    line: "綠色不用管，黃色瞄一眼，紅色點進去。",
    items: [
      ["早上滑儀表板", "有紅燈點進去，沒紅燈就放心。"],
      ["核定日誌", "「待核定」→ 看照片 → 簽名核定（可一次批簽多份）。"],
      ["看現場照片", "「現場回報」隨時看得到現場拍的照片（電腦在上方「現場」，手機按底部「全部」）。"],
    ],
    manualHash: "boss",
    videos: [
      { href: "/videos/owner-overview.mp4", label: "核定與儀表板（1 分半）" },
      { href: "/videos/line-binding.mp4", label: "LINE 通知綁定（2 分鐘）" },
    ],
  },
};

/** 打卡功能關掉時,拿掉教打卡的那幾條與影片名稱裡的「打卡」 */
function withoutPunch(c: CardDef): CardDef {
  return {
    ...c,
    line: c.line.replace("你只要顧好兩件事：打卡、拍照回報。", "你只要顧好一件事：拍照回報。"),
    items: c.items.filter(([label, desc]) => !`${label}${desc}`.includes("打卡")),
    videos: c.videos.map((v) => ({ ...v, label: v.label.replace("打卡與拍照回報", "拍照回報") })),
  };
}

// 記憶鑰匙「依帳號」分開 —— 同一台裝置換不同帳號登入,各自都會看到自己的卡一次。
// (共用電腦、或切換角色測試時才不會被別人關過的狀態蓋掉)
const keyFor = (userId: string) => `yumin_welcome_v1_${userId}`;

export function RoleWelcomeCard({
  role,
  fullName,
  userId,
  punchOn,
}: {
  role: string;
  /** 打卡功能開著沒;關掉時不教打卡 */
  punchOn: boolean;
  fullName: string;
  userId: string;
}) {
  const [open, setOpen] = useState(false);
  const [dontShow, setDontShow] = useState(true);

  const base = CARDS[role as Role];
  const card = base && !punchOn ? withoutPunch(base) : base;
  const storageKey = keyFor(userId);

  useEffect(() => {
    if (!card) return;
    try {
      if (localStorage.getItem(storageKey) === "1") return; // 這帳號永久關過
      if (sessionStorage.getItem(storageKey) === "1") return; // 這帳號這 session 關過
      setOpen(true);
    } catch {
      // 隱私模式等 storage 不可用 → 就當作沒關過,顯示一次(不會壞)
      setOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- card 每次都是新物件,只看有沒有
  }, [!!card, storageKey]);

  useBodyScrollLock(open && !!card);

  if (!card || !open) return null;

  function close() {
    try {
      if (dontShow) localStorage.setItem(storageKey, "1");
      else sessionStorage.setItem(storageKey, "1");
    } catch {
      /* storage 不可用就算了,下次再顯示無妨 */
    }
    setOpen(false);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="歡迎使用"
      onClick={close}
    >
      <div
        className="flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-t-2xl border border-border bg-card shadow-xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* header */}
        <div className="shrink-0 px-6 pt-6 pb-4" style={{ background: card.color }}>
          <div className="text-sm text-white/80">歡迎，{fullName}</div>
          <div className="mt-1 flex items-center gap-2">
            <h2 className="text-2xl font-semibold text-white">{card.title}</h2>
            <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-xs text-white">
              你的角色
            </span>
          </div>
          <p className="mt-2 text-[15px] leading-relaxed text-white/90">{card.line}</p>
        </div>

        {/* 3-4 件基本的事(中段可捲,手機小螢幕才不會把按鈕擠出畫面) */}
        <div className="min-h-0 overflow-y-auto overscroll-contain px-6 py-5">
          <div className="mb-3 text-sm font-medium text-muted-foreground">
            你平常只要做這幾件事：
          </div>
          <ul className="space-y-3">
            {card.items.map(([label, desc], i) => (
              <li key={i} className="flex gap-3">
                <span
                  className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white"
                  style={{ background: card.color }}
                >
                  {i + 1}
                </span>
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold text-primary">{label}</div>
                  <div className="text-sm text-muted-foreground">{desc}</div>
                </div>
              </li>
            ))}
          </ul>

          {/* 教學影片 — 點了直接原生播放 */}
          <div className="mt-4 space-y-2">
            {card.videos.map((v) => (
              <a
                key={v.href}
                href={v.href}
                target="_blank"
                rel="noopener"
                className="flex min-h-11 items-center gap-2.5 rounded-md border border-accent/40 bg-surface px-3 py-2.5 text-sm font-medium text-accent transition-colors hover:border-accent active:bg-surface-hover"
              >
                <span aria-hidden>▶</span>
                <span>教學影片：{v.label}</span>
              </a>
            ))}
          </div>

          <div className="mt-3 rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-muted-foreground">
            需要更詳細的步驟、或用聽的？
            <a
              href={`/manual.html#${card.manualHash}`}
              target="_blank"
              rel="noopener"
              className="ml-1 font-medium text-accent underline underline-offset-2"
            >
              打開完整說明書
            </a>
            （之後隨時可按右上角的「?」再打開）。
          </div>
        </div>

        {/* footer */}
        <div className="flex shrink-0 flex-col gap-3 border-t border-border px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={dontShow}
              onChange={(e) => setDontShow(e.target.checked)}
              className="size-4 accent-primary"
            />
            以後不再顯示
          </label>
          <button
            type="button"
            onClick={close}
            className="h-11 rounded-md bg-primary px-6 text-base font-medium text-primary-foreground hover:bg-primary/90"
          >
            開始使用
          </button>
        </div>
      </div>
    </div>
  );
}
