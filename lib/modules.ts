import type { UserRole } from "@/lib/types";

/**
 * 功能清單(module registry)— 系統裡「有哪些功能、各在哪、誰預設能用」的唯一一份清單。
 *
 * 2026-12 模組化地基。用到它的地方:
 *   - 導覽列(lib/nav.ts):由這份清單 + 這個人的有效權限產生
 *   - 權限(lib/perms/):角色預設 = 這裡的 roles;個人開通 / 關閉另外存資料庫
 *   - 資料庫的 role_perm_defaults:種子由這份清單產生(lib/__tests__/perms.test.ts 會比對,
 *     改了這裡的 roles 就要補一支 migration 更新種子,不然測試會失敗)
 *   - 之後:首頁卡片、說明文字、AI 助理(desc 就是寫給人看、也給 AI 看的那一句)
 *
 * ⚠ 這份清單描述的是**現在的系統**,不是理想狀態。
 *   roles      = 這個功能現在是給哪些角色用的(有入口、頁面也放行)
 *   alsoOpenTo = 沒有入口、但頁面本身沒擋,直接打網址進得來的角色(現況的寬鬆處,要不要收是待決定事項)
 *   改這裡的 roles **不會**改變誰進得了頁面 — 頁面、操作(server action)、資料庫規則(RLS)
 *   目前仍各自檢查角色。只有 wired: true 的權限是三層都改看這裡的(目前是 payroll.money、mod.finance、mod.bid)。
 *
 * 這個檔是純資料,不 import 任何伺服器端的東西(client component、測試、腳本都能用)。
 */

export const ALL_ROLES = [
  "field_assistant",
  "site_supervisor",
  "office_staff",
  "reviewer",
  "owner",
] as const satisfies readonly UserRole[];

const FIELD: UserRole = "field_assistant";
const SUP: UserRole = "site_supervisor";
const OFFICE: UserRole = "office_staff";
const REVIEWER: UserRole = "reviewer";
const OWNER: UserRole = "owner";

/** 分區(之後首頁卡片 / 導覽分組用) */
/** ai = AI 助理(2026-12-16 Evelyn:Phil 會常用,獨立一區,不放在工務裡) */
export type ModuleZone = "ai" | "field" | "office" | "hr" | "finance" | "personal" | "system";

export const ZONE_LABEL: Record<ModuleZone, string> = {
  ai: "AI 助理",
  field: "工地現場",
  office: "工務管理",
  hr: "人事",
  finance: "財務",
  personal: "個人",
  system: "系統",
};

/** 模組裡比「能不能進這個功能」更細的權限,key 一律是 `<模組>.<動作>` */
export type ModuleAction = {
  key: string;
  label: string;
  /** 一句話:有這個權限的人能做什麼 */
  desc: string;
  /** 角色預設 */
  roles: readonly UserRole[];
  /**
   * true = 頁面、操作、資料庫規則三層都已經改看這個權限(可以放心對個人開通 / 關閉)。
   * 沒寫 = 只是把現況記下來,程式還是直接看角色。
   */
  wired?: boolean;
  /**
   * 誰可以把這個權限開給別人、可以開給哪些角色。沒寫 = 目前不開放個人開通。
   * 任何情況下都不能開給自己(lib/perms/rules.ts)。
   */
  grant?: { by: readonly UserRole[]; to: readonly UserRole[] };
  /**
   * 過渡期:這個權限的「個人開通」由 profiles 的舊欄位同步而來(資料庫 trigger),
   * 要開通 / 取消就寫那個欄位,不要直接寫 user_perm_overrides。
   */
  legacyColumn?: "can_manage_payroll";
};

