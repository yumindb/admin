/**
 * 預計時程頁（/roadmap）的內容。給 Phil 看的文字，用他看得懂的話寫。
 *
 * 底稿是 repo 外的 `D:\Evelyn\yumin\工作紀錄\時程.md`（Evelyn 的工作紀錄），改時程先改那份再同步到這裡。
 * repo 是公開的：這裡只放功能與進度，不放金額、帳號或內部系統的細節。
 * **頁面上不顯示任何時數**（Evelyn 2026-12-06：先觀察自己的實際投入再說）；
 * `effort` 只用來推估「預計幾月完成」。
 */

/** 甘特表的月份欄（第 1 欄是項目名稱，所以月份從 grid 第 2 欄開始） */
export const MONTHS = ["12 月", "1 月", "2 月", "3 月", "4 月", "5 月", "6 月", "7 月起"] as const;

type Span = { from: number; to: number; label: string; tone?: "main" | "soft" | "open" };
type Mile = { at: number; label: string };
export type GanttRow = { title: string; sub?: string; bars?: Span[]; miles?: Mile[] };

/** from / to 是 MONTHS 的索引（to 不含），例如 {from:0,to:1} = 12 月 */
export const GANTT: GanttRow[] = [
  { title: "薪資內部試用", sub: "老闆娘操作、11 月對帳", bars: [{ from: 0, to: 1, label: "試用" }] },
  {
    title: "功能模組＋權限",
    sub: "先做後台，再改首頁",
    bars: [
      { from: 0, to: 1, label: "後台", tone: "soft" },
      { from: 1, to: 2, label: "首頁改版", tone: "soft" },
    ],
  },
  { title: "正式改用系統算薪水", miles: [{ at: 1, label: "12 月薪資" }, { at: 2, label: "只用系統" }] },
  {
    title: "AI 窗口",
    sub: "先給 Phil 與 Evelyn",
    bars: [
      { from: 1, to: 2, label: "問答" },
      { from: 2, to: 3, label: "交待工作" },
    ],
  },
  { title: "NAS 接上", sub: "經公司主機", bars: [{ from: 2, to: 3, label: "試點" }] },
  { title: "財務系統整合", sub: "收到程式後開始", bars: [{ from: 4, to: 6, label: "整合", tone: "open" }] },
  { title: "功能", sub: "照建議順序，Phil 可調整", bars: [{ from: 3, to: 8, label: "依序往下做", tone: "open" }] },
];

export type FoundationRow = { month: string; title: string; need: string; key?: boolean; done?: boolean };

export const FOUNDATION: FoundationRow[] = [
  { month: "12 月", title: "薪資資料庫更新套到正式站", need: "", done: true },
  { month: "12 月", title: "測試系統整備給薪資試用：老闆娘與 Phil 的試用帳號、打得開的試用網址、資料重新複製、試用說明", need: "老闆娘要不要開系統帳號" },
  { month: "12 月", title: "薪資月結內部試用：老闆娘在測試系統操作 10、11 月，11 月跟 Excel 平行對帳", need: "老闆娘一起操作一次、11 月薪資 Excel" },
  { month: "12 月", title: "功能模組與權限（後台）：功能清單、每個人可以個別開關權限、統一的頁面外框", need: "每個角色預設能用哪些功能" },
  { month: "12 月", title: "整理公司規則文件（給 AI 用），AI 問答的底層開工", need: "Phil 看過功能順序（這一頁）、最常想問的 20 句話、AI 每月預算、主機方案" },
  { month: "1 月", title: "12 月薪資用系統正式結算（Excel 同時算一次對照）", need: "老闆娘：每人投保薪資、眷屬人數", key: true },
  { month: "1 月", title: "AI 窗口第一版：首頁一個輸入框直接問；案件進度、日誌、待簽、人力，附頁面連結與圖表；先給 Phil 與 Evelyn", need: "Phil 試問後回饋", key: true },
  { month: "1 月", title: "首頁改版：AI 窗口放最上面，下面是功能卡片（含試用區、未開通可申請）、精簡選單（手機另設計）、待辦通知分功能、回報問題按鈕", need: "" },
  { month: "2 月", title: "AI 窗口可以交待工作：同一個窗口除了問，也可以交代 — 丟標單就建好新案、交辦事項給同事（對方收到待辦與 LINE 通知，做完回報）。AI 每件事先給確認卡，按確認才執行", need: "Phil 列出最常交代的幾件事；幾份最近的標單", key: true },
  { month: "2 月", title: "NAS 接上（試點）：經公司主機連 NAS，不對外開放；AI 可以找檔、讀開放資料夾的文件；主機每天把系統資料存一份副本到 NAS", need: "公司主機到位、NAS 型號、網路上傳速度、資料夾開放範圍；要到公司裝一次" },
  { month: "2 月", title: "1 月薪資只用系統結算，不再另做 Excel", need: "", key: true },
];

