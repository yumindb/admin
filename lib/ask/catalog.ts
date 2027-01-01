/**
 * AI 問答（/ask）可以查的資料：哪些表、哪些欄位、各是什麼意思。
 *
 * 這份清單同時是兩件事：
 *   1. **白名單** — 查詢工具（lib/ask/query.ts）只接受這裡列的表與欄位，其他一律拒絕。
 *   2. **資料目錄** — 原樣寫進給 AI 的說明（lib/ask/prompt.ts），AI 靠它知道怎麼查。
 *
 * 刻意不放的（不會送到 Claude API）：
 *   - 薪資、薪制、加減項、勞健保、月結（`payroll.*` 相關的表全部不列）— docs/AI-ASSISTANT-DESIGN.md §4
 *   - 個資：電話、GPS 座標、裝置資訊、請假事由（可能是病假細節）、簽名圖、照片路徑
 *   - 系統內部：登入紀錄、操作紀錄、監控表、LINE 綁定、通知佇列
 * 要加欄位前先想：這一欄送到 Claude API 可以嗎？
 *
 * 查詢一律用**提問者本人的登入身分**執行，資料庫的 RLS 照常生效 — 這份白名單是第二道防線，不是唯一一道。
 *
 * 純資料，不 import 伺服器端的東西（測試可以直接用）。
 */

export type CatalogColumn = {
  name: string;
  /** 給 AI 看的一句說明（型別、單位、可能的值） */
  desc: string;
  /** jsonb 欄位：可以用 `欄位->鍵` / `欄位->>鍵` 取裡面的值 */
  json?: boolean;
};

export type CatalogTable = {
  name: string;
  desc: string;
  columns: readonly CatalogColumn[];
  /** 預設排序欄位（分頁一定要有穩定排序） */
  defaultOrder: string;
  /**
   * 要有其中一個權限才查得到（跟畫面一致：看不到那個功能的人，問 AI 也問不到）。
   * 沒寫 = 交給資料庫規則（請假、出勤登記、員工名冊、帳號名單）。
   */
  perms?: readonly string[];
};