export type ModulePage = {
  path: string;
  title: string;
  desc?: string;
  /** 「全部功能」頁的圖示(只有 cardPerPage 的功能用得到;沒寫 = 跟功能一樣) */
  icon?: string;
  /** 這一頁現在放行的角色;沒寫 = 跟模組的 roles 一樣 */
  roles?: readonly UserRole[];
  /** 這一頁對應的細項權限(ModuleAction.key);導覽列用它判斷要不要顯示 */
  perm?: string;
  /** 頁面沒擋、但沒有入口的角色(見檔頭說明) */
  alsoOpenTo?: readonly UserRole[];
  /** 系統管理者(SYSTEM_ADMIN_USERNAMES)不論角色也能開 */
  systemAdmin?: boolean;
  /** 補充:這一頁的放行條件裡,角色以外的部分 */
  note?: string;
};

export type ModuleDef = {
  key: string;
  /** 完整名稱 */
  title: string;
  /** 導覽列上的短名;沒寫就用 title */
  short?: string;
  /** lucide-react 的圖示名稱(PascalCase) */
  icon: string;
  /** 入口頁 */
  path: string;
  /** 一句話說明 — 寫給人看(之後的提示文字、首頁卡片),也會給 AI 助理看 */
  desc: string;
  zone: ModuleZone;
  /** 角色預設:哪些角色有 `mod.<key>` */
  roles: readonly UserRole[];
  /** 入口頁沒擋、但沒有入口的角色 */
  alsoOpenTo?: readonly UserRole[];
  /**
   * 系統管理者(環境變數 SYSTEM_ADMIN_USERNAMES,不是資料庫角色):
   *   "only" = 只有系統管理者能用(不看角色、也不能用資料庫開通)
   *   "also" = 角色預設之外,系統管理者也能看
   */
  systemAdmin?: "only" | "also";
  /** false = 不放進導覽列(例:右上角圖示進入的消息 / 我的帳號、不公開的預計時程) */
  nav?: false;
  /**
   * true = 這個功能的頁面、路由、資料三層都只看 `mod.<key>` 這個權限(不直接看角色),
   * 所以可以放心對個人開通 / 關閉。沒寫 = `mod.<key>` 只決定導覽列出不出現(見檔頭說明)。
   */
  wired?: boolean;
  /** 誰可以把這個功能開給別人、可以開給哪些角色(要先 wired)。沒寫 = 不開放個人開通。 */
  grant?: ModuleAction["grant"];
  actions?: readonly ModuleAction[];
  /** 入口頁以外的子頁 */
  pages?: readonly ModulePage[];
  /**
   * true = 入口只負責轉址,沒有自己的畫面 → 「全部功能」頁不畫這個功能,
   * 改成底下每一頁各一張卡片,跟左側選單一致(目前只有薪資)。
   */
  cardPerPage?: boolean;
  /** 補充:入口頁的放行條件裡,角色以外的部分 */
  note?: string;
};

const MANAGERS = [OFFICE, OWNER] as const;
const NOT_FIELD = [SUP, OFFICE, REVIEWER, OWNER] as const;

