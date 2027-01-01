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
 *   roles      = 角色預設:選了這個角色就有
 *   wired      = 頁面、操作(server action)、資料庫規則(RLS)都問這個權限,不直接看角色(2026-12-31 起,
 *                除了「每個人都有」的那幾項之外都是)。所以可以對個人單獨打開 / 關掉,關了就真的進不去。
 *   grant.to   = 角色預設沒有、但可以單獨打開的角色;空的 = 只能關、不能另外打開
 *                (寫日誌、簽核跟著角色走:簽名要看得出是哪個身分簽的)。
 *   alsoOpenTo = 沒有這個權限、但頁面仍然放行的角色(例:現場人員看自己代理寫的日誌)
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
  /** true = 頁面、操作、資料庫規則都看這個權限,可以對個人單獨打開 / 關掉 */
  wired?: boolean;
  /**
   * 誰可以把這個權限開給別人、可以開給哪些角色。沒寫 = 目前不開放個人開通。
   * 任何情況下都不能開給自己(lib/perms/rules.ts)。
   */
  grant?: { by: readonly UserRole[]; to: readonly UserRole[] };
  /**
   * true = 上一層功能關掉時一起關(關掉「案件」,開案與修改也跟著關)。
   * 沒寫 = 各自獨立(例:沒有「簽核」的工地主任也看得到「我簽過的」)。
   */
  withModule?: boolean;
};

