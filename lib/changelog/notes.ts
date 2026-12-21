import type { UserRole } from "@/lib/types";

/**
 * 版次紀錄的內容 — 畫面最下面的版號點開看到的東西(components/changelog-button.tsx)。
 *
 * 版號:vA.年.月日(例 vA.26.1213 = 2026-12-13),同一天的第二版加「.2」。
 *   A = 系統的「代」,平台架構或登入方式這種大改才換字母。
 *
 * 兩份清單,畫面上是兩個分頁:
 *   TEST_DAYS — 測試站每天多了什麼,照日期(「測試站」分頁,只在測試站看得到)
 *   VERSIONS  — 正式站的版次(「正式站」分頁)
 *
 * 什麼時候寫:
 *   1. 推上測試站的那一次 → 在 TEST_DAYS 加一段。日期寫「實際做的那天」,不是推上去的那天;
 *      跨兩天做的就拆成兩段(這份是給人看每天做了什麼的)。沒有那一天就開一天,照日期排
 *   2. 推上正式站的那一次 → VERSIONS 最上面開新的一版,並在 TEST_DAYS 那一段補 live: "版號"
 *      (測試站的那一段留著不刪,看得出哪一天做的、後來有沒有上正式站)
 *   3. 正式站的舊版不回頭改
 *   4. 畫面上看不出來的改動(資料庫、備份、速度、安全、測試站本身)也寫,標題用「後端：…」、
 *      who 用 BACKEND — 只有核定人看得到。純整理文件、改註解不寫
 *
 * 寫法:寫給用系統的人看 — 在哪一頁、多了什麼、按哪裡;畫面上的字用「」。
 *   只寫改了什麼,不寫過程、不評論以前。不放人名、金額、內部細節(repo 是公開的)。
 *   一條一句,盡量 60 字內。
 *   後端的段落也用白話寫「對使用的人有什麼差別」,不寫表名、檔名、漏洞怎麼發生。
 * 每一段都要寫 who:只有那些角色看得到這一段(沒開放給他的功能不會出現在他的版次紀錄裡)。
 *   核定人不用列,他每一段都看得到。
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

/** 測試站的一段;後來上了正式站就補 live */
export type TestSection = NoteSection & {
  /** 上正式站的版號,例 vA.26.1213。沒寫 = 還只在測試站 */
  live?: string;
};

