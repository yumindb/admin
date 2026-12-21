import type { UserRole } from "@/lib/types";

/**
 * 版次紀錄的內容 — 畫面最下面的版號點開看到的東西(components/changelog-button.tsx)。
 *
 * 版號:vA.年.月日(例 vA.26.1213 = 2026-12-13),同一天的第二版加「.2」。
 *   A = 系統的「代」,平台架構或登入方式這種大改才換字母。
 *
 * 什麼時候加一版:**把東西推上正式站的那一次**,不是每改一點就加。
 *   1. 功能只在測試站 → 寫進 TRIAL(只有測試站看得到,沒有版號)
 *   2. 推上正式站 → 把這次上去的段落從 TRIAL 搬到 VERSIONS 最上面,給新的版號
 *   3. 正式站的舊版不回頭改;看不到差別的改動(文件、整理程式、監控)不寫
 *
 * 寫法:寫給用系統的人看 — 在哪一頁、多了什麼、按哪裡;畫面上的字用「」。
 *   只寫改了什麼,不寫過程、不評論以前。不放人名、金額、內部細節(repo 是公開的)。
 *   一條一句,盡量 60 字內。
 * 每一段都要寫 who:只有那些角色看得到這一段(沒開放給他的功能不會出現在他的版次紀錄裡)。
 *
 * 2026-12-21 以前沒有版號,下面的舊版次是照正式站的上線日期補記的。
 */

export type NoteSection = {
  /** 功能名稱,必要時加「:主題」 */
  title: string;
  /** 哪些角色看得到這一段 */
  who: readonly UserRole[];
  items: readonly string[];
};

export type VersionNote = {
  /** vA.26.1213 */
  version: string;
  /** 上正式站的日期(台北)YYYY-MM-DD */
  date: string;
  sections: readonly NoteSection[];
};

const FIELD: UserRole = "field_assistant";
const SUP: UserRole = "site_supervisor";
const OFFICE: UserRole = "office_staff";
const REVIEWER: UserRole = "reviewer";
const OWNER: UserRole = "owner";

const EVERYONE = [FIELD, SUP, OFFICE, REVIEWER, OWNER] as const;
const SITE = [FIELD, SUP] as const;
const LOGS = [SUP, OFFICE, REVIEWER, OWNER] as const;
const MANAGERS = [OFFICE, OWNER] as const;

/** 還在測試站試用、正式站沒有的 */
export const TRIAL: readonly NoteSection[] = [
  {
    title: "薪資：直接設定薪制",
    who: MANAGERS,
    items: [
      "薪資頁的「人員薪制」表，每個人右邊多了「設定」「調整」，月薪或日薪直接在這頁填。",
      "看得到薪資金額的人才有這張表；人員管理的「薪制」照舊可以用。",
    ],
  },
  {
    title: "施工日誌、現場回報：草稿",
    who: EVERYONE,
    items: ["沒送出的草稿改成跟著帳號。共用手機或平板時，只會看到自己寫到一半的內容。"],
  },
  {
    title: "施工日誌：今日上工",
    who: [SUP, OFFICE, OWNER],
    items: [
      "出工人數上面多一排人名，當天在這個工地打過上班卡的人會自動勾好，只要補沒打卡的人。",
      "出工人數沒有自己填時，會跟著勾選的人數走。",
    ],
  },
  {
    title: "出勤登記",
    who: MANAGERS,
    items: ["日誌上工名單裡的人可以一鍵帶入點名，加班時數依下班卡先填建議值，按儲存才算數。"],
  },
  {
    title: "薪資單",
    who: [FIELD, SUP, OFFICE],
    items: ["「我的薪資單」可以看自己每個月的明細，會計結算鎖定後才會出現。"],
  },
  {
    title: "AI 問答",
    who: [OWNER],
    items: [
      "可以用講的查日誌、案件、請假等資料。",
      "可以附上標單請它準備開新案，也可以請它準備退回日誌、處理假單、下載月報；都要按確認才會執行。",
    ],
  },
  {
    title: "財務系統",
    who: [OWNER],
    items: ["財務系統接進來試用，目前是模擬資料。"],
  },
  {
    title: "版次紀錄",
    who: EVERYONE,
    items: ["每一頁最下面多了版號，點開就是這份紀錄。有新的調整時，版號旁邊會出現「有更新」。"],
  },
];