export type ModulePage = {
  path: string;
  title: string;
  desc?: string;
  /** 「全部功能」頁的圖示(只有 cardPerPage 的功能用得到;沒寫 = 跟功能一樣) */
  icon?: string;
  /** 這一頁要哪個權限;沒寫 = 這個功能的 `mod.<key>` */
  perm?: string;
  /** 有其中任何一個權限也開得了(除了 perm 之外) */
  orPerms?: readonly string[];
  /** 有權限之外,角色還要是這幾種才開得了(例:核定人沒有上一層可以簽,不能送假單) */
  onlyRoles?: readonly UserRole[];
  /** 沒有這個權限、頁面仍然放行的角色(見檔頭說明) */
  alsoOpenTo?: readonly UserRole[];
  /** 系統管理者(SYSTEM_ADMIN_USERNAMES)不論角色也能開 */
  systemAdmin?: boolean;
  /** true = 「全部功能」的卡片不列這一頁(從功能自己的頁面進去就好) */
  unlisted?: boolean;
  /** true = 還要是登記的會計或有「薪資金額」的人(登記在人員管理,角色看不出來) */
  handlersOnly?: boolean;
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
  /** 沒有這個權限、入口頁仍然放行的角色 */
  alsoOpenTo?: readonly UserRole[];
  /**
   * 系統管理者(環境變數 SYSTEM_ADMIN_USERNAMES,不是資料庫角色):
   *   "only" = 只有系統管理者能用(不看角色、也不能用資料庫開通)
   *   "also" = 角色預設之外,系統管理者也能看
   */
  systemAdmin?: "only" | "also";
  /** false = 不放進導覽列(例:右上角圖示進入的消息 / 我的帳號、不公開的預計時程) */
  nav?: false;
  /** 權限畫面上的名稱(功能名稱講不清楚範圍時才寫) */
  permLabel?: string;
  /** 權限畫面上的一句說明(比 desc 短;沒寫就用 desc) */
  permDesc?: string;
  /** true = 頁面、操作、資料庫規則都看 `mod.<key>`,可以對個人單獨打開 / 關掉(見檔頭說明) */
  wired?: boolean;
  /** 誰可以把這個功能開給別人、可以開給哪些角色(要先 wired)。沒寫 = 不開放個人開通。 */
  grant?: ModuleAction["grant"];
  /** 沒開通時,「全部功能」頁的鎖頭卡片只給這些角色看(沒寫 = 可以開給他的都看得到) */
  lockedFor?: readonly UserRole[];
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

/** 角色預設是 roles;其他角色可以單獨打開,有的人也可以單獨關掉。只有核定人能動 */
function switchable(roles: readonly UserRole[]) {
  return { roles, wired: true, grant: { by: [OWNER], to: ALL_ROLES.filter((r) => !roles.includes(r)) } };
}
/** 跟著角色走:只能對個人關掉,不能開給別的角色 */
function closeOnly(roles: readonly UserRole[]) {
  return { roles, wired: true, grant: { by: [OWNER], to: [] as readonly UserRole[] } };
}

export const MODULES: readonly ModuleDef[] = [
  {
    key: "dashboard",
    title: "儀表板",
    icon: "LayoutDashboard",
    path: "/dashboard",
    desc: "一眼看完今天要處理的事：待簽的日誌、各案件進度的紅黃綠燈、需要注意的警示。",
    permDesc: "全公司的紅綠燈：待簽、進度落後、沒打卡、合約外金額。",
    zone: "office",
    ...switchable(MANAGERS),
    pages: [
      {
        path: "/dashboard/reminders",
        title: "提醒天數",
        desc: "幾天沒處理要提醒、進度落後多少算落後。",
        onlyRoles: [OWNER],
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
    permDesc: "看全部案件、工項與進度。",
    zone: "office",
    ...switchable(NOT_FIELD),
    note: "沒有「案件」但有「我的案場」的人開 /cases 會被帶到「我的案場」。",
    actions: [
      {
        key: "cases.manage",
        label: "開案與修改案件",
        desc: "新增與修改案件、匯入標單、看金額、補報價與追加合約。",
        ...switchable(MANAGERS),
        withModule: true,
      },
    ],
    pages: [
      { path: "/cases/new", title: "新增案件", perm: "cases.manage" },
      {
        path: "/cases/[id]",
        title: "案件詳情",
        orPerms: ["mod.my-cases"],
        note: "現場人員從「我的案場」點進來；金額與編輯按鈕要有「開案與修改案件」才看得到。",
      },
      { path: "/cases/[id]/edit", title: "編輯案件", perm: "cases.manage" },
      { path: "/cases/[id]/import", title: "匯入標單", perm: "cases.manage" },
    ],
  },
  {
    key: "my-cases",
    title: "我的案場",
    icon: "HardHat",
    path: "/my-cases",
    desc: "現場的人自己有在跑的案場清單，點進去看案件與工項。",
    permDesc: "自己最近有去的案場。",
    zone: "field",
    ...closeOnly([FIELD, SUP]),
    note: "其他角色看「案件總覽」，開這頁會被帶過去。",
  },
  {
    key: "logs",
    title: "施工日誌",
    short: "日誌",
    icon: "FileText",
    path: "/logs",
    desc: "每天的施工日誌：勾工項、填數量、出工與點工人數、照片、天氣；送出後依序審核、核定，核定完自動產生 PDF。",
    permDesc: "看全部的施工日誌。",
    zone: "field",
    ...switchable(NOT_FIELD),
    alsoOpenTo: [FIELD],
    note: "現場人員平常沒有入口（開了只看得到自己代理寫的日誌）；被主任指定為請假代理人的期間，導覽列才出現「代理日誌」。",
    actions: [
      {
        key: "logs.write",
        label: "寫施工日誌",
        desc: "新建、填寫並簽名送出施工日誌。",
        ...closeOnly([SUP, OWNER]),
        withModule: true,
      },
    ],
    pages: [
      {
        path: "/logs/new",
        title: "寫施工日誌",
        perm: "logs.write",
        note: "現場人員在請假代理期間也能開。",
      },
      {
        path: "/logs/[id]",
        title: "日誌詳情",
        alsoOpenTo: [FIELD],
        note: "沒有「施工日誌」的現場人員只能開自己代理寫的那幾份。",
      },
      {
        path: "/logs/[id]/edit",
        title: "修改日誌",
        perm: "logs.write",
        orPerms: ["mod.approvals"],
        onlyRoles: [FIELD, SUP, OFFICE, OWNER],
        alsoOpenTo: [FIELD],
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
    permDesc: "辦公室助理審核、核定人核定、審閱人加簽。",
    zone: "office",
    ...closeOnly([OFFICE, REVIEWER, OWNER]),
    note: "同一個網址，每個角色看到的清單不同。",
    actions: [
      {
        key: "approvals.history",
        label: "我簽過的",
        desc: "回頭看自己簽過、退回過的日誌。",
        ...closeOnly(NOT_FIELD),
      },
    ],
    pages: [
      { path: "/approvals/[id]", title: "簽核頁" },
      {
        path: "/approvals/history",
        title: "我簽過的",
        perm: "approvals.history",
      },
    ],
  },
  {
    key: "field-reports",
    title: "現場回報",
    icon: "Camera",
    path: "/field-reports",
    desc: "現場隨手拍照回報狀況；主任寫日誌時可以併進去，辦公室可以下載照片、封存。",
    permDesc: "看現場拍照回報的清單。",
    zone: "field",
    ...switchable([FIELD, SUP, OFFICE, OWNER]),
    actions: [
      {
        key: "field-reports.create",
        label: "新增現場回報",
        desc: "在現場拍照、寫說明送出一則回報。",
        ...switchable([FIELD, SUP, OWNER]),
        withModule: true,
      },
    ],
    pages: [
      {
        path: "/field-reports/new",
        title: "新增現場回報",
        perm: "field-reports.create",
      },
      { path: "/field-reports/[id]", title: "現場回報詳情" },
    ],
  },
  {
    key: "attendance",
    title: "打卡",
    icon: "MapPin",
    path: "/attendance",
    desc: "到工地用手機定位打上下班卡；同一頁也看得到自己這週的班表，日薪人員在這裡排下個月的班。",
    permDesc: "用手機打上下班卡、看自己的班表、排自己的班或標排休。",
    zone: "field",
    // 辦公室助理也打卡(固定地點「辦公室」)
    ...switchable([FIELD, SUP, OFFICE]),
    pages: [{ path: "/attendance/plan", title: "每月班表", unlisted: true, note: "日薪人員自己排；月薪人員打開只看到一句說明。" }],
  },
  {
    key: "day-check",
    title: "出工核對",
    icon: "UserCheck",
    path: "/day-check",
    desc: "每天看誰有來、打卡和現場回報對不對，按確認就記成出勤。補打卡、每月班表、改班也在這裡處理。",
    permDesc: "確認現場人員每天的出工、每月班表、改班和補打卡申請。只看得到自己可以確認的人；可以點名的人看得到全部。",
    zone: "field",
    ...switchable([SUP, OFFICE, OWNER]),
    pages: [
      {
        path: "/day-check/first-aid",
        title: "急救資料",
        unlisted: true,
        handlersOnly: true,
        note: "只有工地主任、會計、可處理薪資的人和核定人。看誰的都會留紀錄。",
      },
      { path: "/day-check/plan/[userId]", title: "某個人的每月班表" },
    ],
  },
  {
    key: "leaves",
    title: "請假",
    icon: "CalendarOff",
    path: "/leaves",
    desc: "送假單、看特休和補休還剩多少；主管、協理、核定人在這裡簽假單。工地主任請假時可以指定一位現場人員代送日誌。",
    permDesc: "送假單、簽輪到自己的假單、看自己的特休和補休。",
    // 2026-12-10 Evelyn 定:請假歸人事(原本放「個人」)
    zone: "hr",
    ...closeOnly(ALL_ROLES),
    actions: [
      {
        key: "leaves.all",
        label: "全部人的假單與特休",
        desc: "看每個人的假單，和誰還剩幾天特休。證明文件只有會計和可處理薪資的人看得到。",
        ...switchable(MANAGERS),
        withModule: true,
      },
    ],
    pages: [
      {
        path: "/leaves/new",
        title: "申請請假",
        onlyRoles: [FIELD, SUP, OFFICE, REVIEWER],
        note: "核定人沒有上一層可以簽，所以不能送假單。",
      },
      { path: "/leaves/[id]", title: "假單詳情", note: "只看得到自己的、輪到自己簽的、自己簽過的；有「全部人的假單與特休」的人看得到全部。" },
    ],
  },
  {
    key: "overtime",
    title: "加班",
    icon: "Timer",
    path: "/overtime",
    desc: "要加班先送加班單，主管、協理、核定人簽過才算；月薪人員的加班換補休，還有幾小時可以休也在這裡。",
    permDesc: "送加班單、簽輪到自己的加班單、看自己的補休。",
    zone: "hr",
    ...closeOnly(ALL_ROLES),
    actions: [
      {
        key: "overtime.all",
        label: "全部人的加班單與補休",
        desc: "看每個人的加班單，和誰還有補休沒休完。",
        ...switchable(MANAGERS),
        withModule: true,
      },
    ],
    pages: [
      {
        path: "/overtime/new",
        title: "申請加班",
        onlyRoles: [FIELD, SUP, OFFICE],
        note: "要在員工名冊裡（人事的人員管理）才能送。",
      },
      { path: "/overtime/[id]", title: "加班單", note: "只看得到自己的、輪到自己簽的；有「全部人」權限的看得到全部。" },
    ],
  },
  {
    key: "requests",
    title: "預支與津貼",
    icon: "HandCoins",
    path: "/requests",
    desc: "預支薪水、申請津貼，會計、協理、核定人簽過之後自動算進薪水。",
    permDesc: "送自己的預支和津貼申請、簽輪到自己的。",
    zone: "hr",
    ...closeOnly(ALL_ROLES),
    pages: [
      {
        path: "/requests/advance",
        title: "預支薪水",
        onlyRoles: [FIELD, SUP, OFFICE],
        note: "要在員工名冊裡（人事的人員管理）才能送。",
      },
      {
        path: "/requests/allowance",
        title: "申請津貼",
        onlyRoles: [FIELD, SUP, OFFICE],
        note: "要在員工名冊裡（人事的人員管理）才能送。",
      },
      {
        path: "/requests/[id]",
        title: "預支、津貼申請單",
        note: "只看得到自己的、輪到自己簽的；會計和可處理薪資的人看得到全部。工地主任看不到別人的。",
      },
    ],
  },
  {
    key: "certs",
    title: "證照與守則",
    icon: "Award",
    path: "/certs",
    desc: "上傳證照和結訓證書、看員工守則並簽名；會計確認歸檔、登記公司送訓，快到期會提醒。",
    permDesc: "上傳自己的證照、簽員工守則。別人的只有會計、協理、可處理薪資的人看得到。",
    zone: "hr",
    ...closeOnly(ALL_ROLES),
    pages: [
      { path: "/certs/handbook", title: "員工守則", note: "看完在最下面簽名。" },
      {
        path: "/certs/handbook/edit",
        title: "改員工守則",
        unlisted: true,
        handlersOnly: true,
        note: "只有會計和可處理薪資的人。發布新版，每個人都要重新簽。",
      },
      {
        path: "/certs/[id]/agreement",
        title: "訓練服務約定書",
        note: "公司出錢進修、有約定服務期間的才有。本人簽名；會計、協理、可處理薪資的人看得到。",
      },
    ],
  },
  {
    key: "onboarding",
    title: "報到與員工資料",
    short: "報到",
    icon: "UserPlus",
    path: "/onboarding",
    desc: "錄取的人傳一個連結，用手機填資料、上傳證件、簽契約；審核、核薪、核定後開帳號，來上班那天確認到職。員工基本資料也在這裡。",
    permDesc: "產生報到連結、看進度。審核給協理和會計，核定給核定人，員工資料只給會計和可處理薪資的人。",
    zone: "hr",
    roles: [OFFICE, REVIEWER, OWNER],
    wired: true,
    // 跟離職一樣:有證件、薪水,工地主任的帳號看不到
    grant: { by: [OWNER], to: [FIELD] },
    lockedFor: [OFFICE],
    pages: [
      { path: "/onboarding/[id]", title: "報到進度", note: "證件、薪水只有協理、會計、可處理薪資的人和核定人看得到。" },
      { path: "/onboarding/[id]/paper/[kind]", title: "簽好的報到文件", note: "協理、會計、可處理薪資的人和核定人。" },
      {
        path: "/onboarding/people/[id]",
        title: "員工基本資料",
        handlersOnly: true,
        note: "只有會計和可處理薪資的人。看完整號碼和健康資料會留紀錄。",
      },
      { path: "/onboarding/docs/[kind]", title: "改報到文件", unlisted: true, handlersOnly: true, note: "只有會計和可處理薪資的人。改了只影響之後報到的人。" },
    ],
  },
  {
    key: "leaving",
    title: "離職",
    icon: "DoorOpen",
    path: "/leaving",
    desc: "離職單的簽收、移交、未清物、退保與服務證明書；連續曠職的人也在這裡處理。最後上班日過了自動結清。",
    permDesc: "簽收離職單；會計和可處理薪資的人辦移交、曠職與結清。",
    zone: "hr",
    roles: [OFFICE, REVIEWER, OWNER],
    wired: true,
    // 業主定的規則:工地主任的帳號看不到離職
    grant: { by: [OWNER], to: [FIELD] },
    // 現場人員自己的離職申請在「我的資料」,不要再出現一張上鎖的「離職」
    lockedFor: [OFFICE],
    pages: [
      { path: "/leaving/new", title: "登記離職單", unlisted: true, handlersOnly: true, note: "只有會計和可處理薪資的人。幫填紙本的人登記。" },
      {
        path: "/leaving/[id]",
        title: "離職單",
        note: "只看得到輪到自己簽收的、自己簽過的；會計和可處理薪資的人看得到全部。",
      },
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
    permDesc: "工項累計、未簽約、案件進度、出勤明細。",
    zone: "office",
    ...switchable([SUP, OFFICE, OWNER]),
    actions: [
      {
        key: "reports.manage",
        label: "管理用報表",
        desc: "今日打卡、工時對帳、簽核延遲、登入與操作紀錄，下載與補登。",
        ...switchable(MANAGERS),
        withModule: true,
      },
    ],
    pages: [
      { path: "/reports/work-items", title: "工項累計報表" },
      { path: "/reports/unsigned", title: "合約外／未簽約報表" },
      { path: "/reports/cases-overview", title: "案件進度總覽" },
      { path: "/reports/attendance", title: "出勤明細報表" },
      { path: "/reports/sign-delays", title: "簽核延遲分析", perm: "reports.manage" },
      { path: "/reports/today-attendance", title: "今日打卡儀表板", perm: "reports.manage" },
      { path: "/reports/work-hours", title: "工時對帳", perm: "reports.manage" },
      {
        path: "/reports/audit",
        title: "操作紀錄",
        perm: "reports.manage",
        note: "薪資類的紀錄只有有薪資金額權限的人看得到（資料庫規則）。",
      },
      { path: "/reports/regen-pdfs", title: "PDF 批次重產", perm: "reports.manage" },
      { path: "/reports/logins", title: "登入紀錄", perm: "reports.manage", systemAdmin: true },
    ],
  },
  {
    key: "ask",
    title: "AI 問答",
    icon: "Sparkles",
    path: "/ask",
    desc: "用講的問系統、叫它準備要做的事：哪些日誌等我核定、把這份退回、下載月報。都要你按確認才執行，薪資與個資不提供給 AI。",
    permDesc: "用講的查資料、準備要做的事；查得到的跟他自己看得到的一樣。",
    zone: "ai",
    // 預設只有核定人（2026-12-18 Evelyn：「目前只能讓老闆身分用」），其他人由核定人單獨打開
    ...switchable([OWNER]),
  },
  {
    key: "payroll-attendance",
    title: "出勤登記",
    icon: "ListChecks",
    path: "/payroll/attendance",
    desc: "會計每天點名：每個人今天全天、半天還是沒來，在哪個工地、加班幾小時。月底算薪水只看這張表。",
    permDesc: "每天點名：誰來、在哪個工地、加班幾小時。",
    zone: "hr",
    ...switchable(MANAGERS),
  },
  {
    key: "schedule",
    title: "排班",
    icon: "CalendarDays",
    path: "/schedule",
    desc: "每週的班表：誰哪天排哪個班、在哪個工地；員工可以先標排休。",
    permDesc: "看全部人的班表。",
    zone: "hr",
    ...switchable([SUP, OFFICE, OWNER]),
    actions: [
      {
        key: "schedule.edit",
        label: "排班與班別範本",
        desc: "排班、複製上週、維護班別範本。",
        ...switchable(MANAGERS),
        withModule: true,
      },
    ],
    pages: [
      { path: "/schedule/templates", title: "班別範本", perm: "schedule.edit" },
    ],
  },
  {
    key: "payroll",
    title: "薪資",
    icon: "Wallet",
    path: "/payroll",
    desc: "每個月三步：加減項與勞健保、月結、薪資單。薪資規則和假日行事曆也在這裡。金額的部分要另外授權才看得到。",
    permLabel: "薪資規則與假日",
    permDesc: "加班費怎麼算、勞健保費率、發薪日、假日行事曆。",
    zone: "hr",
    ...switchable(MANAGERS),
    cardPerPage: true,
    actions: [
      {
        key: "payroll.money",
        label: "薪資金額",
        desc: "看與改每個人的薪水：薪制、加減項、勞健保、月結、薪資單。",
        ...switchable([OWNER]),
      },
      {
        key: "payroll.totals",
        label: "薪資總表與職等",
        desc: "看每月與年度的薪資總表、每個人的薪資單、日薪人員的職等。登記成會計、協理的人自動開通。",
        ...switchable([OWNER]),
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
        desc: "每個人的津貼、獎金、扣款，還有勞健保自付額。",
        icon: "ListPlus",
        perm: "payroll.money",
      },
      {
        path: "/payroll/close",
        title: "月結",
        desc: "看這個月每個人實領多少、怎麼算出來的，確認後鎖定，可以下載 Excel。",
        icon: "Calculator",
        perm: "payroll.money",
      },
      {
        path: "/payroll/slips",
        title: "每月薪資總表",
        desc: "一個月所有人一張表：日薪、月薪小計，各公司要發多少。點名字看那個人的薪資單，可以列印。",
        icon: "ReceiptText",
        perm: "payroll.money",
        orPerms: ["payroll.totals"],
        note: "登記成會計、協理的人也看得到。還沒鎖定的月份是預覽，員工看不到。",
      },
      {
        path: "/payroll/yearly",
        title: "年度薪資總表",
        desc: "一整年每個人每個月的應發、勞健保、實領，照付薪水的公司分開，可以下載。",
        icon: "Sheet",
        perm: "payroll.totals",
        note: "登記成會計、協理的人自動開通；工地主任的帳號不開。",
      },
      {
        path: "/staff/grades",
        title: "日薪職等",
        desc: "日薪人員的職等與級距：協理提出調整，核定人核定，滿幾個月提醒調一級。",
        icon: "Award",
        perm: "payroll.totals",
        note: "只有登記的協理可以提出，只有核定人可以核定。",
      },
    ],
  },
  {
    key: "staff",
    title: "人員管理",
    icon: "Users",
    path: "/staff",
    desc: "全部員工的名冊，沒有登入帳號的也在：職務、公司、到職與離職、連到哪個帳號；有薪資金額權限的人可以在這裡設每個人的薪制。",
    permDesc: "員工名冊、職務、到職離職、打卡地點。",
    zone: "hr",
    ...switchable(MANAGERS),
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
    pages: [
      {
        path: "/me/leaving",
        title: "離職申請",
        onlyRoles: [FIELD, SUP, OFFICE],
        unlisted: true,
        note: "只看得到自己的。要在員工名冊裡（人事的人員管理）才能送。",
      },
      { path: "/me/profile", title: "我的基本資料", unlisted: true, note: "只看得到自己的。改了要會計確認才生效。" },
      { path: "/me/papers/[kind]", title: "我簽的報到文件", note: "只看得到自己的。" },
    ],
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
    permDesc: "拆包詢價、查材料價格、報價、簽約標單。",
    zone: "office",
    // 頁面、/api/bid/* 路由都只問 mod.bid;資料表只有伺服器(service role)碰得到
    ...switchable([OWNER]),
    lockedFor: [OFFICE],
  },
  {
    key: "finance",
    title: "財務系統",
    icon: "Landmark",
    path: "/finance",
    desc: "付款給廠商、日常支出、收款與發票、報表與主檔。目前是原樣接進來的第一版，先在測試系統試用。",
    permDesc: "付款、日常支出、收款與發票。",
    zone: "finance",
    // 頁面、/api/finance/* 路由都只問 mod.finance;資料表只有伺服器(service role)碰得到
    ...switchable([OWNER]),
    lockedFor: [OFFICE],
  },
  {
    key: "accounts",
    title: "帳號管理",
    icon: "KeyRound",
    path: "/accounts",
    desc: "登入用的帳號：新增、改角色、重設密碼、停用、LINE 通知設定。員工資料在人事的人員管理，兩邊可以互相連結。",
    permDesc: "新增帳號、改角色、重設密碼、停用。",
    zone: "system",
    // 能開帳號的人等於能給權限 → 不開給其他角色
    ...closeOnly(MANAGERS),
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
        perm: "mod.admin",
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

/** 登入後真正去的那一頁:角色的首頁被關掉的人改去「全部功能」(那一頁登入的人都開得了) */
export function homePathWith(role: string | null | undefined, perms: ReadonlySet<string>): string {
  const path = homePathFor(role);
  if (path === ALL_MODULES_PATH) return path;
  const page = pageByPath(path);
  return page && perms.has(page.perm) ? path : ALL_MODULES_PATH;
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
  /** 上一層功能關掉時一起關(只有細項有) */
  withModule: boolean;
  /** 只由伺服器環境變數的系統管理者名單決定,資料庫的開通 / 關閉對它無效 */
  envOnly: boolean;
};

/** 所有權限(模組的 `mod.<key>` + 各模組的細項),順序固定 */
export const PERMS: readonly PermDef[] = MODULES.flatMap((m) => [
  {
    key: modPerm(m.key),
    label: m.permLabel ?? m.title,
    desc: m.permDesc ?? m.desc,
    module: m.key,
    kind: "module" as const,
    roles: m.roles,
    wired: m.wired === true,
    grant: m.grant,
    withModule: false,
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
    withModule: a.withModule === true,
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
  /** 這一頁要的權限 key(導覽列也用它判斷要不要顯示) */
  perm: string;
  /** 有其中任何一個也開得了 */
  orPerms: readonly string[];
  /** 有權限之外,角色還要是這幾種;沒寫 = 不限 */
  onlyRoles?: readonly UserRole[];
  alsoOpenTo: readonly UserRole[];
  systemAdmin: boolean;
  /** 路徑裡有 [id] 這類動態段 */
  dynamic: boolean;
  unlisted: boolean;
  handlersOnly: boolean;
};

/** 清單裡的每一頁(入口頁 + 子頁) */
export const ALL_PAGES: readonly ResolvedPage[] = MODULES.flatMap((m) => {
  const entry: ResolvedPage = {
    module: m,
    path: m.path,
    title: m.title,
    navLabel: m.short ?? m.title,
    perm: modPerm(m.key),
    orPerms: [],
    alsoOpenTo: m.alsoOpenTo ?? [],
    systemAdmin: m.systemAdmin !== undefined,
    dynamic: false,
    unlisted: false,
    handlersOnly: false,
  };
  const subs = (m.pages ?? []).map(
    (p): ResolvedPage => ({
      module: m,
      path: p.path,
      title: p.title,
      navLabel: p.title,
      perm: p.perm ?? modPerm(m.key),
      orPerms: p.orPerms ?? [],
      onlyRoles: p.onlyRoles,
      alsoOpenTo: p.alsoOpenTo ?? [],
      systemAdmin: p.systemAdmin === true || m.systemAdmin !== undefined,
      dynamic: p.path.includes("["),
      unlisted: p.unlisted === true,
      handlersOnly: p.handlersOnly === true,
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
 * 這個人打這個網址進不進得去(不含「代理期間」這類跟資料有關的條件)。
 * 頁面自己的檢查(lib/perms/page.ts 的 requirePage)跟它是同一條規則;
 * lib/__tests__/live-access.test.ts 拿它跟實際登入的結果比對。
 */
export function pageOpens(
  page: ResolvedPage,
  who: { role: string | null | undefined; perms: ReadonlySet<string>; systemAdmin: boolean },
): boolean {
  if (page.module.systemAdmin === "only") return who.systemAdmin;
  if (page.systemAdmin && who.systemAdmin) return true;
  const role = (who.role ?? "") as UserRole;
  if (page.onlyRoles && !page.onlyRoles.includes(role)) return false;
  return hasPagePerm(page, who.perms) || page.alsoOpenTo.includes(role);
}

/** 有那一頁的權限(主要的那個,或 orPerms 裡任何一個) */
export function hasPagePerm(page: ResolvedPage, perms: ReadonlySet<string>): boolean {
  return perms.has(page.perm) || page.orPerms.some((k) => perms.has(k));
}

/** 功能底下「跟著一起關」的細項 */
export function childPerms(permKey: string): PermDef[] {
  const def = permDef(permKey);
  if (!def || def.kind !== "module") return [];
  return PERMS.filter((p) => p.module === def.module && p.withModule);
}