export const MODULES: readonly ModuleDef[] = [
  {
    key: "dashboard",
    title: "儀表板",
    icon: "LayoutDashboard",
    path: "/dashboard",
    desc: "一眼看完今天要處理的事：待簽的日誌、各案件進度的紅黃綠燈、需要注意的警示。",
    zone: "office",
    roles: MANAGERS,
    pages: [
      {
        path: "/dashboard/reminders",
        title: "提醒天數",
        desc: "幾天沒處理要提醒、進度落後多少算落後。",
        roles: [OWNER],
      },
    ],
  },
  {
    key: "cases",
    title: "案件",
    short: "案件總覽",
    icon: "FolderKanban",
    path: "/cases",
    desc: "所有工程案件：基本資料、標單工項與累計進度、合約外與未簽約項目、追加合約、出勤時間軸。",
    zone: "office",
    roles: NOT_FIELD,
    note: "現場人員開 /cases 會被帶到「我的案場」。",
    actions: [
      {
        key: "cases.manage",
        label: "開案與修改案件",
        desc: "新增案件、修改案件資料、匯入標單、補工項報價與追加合約。",
        roles: MANAGERS,
      },
    ],
    pages: [
      { path: "/cases/new", title: "新增案件", perm: "cases.manage", roles: MANAGERS },
      {
        path: "/cases/[id]",
        title: "案件詳情",
        roles: ALL_ROLES,
        note: "現場人員從「我的案場」點進來；金額與編輯按鈕只有辦公室助理、核定人看得到。",
      },
      { path: "/cases/[id]/edit", title: "編輯案件", perm: "cases.manage", roles: MANAGERS },
      { path: "/cases/[id]/import", title: "匯入標單", perm: "cases.manage", roles: MANAGERS },
    ],
  },
  {
    key: "my-cases",
    title: "我的案場",
    icon: "HardHat",
    path: "/my-cases",
    desc: "現場的人自己有在跑的案場清單，點進去看案件與工項。",
    zone: "field",
    roles: [FIELD, SUP],
    note: "辦公室助理、審閱人、核定人開這頁會被帶到「案件總覽」。",
  },
  {
    key: "logs",
    title: "施工日誌",
    short: "日誌",
    icon: "FileText",
    path: "/logs",
    desc: "每天的施工日誌：勾工項、填數量、出工與點工人數、照片、天氣；送出後依序審核、核定，核定完自動產生 PDF。",
    zone: "field",
    roles: NOT_FIELD,
    alsoOpenTo: [FIELD],
    note: "現場人員平常沒有入口（開了只看得到自己代理寫的日誌）；被主任指定為請假代理人的期間，導覽列才出現「代理日誌」。",
    actions: [
      {
        key: "logs.write",
        label: "寫施工日誌",
        desc: "新建、填寫並簽名送出施工日誌。",
        roles: [SUP, OWNER],
      },
    ],
    pages: [
      {
        path: "/logs/new",
        title: "寫施工日誌",
        perm: "logs.write",
        roles: [SUP, OWNER],
        note: "現場人員在請假代理期間也能開。",
      },
      {
        path: "/logs/[id]",
        title: "日誌詳情",
        roles: ALL_ROLES,
        note: "現場人員只能開自己代理寫的那幾份。",
      },
      {
        path: "/logs/[id]/edit",
        title: "修改日誌",
        roles: [SUP, OFFICE, OWNER],
        note: "主任改自己的草稿 / 退件；辦公室助理、核定人可改送出後的日誌；已核定要先撤回。代理人可改自己的草稿 / 退件。",
      },
    ],
  },
  {
    key: "approvals",
    title: "簽核",
    icon: "ClipboardCheck",
    path: "/approvals",
    desc: "等我處理的施工日誌：辦公室助理審核、核定人核定簽名、審閱人加簽。",
    zone: "office",
    roles: [OFFICE, REVIEWER, OWNER],
    note: "同一個網址，每個角色看到的清單不同；主任、現場人員開了會被帶回日誌。",
    actions: [
      {
        key: "approvals.history",
        label: "我簽過的",
        desc: "回頭看自己簽過、退回過的日誌。",
        roles: NOT_FIELD,
      },
    ],
    pages: [
      { path: "/approvals/[id]", title: "簽核頁" },
      {
        path: "/approvals/history",
        title: "我簽過的",
        perm: "approvals.history",
        roles: NOT_FIELD,
      },
    ],
  },
  {
    key: "field-reports",
    title: "現場回報",
    icon: "Camera",
    path: "/field-reports",
    desc: "現場隨手拍照回報狀況；主任寫日誌時可以併進去，辦公室可以下載照片、封存。",
    zone: "field",
    roles: [FIELD, SUP, OFFICE, OWNER],
    alsoOpenTo: [REVIEWER],
    actions: [
      {
        key: "field-reports.create",
        label: "新增現場回報",
        desc: "在現場拍照、寫說明送出一則回報。",
        roles: [FIELD, SUP, OWNER],
      },
    ],
    pages: [
      {
        path: "/field-reports/new",
        title: "新增現場回報",
        perm: "field-reports.create",
        roles: [FIELD, SUP, OWNER],
      },
      { path: "/field-reports/[id]", title: "現場回報詳情", roles: ALL_ROLES },
    ],
  },
  {
    key: "attendance",
    title: "打卡",
    icon: "MapPin",
    path: "/attendance",
    desc: "到工地用手機定位打上下班卡；同一頁也看得到自己這週的班表、可以標排休。",
    zone: "field",
    roles: [FIELD, SUP],
    alsoOpenTo: [OFFICE, REVIEWER, OWNER],
  },
  {
    key: "leaves",
    title: "請假",
    icon: "CalendarOff",
    path: "/leaves",
    desc: "送假單、看假單進度；主管在這裡簽底下的人的假。工地主任請假時可以指定一位現場人員代送日誌。",
    // 2026-12-10 Evelyn 定:請假歸人事(原本放「個人」)
    zone: "hr",
    roles: ALL_ROLES,
    pages: [
      {
        path: "/leaves/new",
        title: "申請請假",
        roles: [FIELD, SUP, OFFICE, REVIEWER],
        note: "核定人沒有上一層可以簽，所以不能送假單。",
      },
      { path: "/leaves/[id]", title: "假單詳情", roles: ALL_ROLES, note: "只看得到自己的、或輪到自己簽的。" },
    ],
  },
  {
    key: "messages",
    title: "消息",
    icon: "Bell",
    path: "/messages",
    desc: "系統給我的消息：簽核意見、退回原因、撤回核定、日誌被修改。右上角的鈴鐺。",
    zone: "personal",
    roles: ALL_ROLES,
    nav: false,
  },
  {
    key: "account",
    title: "我的帳號",
    icon: "UserRound",
    path: "/account",
    desc: "改密碼、綁定 LINE 通知、看自己的身份。",
    zone: "personal",
    roles: ALL_ROLES,
    nav: false,
  },
  {
    key: "reports",
    title: "報表",
    icon: "ChartColumn",
    path: "/reports",
    desc: "跨案件的統計與盤點：工項累計、未簽約、案件進度、出勤、簽核延遲、登入與操作紀錄，可下載 Excel。",
    zone: "office",
    roles: [SUP, OFFICE, OWNER],
    alsoOpenTo: [REVIEWER],
    actions: [
      {
        key: "reports.manage",
        label: "管理用報表",
        desc: "今日打卡、工時對帳、操作紀錄、PDF 批次重產這幾張只給辦公室助理與核定人。",
        roles: MANAGERS,
      },
    ],
    pages: [
      { path: "/reports/work-items", title: "工項累計報表", roles: NOT_FIELD },
      { path: "/reports/unsigned", title: "合約外／未簽約報表", roles: NOT_FIELD },
      { path: "/reports/cases-overview", title: "案件進度總覽", roles: NOT_FIELD },
      { path: "/reports/attendance", title: "出勤明細報表", roles: NOT_FIELD },
      { path: "/reports/sign-delays", title: "簽核延遲分析", roles: [OFFICE, REVIEWER, OWNER] },
      { path: "/reports/today-attendance", title: "今日打卡儀表板", perm: "reports.manage", roles: MANAGERS },
      { path: "/reports/work-hours", title: "工時對帳", perm: "reports.manage", roles: MANAGERS },
      {
        path: "/reports/audit",
        title: "操作紀錄",
        perm: "reports.manage",
        roles: MANAGERS,
        note: "薪資類的紀錄只有有薪資金額權限的人看得到（資料庫規則）。",
      },
      { path: "/reports/regen-pdfs", title: "PDF 批次重產", perm: "reports.manage", roles: MANAGERS },
      { path: "/reports/logins", title: "登入紀錄", roles: MANAGERS, systemAdmin: true },
    ],
  },
  {
    key: "ask",
    title: "AI 問答",
    icon: "Sparkles",
    path: "/ask",
    desc: "用講的問系統、叫它準備要做的事：哪些日誌等我核定、把這份退回、下載月報。都要你按確認才執行，薪資與個資不提供給 AI。",
    zone: "ai",
    // 只開給核定人（2026-12-18 Evelyn：「目前只能讓老闆身分用」；原本系統管理者也可以）。頁面另外在 lib/ask/access.ts 擋角色
    roles: [OWNER],
  },
  {
    key: "payroll-attendance",
    title: "出勤登記",
    icon: "ListChecks",
    path: "/payroll/attendance",
    desc: "會計每天點名：每個人今天全天、半天還是沒來，在哪個工地、加班幾小時。月底算薪水只看這張表。",
    zone: "hr",
    roles: MANAGERS,
  },
  {
    key: "schedule",
    title: "排班",
    icon: "CalendarDays",
    path: "/schedule",
    desc: "每週的班表：誰哪天排哪個班、在哪個工地；員工可以先標排休。",
    zone: "hr",
    roles: [SUP, OFFICE, OWNER],
    note: "工地主任只能看。",
    actions: [
      {
        key: "schedule.edit",
        label: "排班與班別範本",
        desc: "排班、複製上週、維護班別範本。",
        roles: MANAGERS,
      },
    ],
    pages: [
      { path: "/schedule/templates", title: "班別範本", perm: "schedule.edit", roles: MANAGERS },
    ],
  },
  {
    key: "payroll",
    title: "薪資",
    icon: "Wallet",
    path: "/payroll",
    desc: "每個月三步：加減項與勞健保、月結、薪資單。薪資規則和假日行事曆也在這裡。金額的部分要另外授權才看得到。",
    zone: "hr",
    roles: MANAGERS,
    cardPerPage: true,
    actions: [
      {
        key: "payroll.money",
        label: "薪資金額",
        desc: "看與改薪資金額：每個人的薪制、加減項、勞健保，做月結與重新開啟。核定人預設就有，也可以開給辦公室助理。",
        roles: [OWNER],
        wired: true,
        grant: { by: [OWNER], to: [OFFICE] },
        legacyColumn: "can_manage_payroll",
      },
    ],
    pages: [
      {
        path: "/payroll/settings",
        title: "薪資規則設定",
        desc: "工時、加班費怎麼算、勞健保費率與投保級距、發薪日。",
        icon: "SlidersHorizontal",
      },
      {
        path: "/payroll/holidays",
        title: "假日行事曆",
        desc: "國定假日、補假、補班日。點名和排班會標出這些日子。",
        icon: "CalendarHeart",
      },
      {
        path: "/payroll/items",
        title: "加減項與勞健保",
        desc: "每個人的津貼、獎金、代墊、扣款，還有勞健保自付額。",
        icon: "ListPlus",
        perm: "payroll.money",
        roles: [OWNER],
        alsoOpenTo: [OFFICE],
        note: "沒有薪資金額權限的辦公室助理開得了這頁，但只看到「要先授權」的說明。",
      },
      {
        path: "/payroll/close",
        title: "月結",
        desc: "看這個月每個人實領多少、怎麼算出來的，確認後鎖定，可以下載 Excel。",
        icon: "Calculator",
        perm: "payroll.money",
        roles: [OWNER],
        alsoOpenTo: [OFFICE],
        note: "沒有薪資金額權限的辦公室助理開得了這頁，但只看到「要先授權」的說明。",
      },
      {
        path: "/payroll/slips",
        title: "薪資單",
        desc: "每個人一個月一張，可以列印；還沒結算的月份先看預覽。",
        icon: "ReceiptText",
        perm: "payroll.money",
        roles: [OWNER],
        alsoOpenTo: [OFFICE],
        note: "還沒鎖定的月份是預覽，員工看不到。沒有薪資金額權限的辦公室助理開得了這頁，但只看到「要先授權」的說明。",
      },
    ],
  },
  {
    key: "staff",
    title: "人員管理",
    icon: "Users",
    path: "/staff",
    desc: "全部員工的名冊，沒有登入帳號的也在：職務、公司、到職與離職、連到哪個帳號；有薪資金額權限的人可以在這裡設每個人的薪制。",
    zone: "hr",
    roles: MANAGERS,
    pages: [
      {
        path: "/staff/places",
        title: "打卡地點",
        desc: "辦公室、倉庫這種不是工地的地方，設好之後打卡可以直接選。",
      },
    ],
  },
  {
    key: "me",
    title: "我的資料",
    icon: "IdCard",
    path: "/me",
    desc: "自己這個月的打卡紀錄、薪資單和請假，都在這一頁。只看得到自己的。",
    zone: "hr",
    roles: [FIELD, SUP, OFFICE],
    alsoOpenTo: [REVIEWER, OWNER],
  },
  {
    key: "payslip",
    title: "我的薪資單",
    icon: "ReceiptText",
    path: "/payslip",
    desc: "看自己每個月的薪資明細：出勤天數、加班費、加減項、勞健保、實領。會計結算鎖定後才會出現。",
    // 2026-12-17 D4。核定人、審閱人通常不在點名名單上(沒有薪資單),所以不放入口;頁面不擋任何登入者
    zone: "hr",
    roles: [FIELD, SUP, OFFICE],
    alsoOpenTo: [REVIEWER, OWNER],
    note: "只看得到自己的、而且是已結算鎖定的月份（資料庫規則 pay_slips_self_read）。",
    nav: false, // 從「我的資料」進去(2026-12-23)
  },
  {
    key: "bid",
    title: "投標估價",
    icon: "Calculator",
    path: "/bid",
    desc: "從業主標單到簽約：拆包詢價、查材料價格、加成報價、議價、簽約標單。目前是 Phil 版接進來的第一版，先在測試系統試用。",
    zone: "office",
    roles: [OWNER],
    // 頁面、/api/bid/* 路由都只問 mod.bid;資料表只有伺服器(service role)碰得到
    wired: true,
    grant: { by: [OWNER], to: [OFFICE] },
    note: "核定人預設就有；其他人要個人開通（目前只開放開給辦公室助理）。沒有權限的人打網址是 404。",
  },
  {
    key: "finance",
    title: "財務系統",
    icon: "Landmark",
    path: "/finance",
    desc: "付款給廠商、日常支出、收款與發票、報表與主檔。目前是原樣接進來的第一版，先在測試系統試用。",
    zone: "finance",
    roles: [OWNER],
    // 頁面、/api/finance/* 路由都只問 mod.finance;資料表只有伺服器(service role)碰得到
    wired: true,
    grant: { by: [OWNER], to: [OFFICE] },
    note: "核定人預設就有；其他人要個人開通（目前只開放開給辦公室助理）。沒有權限的人打網址是 404。",
  },
  {
    key: "accounts",
    title: "帳號管理",
    icon: "KeyRound",
    path: "/accounts",
    desc: "登入用的帳號：新增、改角色、重設密碼、停用、LINE 通知設定。員工資料在人事的人員管理，兩邊可以互相連結。",
    zone: "system",
    roles: MANAGERS,
    // 系統管理者不是核定人 / 助理時看得到,但不能改(app/(app)/accounts/actions.ts)
    systemAdmin: "also",
    pages: [
      {
        path: "/accounts/bulk",
        title: "一次建多人",
        desc: "貼上名單，一次建好幾個人的帳號，同時加進人員管理。",
      },
      {
        path: "/accounts/[id]",
        title: "某個人的權限",
        roles: [OWNER],
        note: "放行條件跟管理員後台一樣（mod.admin），辦公室助理打網址是 404。",
      },
    ],
  },
  {
    key: "admin",
    title: "管理員後台",
    // 沒有自己的首頁:每一頁都直接排在導覽列的「系統」底下,入口就是最常看的網站動態
    short: "網站動態",
    icon: "ShieldCheck",
    path: "/admin/activity",
    desc: "網站動態、每個角色能用什麼、系統設定與各種紀錄集中在這裡。",
    zone: "system",
    roles: [OWNER],
    // 系統管理者不是核定人時看得到,但不能改權限(lib/perms/rules.ts)
    systemAdmin: "also",
    pages: [
      { path: "/admin/roles", title: "角色權限" },
      { path: "/admin/settings", title: "設定" },
      { path: "/admin/records", title: "紀錄" },
    ],
  },
  {
    key: "roadmap",
    title: "預計時程",
    icon: "Milestone",
    path: "/roadmap",
    desc: "系統接下來要做的功能與預計月份，核定人可以在上面排先後。",
    zone: "system",
    roles: [OWNER],
    systemAdmin: "also",
    nav: false,
    actions: [
      {
        key: "roadmap.rank",
        label: "排功能先後",
        desc: "調整並儲存功能的優先順序。",
        roles: [OWNER],
      },
    ],
  },
  {
    key: "system",
    title: "系統監控",
    icon: "Gauge",
    path: "/system",
    desc: "系統管理者看的：誰用過、卡在哪、哪些操作慢、出了什麼錯、測試站的問題回報。",
    zone: "system",
    roles: [],
    systemAdmin: "only",
    pages: [
      { path: "/system/usage", title: "常用操作" },
      { path: "/system/slow", title: "慢請求" },
      { path: "/system/errors", title: "錯誤紀錄" },
      { path: "/system/timeline", title: "使用足跡" },
      { path: "/system/timeline/[id]", title: "某個人的使用足跡" },
      { path: "/system/feedback", title: "問題回報清單" },
    ],
  },
] as const;