/** 正式站的版次,最新的在最上面 */
export const VERSIONS: readonly VersionNote[] = [
  {
    version: "vA.26.1216",
    date: "2026-12-16",
    sections: [
      {
        title: "人員管理",
        who: MANAGERS,
        items: ["人員表格的文字不再折成兩行；畫面不夠寬時，整張表可以左右捲動。"],
      },
    ],
  },
  {
    version: "vA.26.1213",
    date: "2026-12-13",
    sections: [
      {
        title: "選單",
        who: EVERYONE,
        items: [
          "手機底部改成常用的幾格，最後一格是「全部」。",
          "電腦上方的選單依現場、工務、人事分區，點了分區，下面會列出那一區的頁面。",
        ],
      },
      {
        title: "全部功能",
        who: EVERYONE,
        items: ["新的一頁，把自己可以用的功能排成卡片；電腦從右上角的九宮格圖示進去。"],
      },
    ],
  },
  {
    version: "vA.26.1210",
    date: "2026-12-10",
    sections: [
      {
        title: "畫面",
        who: EVERYONE,
        items: [
          "全站改用新的品牌配色，左上角的標誌也換成新色。",
          "提示框改成白底加左側色條，紅黃綠只留在色條和小標籤上。",
        ],
      },
    ],
  },
  {
    version: "vA.26.1205",
    date: "2026-12-05",
    sections: [
      {
        title: "薪資：加減項與勞健保",
        who: MANAGERS,
        items: ["每人一張卡，記每月固定項目、當月單筆和勞健保自付額。需要薪資權限。"],
      },
      {
        title: "薪資：月結",
        who: MANAGERS,
        items: [
          "列出每人實領與算式，確認後鎖定；鎖定後那個月的出勤和當月單筆不能再改，需要時可以重新開啟。",
          "可以下載 Excel。需要薪資權限。",
        ],
      },
    ],
  },
  {
    version: "vA.26.1128",
    date: "2026-11-28",
    sections: [
      {
        title: "薪資：出勤登記",
        who: MANAGERS,
        items: [
          "每天點名：全天、半天或沒來，加上工地、加班時數和備註；另有整月總表。",
          "施工日誌、現場回報、打卡的紀錄可以一鍵帶入。",
        ],
      },
    ],
  },
  {
    version: "vA.26.0930",
    date: "2026-09-30",
    sections: [
      {
        title: "施工日誌：退回提示",
        who: [FIELD, SUP],
        items: ["自己填的日誌被退回時，日誌頁最上面會列出來，附退回原因和「去修改」。"],
      },
    ],
  },
  {
    version: "vA.26.0927",
    date: "2026-09-27",
    sections: [
      {
        title: "請假：代理人",
        who: EVERYONE,
        items: ["工地主任請假時可以指定一位現場人員，在請假期間代填、代送施工日誌。"],
      },
      {
        title: "報表",
        who: MANAGERS,
        items: ["新增工時對帳：依打卡算出每天的時數、加班、遲到與漏打卡，可以下載 Excel。"],
      },
      {
        title: "人名顯示",
        who: SITE,
        items: ["修正日誌、請假等頁面上，其他人的名字顯示空白。"],
      },
    ],
  },
  {
    version: "vA.26.0926",
    date: "2026-09-26",
    sections: [
      {
        title: "排班與排休",
        who: MANAGERS,
        items: ["新增排班週曆，可以快速排班、複製上週；員工標的排休日會顯示「休」。"],
      },
      {
        title: "打卡：班表與排休",
        who: SITE,
        items: ["打卡頁多了本週班表，也可以先標哪幾天不能上班。"],
      },
      {
        title: "薪資：規則與薪制",
        who: MANAGERS,
        items: ["可以設定薪資規則、假日行事曆，以及每個人的月薪或日薪。"],
      },
    ],
  },
  {
    version: "vA.26.0913",
    date: "2026-09-13",
    sections: [
      {
        title: "簽核：加簽",
        who: LOGS,
        items: ["新增「審閱人」角色，日誌通過辦公室審核後可以加簽；加簽不影響核定，也不會印在 PDF 上。"],
      },
      {
        title: "簽核：核定",
        who: MANAGERS,
        items: ["核定固定為一位核定人簽名就完成。"],
      },
      {
        title: "LINE 通知",
        who: EVERYONE,
        items: ["使用說明書加上 LINE 綁定的教學影片。"],
      },
    ],
  },
  {
    version: "vA.26.0908",
    date: "2026-09-08",
    sections: [
      {
        title: "施工日誌：本日無施工",
        who: LOGS,
        items: ["當天沒有施工時，可以按「本日無施工」直接送出，不用選工項。"],
      },
    ],
  },
  {
    version: "vA.26.0831",
    date: "2026-08-31",
    sections: [
      {
        title: "照片上傳",
        who: EVERYONE,
        items: ["檔案很大的照片會先壓縮再上傳，不會被跳過。"],
      },
    ],
  },
  {
    version: "vA.26.0804",
    date: "2026-08-04",
    sections: [
      {
        title: "消息",
        who: EVERYONE,
        items: ["右上角多了鈴鐺：簽核意見、退回原因、日誌被修改都會通知，不用綁 LINE。"],
      },
      {
        title: "簽核：直接修改",
        who: MANAGERS,
        items: ["審核中的日誌不用退回，可以按「直接修改這份」改內容。"],
      },
      {
        title: "案件進度",
        who: MANAGERS,
        items: ["進度改成依工項金額加權計算，落後與否改跟工期比較。"],
      },
      {
        title: "施工日誌：選工項",
        who: LOGS,
        items: ["工項改成一行一項，照標單的項次排序。"],
      },
    ],
  },
  {
    version: "vA.26.0803",
    date: "2026-08-03",
    sections: [
      {
        title: "標單匯入",
        who: MANAGERS,
        items: [
          "同一個案件可以匯入多份標單，新的接在原本的工項後面。",
          "每次匯入可以個別撤銷；日誌用過或手動改過的工項會保留。",
        ],
      },
      {
        title: "施工日誌：退回重送",
        who: LOGS,
        items: ["修正被退回的日誌改完後送不出去。"],
      },
    ],
  },
  {
    version: "vA.26.0801",
    date: "2026-08-01",
    sections: [
      {
        title: "施工日誌",
        who: LOGS,
        items: [
          "可以填點工人數與說明，跟出工人數分開累計。",
          "辦公室改過的日誌會標「經助理修改」，並列出修改前後的內容。",
        ],
      },
      {
        title: "簽核：撤回核定",
        who: MANAGERS,
        items: ["已核定的日誌可以撤回，修改後重新核定。"],
      },
    ],
  },
  {
    version: "vA.26.0729",
    date: "2026-07-29",
    sections: [
      {
        title: "儀表板",
        who: MANAGERS,
        items: ["每一項警示可以按「先不理」，7 天後會再提醒。"],
      },
      {
        title: "案件",
        who: MANAGERS,
        items: ["案件頁多了暫停與恢復施工。"],
      },
      {
        title: "日誌 PDF",
        who: LOGS,
        items: ["簽章欄重新排版，簽名放大並維持原本的比例。"],
      },
    ],
  },
  {
    version: "vA.26.0724",
    date: "2026-07-24",
    sections: [
      {
        title: "簽名圖章",
        who: [OWNER],
        items: ["可以在「我的帳號」存一個簽名圖章，核定時直接蓋上；也可以在手機上手寫建立。"],
      },
      {
        title: "照片",
        who: EVERYONE,
        items: ["日誌和現場回報的照片可以畫線、加箭頭、圈選，原圖會保留。"],
      },
      {
        title: "案件",
        who: LOGS,
        items: ["案件頁的照片依日期排列；上方多了快跳列，可以直接到工項、出勤、照片等區塊。"],
      },
    ],
  },
  {
    version: "vA.26.0718",
    date: "2026-07-18",
    sections: [
      {
        title: "LINE 通知",
        who: EVERYONE,
        items: ["在「我的帳號」綁定 LINE 後，待簽核、退回、請假結果會傳到 LINE。"],
      },
      {
        title: "看照片",
        who: EVERYONE,
        items: ["放大看照片時可以直接左右滑。"],
      },
    ],
  },
  {
    version: "vA.26.0711",
    date: "2026-07-11",
    sections: [
      {
        title: "使用說明書",
        who: EVERYONE,
        items: ["新增線上說明書和各角色的教學影片，從右上角的問號進去。"],
      },
      {
        title: "登入",
        who: EVERYONE,
        items: ["登入頁會記住帳號，下次自動帶入。"],
      },
      {
        title: "現場回報",
        who: EVERYONE,
        items: ["人在工地範圍內時，會自動選好案場。"],
      },
    ],
  },
];