/**
 * 功能清單，陣列順序＝Evelyn 建議的順序（Phil 沒存過排序時就照這個做）。key 存進 app_settings，改名可以，key 不要改。
 * why：為什麼建議排這裡，顯示給 Phil 看。
 * effort：相對工作量，用 2026-04～12 實際做過的功能校準（例：薪資月結 1.5、出勤登記＋加減項勞健保 2）。只拿來推估，不顯示。
 * after：要先做完的功能 key（排在它前面時畫面會提醒）。
 */
export type Feature = { key: string; title: string; desc: string; why?: string; effort: number; after?: string; need?: string };

export const FEATURES: Feature[] = [
  { key: "payslip", title: "員工薪資單", desc: "員工用手機看自己每月的薪資明細", why: "接在薪資月結後面，很小，員工馬上用得到", effort: 1.5 },
  { key: "estimate-ai", title: "AI 幫忙估價（第一版）", desc: "丟新標單給 AI，AI 從過去匯入的標單找相同或類似工項的單價，列出參考價和出自哪一案", why: "2 月標單建案上線後馬上接得上；估價是最花時間的事", effort: 3, need: "過去的標單盡量都匯入系統" },
  { key: "log-pack", title: "AI 產檔：日誌打包、案件報表", desc: "跟 AI 說要哪一案哪段期間，日誌 PDF 一次打包、案件報表 Excel 直接給你", why: "AI 可以交待工作後，產檔是最常交代的事之一", effort: 3 },
  { key: "nas-save", title: "系統自動存檔到 NAS", desc: "核定的日誌 PDF、照片、竣工資料照案件自動存進 NAS；也可以請 AI 把新檔案存到指定資料夾（先確認位置）。只新增，不覆蓋、不刪除", why: "接在 2 月 NAS 試點後面，Phil 最想要的 NAS 功能之一", effort: 3, need: "NAS 上案件資料夾的規則" },
  { key: "annual-leave", title: "到職日＋特休", desc: "依勞基法年資自動算特休天數，請特休自動扣", why: "勞基法義務，薪資正式改用系統後最先缺的一塊", effort: 3, need: "每個人的到職日" },
  { key: "finance", title: "財務系統整合（第 1 期支出線）", desc: "Phil 正在測試的財務系統（請款、計價、付款、發票、個案成本）搬進裕民系統，跟案件與工項接在一起，AI 也查得到", why: "已經有一套在測，整合比重做快很多；確切時間看到程式後再定", effort: 10, need: "財務系統的原始碼與資料" },
  { key: "leave-types", title: "假別補齊", desc: "各種假的給薪規則，請假扣薪自動進月結", why: "讓請假扣薪不用再手動輸入", effort: 2, need: "各假別給薪規則" },
  { key: "crew-list", title: "上工名單", desc: "主任在施工日誌勾今天上工的人，自動帶入出勤，會計少點名一次", why: "會計每天點名可以少做一次", effort: 2 },
  { key: "nas-all", title: "NAS 擴大到全公司", desc: "試點之後，把其他案件與資料夾也接上", why: "試點與存檔都穩了再擴大", effort: 3, need: "NAS 資料夾分級定案" },
  { key: "closeout", title: "完工檔案一鍵產出", desc: "把一個案件完工要交的東西整理成一包", why: "用到日誌打包和 NAS 存檔，放在它們後面", effort: 4, need: "一個過去案件的完工檔案當範本" },
  { key: "nas-organize", title: "AI 整理 NAS", desc: "AI 看完資料夾，提出改名、搬移、分類的清單，人看過按執行才動；可以一鍵還原，永遠不刪檔。建議先從一個資料夾試", why: "風險最高（會動到現有檔案），等前面的 NAS 功能用順了再做", effort: 5, after: "nas-save", need: "命名與資料夾結構的規則；NAS 快照與異地備份要先開好" },
  { key: "line", title: "LINE 入口", desc: "直接在 LINE 問系統、交代事情、收結果", why: "AI 窗口在網頁上用順了，再搬到 LINE", effort: 4 },
  { key: "bonus", title: "季獎金", desc: "滿勤季獎金自動算", why: "規則確認後很快，季底前插進來也可以", effort: 1, need: "季獎金規則確認" },
  { key: "valuation", title: "估驗計價單（對業主）", desc: "依工項進度產估驗單（工項進度已經在系統裡）；如果財務系統第 2 期已經有，就改成整合", why: "新模組裡資料最齊的一個", effort: 5, need: "現行估驗單範本" },
  { key: "estimate", title: "投標估價（完整版）", desc: "單價庫、估價單產出，用累積的標單與財務系統的實際成本校正", why: "要有標單和實際成本累積才準，先用第一版 AI 估價", effort: 6, need: "歷史標單與單價" },
  { key: "material", title: "材料送審", desc: "送審單與審查狀態追蹤", effort: 5, need: "現行送審表單與流程" },
];