/**
 * 登入後的首頁(app/(app)/page.tsx 的自動導向)。
 * 不認得的角色 → /cases(跟原本的最後一行 redirect 一樣)。
 */
export const ROLE_HOME: Record<UserRole, string> = {
  site_supervisor: "/home",
  owner: "/dashboard",
  reviewer: "/approvals",
  field_assistant: "/home",
  office_staff: "/dashboard",
};
export const DEFAULT_HOME = "/cases";

export function homePathFor(role: string | null | undefined): string {
  return (role && (ROLE_HOME as Record<string, string>)[role]) || DEFAULT_HOME;
}

/**
 * 「全部功能」頁(2026-12-08)— 把這份清單畫成一張張卡片的那一頁(lib/module-cards.ts)。
 * 它是清單的目錄,不是清單裡的一個功能:登入的人都看得到、沒有自己的權限 key
 * (所以不用動資料庫的 role_perm_defaults)。
 * 2026-12-23 起,現場人員與工地主任登入後的首頁就是它,畫成大圖示(lib/home-tiles.ts);其他角色仍是卡片目錄。
 */
export const ALL_MODULES_PATH = "/home";
export const ALL_MODULES_TITLE = "全部功能";
export const HOME_TITLE = "首頁";

/** 這個角色登入後的首頁是不是 /home(大圖示版) */
export function usesTileHome(role: string | null | undefined): boolean {
  return homePathFor(role) === ALL_MODULES_PATH;
}