export const ASK_TABLES: readonly CatalogTable[] = [
  {
    name: "cases",
    perms: ["mod.cases", "mod.my-cases"],
    desc: "工程案件（三家公司共用）。",
    defaultOrder: "created_at",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "code", desc: "案號，例 YM-2026-001" },
      { name: "name", desc: "案名，例「許公館」" },
      { name: "location", desc: "地點" },
      { name: "client", desc: "業主" },
      { name: "company", desc: "承攬的公司" },
      { name: "status", desc: "active 進行中／paused 暫停／closed 結案" },
      { name: "started_at", desc: "開工日 date" },
      { name: "expected_end", desc: "預定完工日 date（「快到期」看這欄）" },
      { name: "notes", desc: "備註" },
      { name: "created_at", desc: "建立時間 timestamptz" },
    ],
  },
  {
    name: "case_work_items",
    perms: ["mod.cases"],
    desc:
      "案件的工項樹（從標單匯入或手動新增）。item_type：section 分類層（沒有自己的數量）、item／spec 標單工項、manual 手動工項、" +
      "extra 合約外項目、unsigned 未簽約的臨時項目。算進度請用 case_progress 工具，不要自己算。",
    defaultOrder: "sort_path",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "case_id", desc: "→ cases.id" },
      { name: "parent_id", desc: "上一層工項 id" },
      { name: "sort_path", desc: "排序用路徑" },
      { name: "depth", desc: "層級" },
      { name: "item_type", desc: "section／item／spec／manual／extra／unsigned" },
      { name: "tender_code", desc: "標單項次" },
      { name: "name", desc: "工項名稱" },
      { name: "unit", desc: "單位" },
      { name: "quantity", desc: "合約數量" },
      { name: "unit_price", desc: "單價（新台幣）" },
      { name: "total_price", desc: "複價（新台幣）" },
      { name: "skipped", desc: "true = 這項略過，不列入進度" },
      { name: "quote_status", desc: "合約外／未簽約項目的報價狀態：pending 待報價／quoted 已報價；標單工項是 null" },
      { name: "contract_signed_at", desc: "未簽約項目補簽約的時間；null = 還沒簽約" },
      { name: "contract_note", desc: "簽約備註" },
      { name: "extra_contract_id", desc: "→ extra_contracts.id（併入哪一份追加合約）" },
      { name: "created_at", desc: "建立時間" },
    ],
  },
  {
    name: "extra_contracts",
    perms: ["mod.cases"],
    desc: "追加合約（把合約外／未簽約項目打包成一份追加合約）。",
    defaultOrder: "created_at",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "case_id", desc: "→ cases.id" },
      { name: "name", desc: "名稱" },
      { name: "bundle_price", desc: "追加總價（新台幣）" },
      { name: "note", desc: "備註" },
      { name: "signed_at", desc: "簽約時間；null = 還沒簽" },
      { name: "created_at", desc: "建立時間" },
    ],
  },
  {
    name: "daily_logs",
    perms: ["mod.logs", "mod.approvals"],
    desc:
      "施工日誌，一案一天一份。流程：draft 草稿 → submitted（current_stage=audit 等辦公室審核 → approve 等核定人核定）→ approved 已核定；" +
      "任一關退回 = rejected。「等我核定」= status submitted 且 current_stage approve。",
    defaultOrder: "log_date",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "case_id", desc: "→ cases.id" },
      { name: "supervisor_id", desc: "填寫的主任（或請假代理人）→ profiles.id" },
      { name: "proxy_for", desc: "代理誰填（請假的主任）→ profiles.id；null = 本人填" },
      { name: "log_date", desc: "日誌日期 date（台北日期）" },
      { name: "weather", desc: "天氣" },
      {
        name: "manpower",
        json: true,
        desc:
          "jsonb：today_total 本日出工人數、day_labor 點工人數（臨時人力，與出工分開累計）、day_labor_note、" +
          "subcontractors 外包工別、sub_vendors 下包廠商（vendor 哪一家、material 進場材料與數量、work 做了什麼）、machines 機具、no_work = true 表示「本日無施工」",
      },
      {
        name: "work_items",
        json: true,
        desc: "jsonb 陣列：[{work_item_id, qty, qty_mode: percent（qty 是完成比例 0–1）| absolute（qty 是數量）}]",
      },
      { name: "extra_items", json: true, desc: "jsonb：當天做的合約外項目" },
      { name: "unsigned_items", json: true, desc: "jsonb：當天做的未簽約臨時項目" },
      { name: "notes", desc: "施工內容與備註（主任寫的文字）" },
      { name: "vendor_notices", desc: "廠商／協力事項" },
      { name: "status", desc: "draft／submitted／approved／rejected" },
      { name: "current_stage", desc: "fill／audit／approve（簽核卡在哪一關）" },
      { name: "submitted_at", desc: "最近一次送出時間" },
      { name: "pdf_status", desc: "核定後 PDF：pending／generating／done／failed" },
      { name: "created_at", desc: "建立時間" },
      { name: "updated_at", desc: "最後修改時間" },
    ],
  },
  {
    name: "log_approvals",
    perms: ["mod.logs", "mod.approvals"],
    desc:
      "日誌簽核軌跡，每簽一次一列。stage：fill 主任送出、audit 辦公室審核、approve 核定人核定、review 審閱人加簽（旁支，不擋流程）。",
    defaultOrder: "created_at",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "log_id", desc: "→ daily_logs.id" },
      { name: "stage", desc: "fill／audit／approve／review" },
      { name: "approver_id", desc: "簽的人 → profiles.id" },
      { name: "decision", desc: "approved 通過／rejected 退回" },
      { name: "comment", desc: "意見或退回原因" },
      { name: "created_at", desc: "簽的時間" },
    ],
  },
  {
    name: "field_reports",
    perms: ["mod.field-reports"],
    desc: "現場回報（現場人員拍照回報狀況）。",
    defaultOrder: "created_at",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "case_id", desc: "→ cases.id" },
      { name: "author_id", desc: "回報人 → profiles.id" },
      { name: "note", desc: "回報內容" },
      { name: "status", desc: "pending 待處理／merged 已併入日誌／archived 已封存" },
      { name: "merged_into_log_id", desc: "併入哪份日誌 → daily_logs.id" },
      { name: "created_at", desc: "回報時間" },
    ],
  },
  {
    name: "leave_requests",
    desc: "請假單（請假事由不提供）。",
    defaultOrder: "start_at",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "applicant_id", desc: "申請人 → profiles.id" },
      { name: "applicant_role", desc: "申請人角色" },
      {
        name: "leave_type",
        desc:
          "personal 事假／sick 病假／official 公假／annual 特休／menstrual 生理假／bereavement 喪假／marriage 婚假／comp 補休／" +
          "family_care 家庭照顧假／prenatal 產檢假／maternity 產假／paternity 陪產檢及陪產假／injury 工傷／unpaid 留職停薪／absence 臨時不能來（日薪）／other 其他（等會計判定）",
      },
      { name: "start_at", desc: "開始 timestamptz" },
      { name: "end_at", desc: "結束 timestamptz" },
      { name: "total_hours", desc: "請假時數" },
      { name: "status", desc: "pending 簽核中／approved 核准／rejected 退回／cancelled 取消" },
      { name: "step", desc: "簽到哪一關：lead 直屬主管／deputy 協理／owner 核定人" },
      { name: "proxy_id", desc: "主任請假時代送施工日誌的現場人員 → profiles.id" },
      { name: "submitted_at", desc: "送出時間" },
      { name: "resolved_at", desc: "核准／退回時間" },
    ],
  },
  {
    name: "attendance_days",
    desc:
      "出勤登記（會計每天點名，月底算薪水依據）。一人一天一列；沒有列 = 還沒點名，days = 0 = 明確記沒來。不含任何金額。",
    defaultOrder: "work_date",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "user_id", desc: "→ employees.id（員工，不是 profiles）" },
      { name: "work_date", desc: "日期 date" },
      { name: "days", desc: "1 全天／0.5 半天／0 沒來" },
      { name: "ot_hours", desc: "加班小時" },
      { name: "sites", json: true, desc: "jsonb 陣列：[{case_id?, label}] 當天在哪些工地" },
      { name: "note", desc: "備註（特休、颱風…）" },
    ],
  },
  {
    name: "attendance_events",
    perms: ["mod.reports", "mod.payroll-attendance"],
    desc: "GPS 打卡紀錄（只增不改）。2027-01 起全員打卡，之前很少人打；算薪水的出勤一律以 attendance_days 為準。一天到幾個工地就有幾張 clock_in，不一定每張都有對應的 clock_out。",
    defaultOrder: "created_at",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "user_id", desc: "→ profiles.id" },
      { name: "case_id", desc: "在哪個案件打卡 → cases.id" },
      { name: "place_name", desc: "固定地點（辦公室、倉庫）的名稱，打在案件上的是空的" },
      { name: "event_type", desc: "clock_in 上班／clock_out 下班" },
      { name: "within_geofence", desc: "是否在工地範圍內" },
      { name: "distance_m", desc: "離工地幾公尺" },
      { name: "source", desc: "來源：manual = 辦公室事後補登，其他值 = 本人用手機打卡" },
      { name: "note", desc: "備註" },
      { name: "created_at", desc: "打卡時間（按下去的那一刻）" },
      { name: "received_at", desc: "系統收到的時間；比 created_at 晚很多 = 沒網路時打的、之後補送" },
    ],
  },
  {
    name: "employees",
    desc:
      "員工名冊（有沒有登入帳號都在）。id 跟 profiles.id 一樣 = 有登入帳號。role 是職務：field_assistant 現場人員、site_supervisor 工地主任、office_staff 辦公室。" +
      "問「有幾個員工」「誰離職」「出勤」用這張，不要用 profiles。",
    defaultOrder: "full_name",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "full_name", desc: "姓名" },
      { name: "role", desc: "職務（見上）" },
      { name: "company", desc: "所屬公司" },
      { name: "hired_on", desc: "到職日 date，沒填是空的" },
      { name: "left_on", desc: "離職日 date" },
      { name: "is_active", desc: "true = 在職、false = 已離職" },
    ],
  },
  {
    name: "profiles",
    desc:
      "登入帳號。role：field_assistant 現場人員、site_supervisor 工地主任、office_staff 辦公室助理、reviewer 審閱人、owner 核定人。" +
      "名字請一律用這張表把 id 換成 full_name 再回答。",
    defaultOrder: "full_name",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "full_name", desc: "姓名" },
      { name: "role", desc: "角色（見上）" },
      { name: "company", desc: "所屬公司" },
      { name: "is_active", desc: "false = 帳號已停用（不等於離職）" },
    ],
  },
  {
    name: "tender_imports",
    perms: ["cases.manage"],
    desc: "標單匯入紀錄。",
    defaultOrder: "created_at",
    columns: [
      { name: "id", desc: "uuid" },
      { name: "case_id", desc: "→ cases.id" },
      { name: "file_name", desc: "檔名" },
      { name: "status", desc: "parsed／imported／failed" },
      { name: "imported_count", desc: "匯入幾項" },
      { name: "skipped_count", desc: "略過幾項" },
      { name: "created_at", desc: "匯入時間" },
    ],
  },
] as const;

const TABLE_BY_NAME = new Map(ASK_TABLES.map((t) => [t.name, t]));

export function askTable(name: string): CatalogTable | undefined {
  return TABLE_BY_NAME.get(name);
}

export const ASK_TABLE_NAMES = ASK_TABLES.map((t) => t.name) as [string, ...string[]];

/** 資料目錄（寫進 system prompt）。內容只來自上面的清單，順序固定（不然快取會失效）。 */
export function catalogText(): string {
  return ASK_TABLES.map((t) => {
    const cols = t.columns
      .map((c) => `  - ${c.name}${c.json ? " (jsonb)" : ""}：${c.desc}`)
      .join("\n");
    return `### ${t.name}\n${t.desc}\n${cols}`;
  }).join("\n\n");
}