/**
 * 推估「預計幾月完成」：功能從 FORECAST_START 那個月開始依序做，每月做掉 MONTHLY_EFFORT。
 * 12-07 由 8 改 12（Evelyn：進度要更緊湊）：約等於每週 5 小時都花在開發上；
 * 2026-04～11 有在做的月份平均約 16。實際投入看 工作紀錄/，跟不上就調回來。
 */
export const FORECAST_START = { year: 2027, month: 3 };
export const MONTHLY_EFFORT = 12;

/** 已完成的工作（給 Phil 看的版本，底稿在 工作紀錄/2026-MM.md 的「本月主要成果」） */
export const HISTORY: { month: string; items: string[] }[] = [
  {
    month: "2026 年 4 月",
    items: [
      "依裕民的 19 份標單改寫開發提案：案件直接匯入標單，不用另建模板",
      "系統架好並上線試用版：登入、開案、匯入標單（工項自動分層）、案件進度",
      "主任用手機寫施工日誌（工項、數量、照片、合約外／未簽約），逐關手寫簽名，核定後自動產生 PDF",
    ],
  },
  {
    month: "5 月",
    items: [
      "現場回報（文字＋照片），主任寫日誌時一鍵併入；每個案件有 QR Code",
      "GPS 上下班打卡、請假簽核、老闆／助理儀表板（紅黃綠燈）、出勤與簽核報表、Excel 匯出",
      "權限與安全補強，資料每天自動備份到裕民自己的雲端空間",
      "依 5/5 展示與 5/8 會議回饋：追加合約、超量自動建追加工項、帳號登入",
    ],
  },
  {
    month: "7 月",
    items: [
      "正式上線前四種角色用電腦、手機逐一測過，修掉大型標單少資料的問題",
      "線上使用說明書、角色教學影片、第一次登入的速查卡",
      "LINE 通知上線：簽核、請假、現場回報推播到 LINE",
      "依試用回饋：全站手機操作健檢、照片時間軸與標註、簽名圖章、PDF 簽章欄重新設計",
    ],
  },
  {
    month: "8 月",
    items: [
      "依 Phil 回饋：助理可直接改日誌並留下前後對照、點工人數、撤回核定、簽核意見通知當事人",
      "修好標單重複匯入與撤銷的問題；案件進度改依金額計算",
      "網站變快：主機與資料庫都搬到東京，資料零遺失",
    ],
  },
  {
    month: "9 月",
    items: [
      "「本日無施工」一鍵送單；拿掉雙核定，改成審閱人加簽",
      "全站資安與效能健檢，加上系統監控",
      "人事第一批：員工薪制、假日行事曆、薪資規則、排班、排休、工時對帳",
      "主任請假可指定代理人送日誌；日誌頁先提醒被退回的份數",
    ],
  },
  {
    month: "11 月",
    items: [
      "依老闆娘的實際薪資檔重新規畫：改成依會計每日點名計算",
      "每日出勤登記（跟施工日誌連動）、薪資加減項與勞健保",
      "建好測試系統，新功能先在那裡試、不碰正式資料",
    ],
  },
  {
    month: "12 月（進行中）",
    items: [
      "薪資月結：用老闆娘 10 月的資料，六個人的實領金額全部算對",
      "薪資資料庫更新套到正式站，確認只有核定人與被授權的助理看得到薪資",
      "依 Phil 的架構圖整理出 AI 助理與 NAS 串接的規畫，以及這份時程",
    ],
  },
];