/* ------------------------------------------------------------------ */
/* 權限 key                                                             */
/* ------------------------------------------------------------------ */

/** 「能不能用這個功能」的權限 key */
export function modPerm(moduleKey: string): string {
  return `mod.${moduleKey}`;
}

export type PermDef = {
  key: string;
  label: string;
  desc: string;
  /** 所屬模組的 key */
  module: string;
  kind: "module" | "action";
  roles: readonly UserRole[];
  wired: boolean;
  grant?: ModuleAction["grant"];
  legacyColumn?: ModuleAction["legacyColumn"];
  /** 只由伺服器環境變數的系統管理者名單決定,資料庫的開通 / 關閉對它無效 */
  envOnly: boolean;
};

/** 所有權限(模組的 `mod.<key>` + 各模組的細項),順序固定 */
export const PERMS: readonly PermDef[] = MODULES.flatMap((m) => [
  {
    key: modPerm(m.key),
    label: m.title,
    desc: m.desc,
    module: m.key,
    kind: "module" as const,
    roles: m.roles,
    wired: m.wired === true,
    grant: m.grant,
    envOnly: m.systemAdmin === "only",
  },
  ...(m.actions ?? []).map((a) => ({
    key: a.key,
    label: a.label,
    desc: a.desc,
    module: m.key,
    kind: "action" as const,
    roles: a.roles,
    wired: a.wired === true,
    grant: a.grant,
    legacyColumn: a.legacyColumn,
    envOnly: false,
  })),
]);