export type TestDay = {
  /** 實際做的那天(台北)YYYY-MM-DD */
  date: string;
  sections: readonly TestSection[];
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
/** 畫面上看不出來的改動 */
const BACKEND = [OWNER] as const;

/** 測試站每天多了什麼,新的在最上面 */
export const TEST_DAYS: readonly TestDay[] = [
  {
    date: "2026-12-21",
    sections: [
      {
        title: "打卡功能可以開關",
        who: [OWNER],
        items: [
          "「管理員後台」的「設定」多了打卡開關，隨時可以關掉或再打開。",
          "關掉後，打卡按鈕、未打卡提醒和打卡報表會一起收起來，以前的紀錄還查得到。",
        ],
      },
      {
        title: "合約外／未簽約報表",
        who: LOGS,
        items: [
          "修正：這張報表以前只看舊格式的日誌，現在主任在日誌裡登記的臨時追加工作都會列出來，也看得出哪些還沒報價。",
          "案件總覽、報表、選單上的名稱統一叫「合約外／未簽約」。",
        ],
      },
      {
        title: "人員管理",
        who: MANAGERS,
        items: ["已停用的帳號另外放一組，點開才看得到；搜尋時會一起找。"],
      },
      {
        title: "退回沒重送的日誌",
        who: MANAGERS,
        items: ["儀表板改成一位主任一列，點開看是哪幾份，「先不理」也是一次收起來。"],
      },
      {
        title: "報表的篩選",
        who: LOGS,
        items: [
          "「工項累計」「案件進度總覽」改成直接選進行中、暫停、結案或全部，旁邊有件數。",
          "要看某一案，直接點那一案就好，不用先清除全部。",
        ],
      },
      {
        title: "寫日誌更快",
        who: [SUP, OWNER],
        items: ["選案件時，最近寫過的排最前面。", "案件頁和「我的案場」可以直接按「寫日誌」。"],
      },
      {
        title: "請假時數",
        who: EVERYONE,
        items: ["午休 12:00–13:00 不算，請整天就是 8 小時；預設時間改成 08:00–17:00。已經送出的假單不變。"],
      },
      {
        title: "畫面文字整理",
        who: EVERYONE,
        items: ["拿掉重複的說明和看不懂的英文字，操作紀錄改成中文名稱，日誌表單的編號也補順了。"],
      },
      {
        title: "管理員後台",
        who: [OWNER],
        items: [
          "選單多了「系統」，裡面的「管理員後台」集中放人員權限、設定和各種紀錄，原本的頁面都還在。",
          "「人員權限」點一個人，看他能用哪些功能，也可以單獨開通或關閉薪資金額、財務系統、投標估價。",
          "「角色權限」一張表列出每個角色能用什麼。",
          "「網站動態」看得到誰、什麼時候、做了什麼，可以篩選和下載 Excel。",
        ],
      },
      {
        title: "後端：操作紀錄補上是誰改的",
        who: BACKEND,
        items: ["有些修改以前只記到「系統」，現在會記下是誰、在哪一次操作改的。更早的紀錄不會補。"],
      },
      {
        title: "投標估價",
        who: [OWNER],
        items: [
          "「工務」多了「投標估價」：上傳標單、拆包詢價、填成本、加成報價、議價定案、簽約交棒六步。",
          "投標案存在系統裡，換一台電腦登入也看得到；兩個人同時改同一案，後存的人會收到提醒。",
          "圖說、規範放在案件資料夾，系統只記檔名和位置。",
        ],
      },
      {
        title: "版次紀錄",
        who: EVERYONE,
        items: [
          "每一頁最下面多了版號，點開就是這份紀錄。有新的調整時，版號旁邊會出現「有更新」。",
          "測試站的調整獨立成一個分頁，依日期排列。",
        ],
      },
      {
        title: "薪資：直接設定薪制",
        who: MANAGERS,
        items: [
          "薪資頁的「人員薪制」表，每個人右邊多了「設定」「調整」，月薪或日薪直接在這頁填。",
          "看得到薪資金額的人才有這張表；人員管理的「薪制」照舊可以用。",
        ],
      },
      {
        title: "共用手機或平板",
        who: EVERYONE,
        items: [
          "沒送出的日誌、現場回報草稿改成跟著帳號，只會看到自己寫到一半的內容。",
          "「記住本次簽名」改成跟著帳號，換人登入不會帶出前一個人的簽名。",
          "沒網路時存下的打卡和現場回報，只會用本人的帳號補送。",
        ],
      },
      {
        title: "提醒天數自己調",
        who: [OWNER],
        items: [
          "儀表板最下面多了「調整提醒天數」：幾天沒核定亮紅燈、幾天沒日誌要提醒、進度落後多少算落後，都可以改。",
        ],
      },
      {
        title: "請假的人不算未打卡",
        who: MANAGERS,
        items: ["儀表板「今日未打卡主任」和今日出勤，已核准請假的人改列為請假。"],
      },
      {
        title: "薪資：月中離職的人",
        who: MANAGERS,
        items: ["帳號停用後，那個月有出勤或加減項的人還會列在出勤登記和月結，結算前會提醒。"],
      },
      {
        title: "施工日誌",
        who: [SUP],
        items: ["可以打開別人寫的日誌看內容。"],
      },
      {
        title: "案件總覽和報表",
        who: MANAGERS,
        items: [
          "案件總覽的狀態只剩一排：進行中、暫停、結案、全部，結案的件數也看得到了。",
          "案件總覽兩個搜尋框併成一個，打字先找進行中的，按「搜尋」連已結案的一起找。",
          "工項累計報表先列 100 項，按「再顯示」往下看，開啟變快。",
          "案件頁、報表的日誌份數改成同一種算法，都含退回的。",
        ],
      },
      {
        title: "電腦上的畫面",
        who: EVERYONE,
        items: [
          "在電腦上，每一頁都用滿畫面寬度，不再縮在中間一條；手機照舊。",
          "現場回報、請假、消息、待簽清單改成多欄排列，一個畫面看得到更多筆。",
          "日誌、請假、現場回報打開後分左右兩欄；簽核時，簽名欄固定在右邊，不用捲到最下面。",
        ],
      },
      {
        title: "手機和小螢幕的畫面",
        who: EVERYONE,
        items: [
          "清單右邊被切掉、擠在一起的按鈕都調整好了。",
          "「回報問題」在手機移到最上面那條，不再蓋住清單右邊的按鈕。",
        ],
      },
    ],
  },
  {
    date: "2026-12-20",
    sections: [
      {
        title: "後端：投標估價的資料庫",
        who: BACKEND,
        items: [
          "標單項目、廠商報價、材料價格會自動整理成可以查詢的資料，之後報表和 AI 問答可以直接用。",
          "投標估價改成用裕民的帳號登入、資料存進裕民的系統（隔天放上測試站）。",
        ],
      },
    ],
  },
  {
    date: "2026-12-18",
    sections: [
      {
        title: "AI 問答：幫忙準備",
        who: [OWNER],
        items: [
          "可以請它準備退回日誌、處理假單、下載月報；都要按確認才會執行。",
          "只有核定人可以使用。",
        ],
      },
      {
        title: "財務系統：更新",
        who: [OWNER],
        items: ["換成 12 月 17 日收到的新版程式。"],
      },
    ],
  },
  {
    date: "2026-12-17",
    sections: [
      {
        title: "薪資單",
        who: [FIELD, SUP, OFFICE],
        items: ["「我的薪資單」可以看自己每個月的明細，會計結算鎖定後才會出現。"],
      },
    ],
  },
  {
    date: "2026-12-16",
    sections: [
      {
        title: "施工日誌：今日上工",
        who: [SUP, OFFICE],
        items: [
          "出工人數上面多一排人名，當天在這個工地打過上班卡的人會自動勾好，只要補沒打卡的人。",
          "出工人數沒有自己填時，會跟著勾選的人數走。",
        ],
      },
      {
        title: "出勤登記：帶入上工名單",
        who: MANAGERS,
        items: ["日誌上工名單裡的人可以一鍵帶入點名，加班時數依下班卡先填建議值，按儲存才算數。"],
      },
      {
        title: "AI 問答：入口",
        who: [OWNER],
        items: ["選單上獨立一格，排在最前面。"],
      },
      {
        title: "人員管理",
        who: MANAGERS,
        items: ["人員表格的文字不再折成兩行；畫面不夠寬時，整張表可以左右捲動。"],
        live: "vA.26.1216",
      },
      {
        title: "薪資：假日行事曆",
        who: MANAGERS,
        items: ["放入 2027 年的國定假日：平日放假 17 天，全年沒有補班日。"],
        live: "vA.26.1216",
      },
    ],
  },
  {
    date: "2026-12-13",
    sections: [
      {
        title: "財務系統",
        who: [OWNER],
        items: [
          "接進系統試用，畫面沿用原本的程式，用同一組帳號登入。",
          "目前是模擬資料，只有核定人看得到。",
        ],
      },
      {
        title: "AI 問答",
        who: [OWNER],
        items: [
          "可以打字查日誌、案件、簽核、出勤、請假，回答會附上連結。",
          "可以附上標單請它準備開新案，欄位先填好，按確認才會建立。",
        ],
      },
    ],
  },
  {
    date: "2026-12-10",
    sections: [
      {
        title: "選單",
        who: EVERYONE,
        items: [
          "手機底部改成常用的幾格，最後一格是「全部」。",
          "電腦上方的選單依現場、工務、人事分區，點了分區，下面會列出那一區的頁面。",
        ],
        live: "vA.26.1213",
      },
      {
        title: "提示框",
        who: EVERYONE,
        items: ["改成白底加左側色條，紅黃綠只留在色條和小標籤上。"],
        live: "vA.26.1210",
      },
    ],
  },
  {
    date: "2026-12-09",
    sections: [
      {
        title: "品牌配色",
        who: EVERYONE,
        items: ["全站改用新的品牌配色，左上角的標誌也換成新色。"],
        live: "vA.26.1210",
      },
      {
        title: "全部功能：卡片",
        who: EVERYONE,
        items: ["卡片統一大小，選到的那一張會浮起並出現邊框。"],
        live: "vA.26.1213",
      },
      {
        title: "後端：顏色設定",
        who: BACKEND,
        items: ["全站的顏色集中到一處設定，之後調整一個顏色只要改一個地方。"],
        live: "vA.26.1210",
      },
    ],
  },
  {
    date: "2026-12-08",
    sections: [
      {
        title: "全部功能",
        who: EVERYONE,
        items: ["新的一頁，把自己可以用的功能排成卡片；電腦從右上角的九宮格圖示進去。"],
        live: "vA.26.1213",
      },
      {
        title: "預計時程",
        who: BACKEND,
        items: ["財務系統拆成三步，第 1 步提前；新增「繪圖自動化」。"],
        live: "vA.26.1208",
      },
    ],
  },
  {
    date: "2026-12-07",
    sections: [
      {
        title: "測試站登入",
        who: EVERYONE,
        items: ["測試站可以用原本的帳號密碼登入。"],
      },
      {
        title: "回報問題",
        who: EVERYONE,
        items: ["測試站畫面右邊多了「回報問題」，選一種狀況、寫一兩句就能送出。"],
      },
      {
        title: "人員管理：核定人帳號",
        who: MANAGERS,
        items: ["新增核定人帳號、改核定人的角色或密碼，限核定人自己操作。"],
        live: "vA.26.1208",
      },
      {
        title: "後端：使用紀錄",
        who: BACKEND,
        items: ["記下開了哪些頁、按了哪些功能、被哪些提示擋住，用來找出卡住的地方；不記填寫的內容。"],
        live: "vA.26.1213",
      },
      {
        title: "後端：功能清單與權限",
        who: BACKEND,
        items: [
          "所有功能整理成一份清單，選單和權限都從這裡產生。",
          "權限可以針對個人開通或關閉，目前先用在薪資。",
        ],
        live: "vA.26.1213",
      },
    ],
  },
  {
    date: "2026-12-06",
    sections: [
      {
        title: "後端：測試站防護",
        who: BACKEND,
        items: [
          "上線前自動核對連的是哪一個資料庫，接錯就不會上線。",
          "從正式站複製過來的同事帳號先上鎖，避免誤用。",
        ],
        live: "vA.26.1208",
      },
    ],
  },
  {
    date: "2026-12-02",
    sections: [
      {
        title: "薪資：月結",
        who: MANAGERS,
        items: ["列出每人實領與算式，確認後鎖定，可以下載 Excel。需要薪資權限。"],
        live: "vA.26.1205",
      },
      {
        title: "後端：測試站網址",
        who: BACKEND,
        items: ["測試站有了固定網址，資料庫、通知都跟正式站分開。"],
      },
    ],
  },
  {
    date: "2026-12-01",
    sections: [
      {
        title: "後端：測試資料",
        who: BACKEND,
        items: ["把正式站的施工日誌、照片和簽名複製到測試站，用實際的資料測試。"],
      },
    ],
  },
  {
    date: "2026-11-28",
    sections: [
      {
        title: "薪資：出勤登記",
        who: MANAGERS,
        items: ["每天點名：全天、半天或沒來，加上工地、加班時數和備註；另有整月總表。"],
        live: "vA.26.1128",
      },
      {
        title: "薪資：加減項與勞健保",
        who: MANAGERS,
        items: ["每人一張卡，記每月固定項目、當月單筆和勞健保自付額。需要薪資權限。"],
        live: "vA.26.1205",
      },
      {
        title: "後端：建立測試站",
        who: BACKEND,
        items: ["跟正式站分開的另一套系統，新功能和資料庫更新先在這裡試過，再上正式站。"],
      },
    ],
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
      {
        title: "薪資：假日行事曆",
        who: MANAGERS,
        items: ["放入 2027 年的國定假日：平日放假 17 天，全年沒有補班日。"],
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
      {
        title: "後端：使用紀錄",
        who: BACKEND,
        items: ["記下使用時被哪些提示擋住，用來找出卡住的地方；不記填寫的內容。"],
      },
      {
        title: "後端：功能清單與權限",
        who: BACKEND,
        items: [
          "所有功能整理成一份清單，選單和權限都從這裡產生。",
          "權限可以針對個人開通或關閉，目前先用在薪資。",
        ],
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
      {
        title: "後端：顏色設定",
        who: BACKEND,
        items: ["全站的顏色集中到一處設定，之後調整一個顏色只要改一個地方。"],
      },
    ],
  },
  {
    version: "vA.26.1208",
    date: "2026-12-08",
    sections: [
      {
        title: "人員管理：核定人帳號",
        who: MANAGERS,
        items: ["新增核定人帳號、改核定人的角色或密碼，限核定人自己操作。"],
      },
      {
        title: "預計時程",
        who: BACKEND,
        items: ["財務系統拆成三步，第 1 步提前；新增「繪圖自動化」。"],
      },
      {
        title: "後端：上線檢查",
        who: BACKEND,
        items: ["上線前自動核對連的是哪一個資料庫，接錯就不會上線。"],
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
      {
        title: "後端：薪資紀錄",
        who: BACKEND,
        items: ["薪資的修改紀錄限有薪資權限的人查看。"],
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
      {
        title: "後端：建立測試站",
        who: BACKEND,
        items: ["跟正式站分開的另一套系統，新功能和資料庫更新先在測試站試過，再上正式站。"],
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
      {
        title: "後端：每日備份",
        who: BACKEND,
        items: ["備份加入登入帳號（加密保存）、檔案儲存設定和 PDF 字型，並更新還原步驟。"],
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
      {
        title: "後端：安全",
        who: BACKEND,
        items: ["收緊帳號權限與資料存取規則；連續輸入錯誤密碼會暫時擋住。"],
      },
      {
        title: "後端：系統監控",
        who: BACKEND,
        items: ["開始記錄登入、常用操作、較慢的頁面和錯誤，出問題時可以直接查。"],
      },
      {
        title: "後端：速度",
        who: BACKEND,
        items: ["減少重複的身分檢查，打卡和現場回報頁少載入一次，照片縮圖延後載入。"],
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
    version: "vA.26.0903",
    date: "2026-09-03",
    sections: [
      {
        title: "登入",
        who: EVERYONE,
        items: ["登入過期時會顯示說明和「重新登入」按鈕，不再出現整頁錯誤。"],
      },
      {
        title: "後端：連線與排程",
        who: BACKEND,
        items: [
          "連線不穩時先自動重試。",
          "修正每天自動清理舊修改紀錄的排程。",
        ],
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
    version: "vA.26.0816",
    date: "2026-08-16",
    sections: [
      {
        title: "後端：資料庫搬到東京",
        who: BACKEND,
        items: [
          "資料庫和主機從雪梨搬到東京，離台灣較近；網址、密碼和資料都不變。",
          "照片和簽名改存檔案位置，不再存會過期的連結。",
        ],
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
      {
        title: "後端：速度",
        who: BACKEND,
        items: ["主機移到跟資料庫同一個機房，主要頁面約快一倍。"],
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
      {
        title: "後端：PDF",
        who: BACKEND,
        items: ["PDF 用的字型檔縮小 43%，產生 PDF 較快。"],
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