export const LESSONS: { lead: string; text: string }[] = [
  { lead: "先把功能做成「模組」，再接 AI。", text: "首頁改成功能卡片，每個人看到自己能用的；用不到的顯示鎖頭，可以按「申請」。AI 也照這份清單判斷每個人能查什麼，所以排在地基的第一項。" },
  { lead: "AI 用「提問的人自己的權限」查資料。", text: "主任問不到薪資，工人問不到別人的打卡；薪資、勞健保、個資一律不給 AI。" },
  { lead: "準不準，看事前準備。", text: "對準確度幫助最大的是一份寫清楚的公司規則（簽核、薪資、點工、請假），還有一組標準題目。Phil 最常想問的 20 句話就是第一批題目，12 月底前要拿到。" },
  { lead: "先做固定的查詢，不讓 AI 自由發揮。", text: "比較準、比較安全，也比較省錢，所以 1 月做得出第一版。" },
  { lead: "AI 要動到資料時，一律先給確認卡。", text: "交代建案、交辦事項時，AI 先列出它要做什麼，按確認才執行；每件事都留紀錄，查得到是誰交代的。" },
  { lead: "介面一次統一。", text: "那套系統是做了好幾個功能之後才回頭統一頁面樣式和選單，每次都改很多頁。裕民現在有十幾頁，這次改版正好一次統一；選單只放常用的幾個，其他收進「全部功能」，手機上更清爽。" },
  { lead: "第一天就有「回報問題」按鈕。", text: "同事在哪一頁遇到問題，按一下就送到 Evelyn，不用另外截圖、打 LINE。" },
  { lead: "新功能在正式系統的「試用區」先給少數人用。", text: "好用了再開給全公司，不必維護兩套帳號。只有薪資因為結算後會鎖月份，先在測試系統試。" },
  { lead: "答案附「到哪一頁看」的連結。", text: "常查的事以後直接去頁面看，不用每次都花 AI 的錢。" },
  { lead: "費用三道控管：", text: "快取、每月預算上限、AI 廠商端的花費上限。一開始只開給 Phil 與 Evelyn，先在測試系統量實際花費。" },
  { lead: "主機方案要先定：", text: "AI 需要較長的執行時間，上線前系統主機要升級（約 US$20／月）或另找執行環境，12 月內決定。" },
];