const PERM_BY_KEY = new Map(PERMS.map((p) => [p.key, p]));

export function permDef(key: string): PermDef | undefined {
  return PERM_BY_KEY.get(key);
}

/** 某個角色預設有的權限 key(不認得的角色 → 空) */
export function roleDefaultPerms(role: string | null | undefined): string[] {
  if (!role) return [];
  return PERMS.filter((p) => (p.roles as readonly string[]).includes(role)).map((p) => p.key);
}

/** 系統管理者(環境變數名單)額外有的權限 */
export const SYSTEM_ADMIN_PERMS: readonly string[] = MODULES.filter((m) => m.systemAdmin).map(
  (m) => modPerm(m.key),
);

/** 資料庫 role_perm_defaults 應該有的列(角色, 權限 key),排序固定 */
export function rolePermPairs(): { role: UserRole; perm_key: string }[] {
  const out: { role: UserRole; perm_key: string }[] = [];
  for (const role of ALL_ROLES) {
    for (const perm_key of roleDefaultPerms(role)) out.push({ role, perm_key });
  }
  return out.sort(
    (a, b) => a.role.localeCompare(b.role) || a.perm_key.localeCompare(b.perm_key),
  );
}

/* ------------------------------------------------------------------ */
/* 查頁面                                                               */
/* ------------------------------------------------------------------ */

export type ResolvedPage = {
  module: ModuleDef;
  path: string;
  title: string;
  /** 導覽列上的名稱(入口頁用模組短名) */
  navLabel: string;
  /** 導覽列用來判斷要不要顯示的權限 key */
  perm: string;
  /** 現在放行的角色(不含 alsoOpenTo) */
  roles: readonly UserRole[];
  alsoOpenTo: readonly UserRole[];
  systemAdmin: boolean;
  /** 路徑裡有 [id] 這類動態段 */
  dynamic: boolean;
};

/** 清單裡的每一頁(入口頁 + 子頁) */
export const ALL_PAGES: readonly ResolvedPage[] = MODULES.flatMap((m) => {
  const entry: ResolvedPage = {
    module: m,
    path: m.path,
    title: m.title,
    navLabel: m.short ?? m.title,
    perm: modPerm(m.key),
    roles: m.roles,
    alsoOpenTo: m.alsoOpenTo ?? [],
    systemAdmin: m.systemAdmin !== undefined,
    dynamic: false,
  };
  const subs = (m.pages ?? []).map(
    (p): ResolvedPage => ({
      module: m,
      path: p.path,
      title: p.title,
      navLabel: p.title,
      perm: p.perm ?? modPerm(m.key),
      roles: p.roles ?? m.roles,
      alsoOpenTo: p.alsoOpenTo ?? [],
      systemAdmin: p.systemAdmin === true || m.systemAdmin !== undefined,
      dynamic: p.path.includes("["),
    }),
  );
  return [entry, ...subs];
});

const PAGE_BY_PATH = new Map(ALL_PAGES.map((p) => [p.path, p]));

export function pageByPath(path: string): ResolvedPage | undefined {
  return PAGE_BY_PATH.get(path);
}

export function moduleByKey(key: string): ModuleDef | undefined {
  return MODULES.find((m) => m.key === key);
}

/**
 * 依現行的頁面檢查,這個角色打這個網址進不進得去(只看角色與系統管理者名單;
 * 不含「代理期間」這類跟資料有關的條件)。lib/__tests__/live-access.test.ts 拿它跟實際登入的結果比對。
 */
export function pageOpensFor(
  page: ResolvedPage,
  role: UserRole,
  systemAdmin: boolean,
): boolean {
  if (page.module.systemAdmin === "only") return systemAdmin;
  if (page.systemAdmin && systemAdmin) return true;
  return page.roles.includes(role) || page.alsoOpenTo.includes(role);
}
