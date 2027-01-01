export type UserRole =
  | "office_staff"
  | "site_supervisor"
  /** 審閱人(2026-09):日誌在系統上多一關簽核,簽名不進 PDF — 見 lib/approvals/review-stage.ts */
  | "reviewer"
  | "owner"
  | "field_assistant";

export type Profile = {
  id: string;
  full_name: string;
  role: UserRole;
  company: string;
  phone: string | null;
  is_active: boolean;
  /**
   * 老闆授權此帳號(限 office_staff)看薪資金額、做月結(migration-2.40)。
   * 可選:migration 沒跑時欄位不存在,讀到 undefined 一律當 false。
   */
  can_manage_payroll?: boolean;
  created_at: string;
  updated_at: string;
};
export type CaseStatus = "active" | "paused" | "closed";
export type WorkItemType =
  | "section"
  | "item"
  | "spec"
  | "manual"
  | "extra"     // 合約外項目（已簽約追加；有單價/複價）
  | "unsigned"; // 未簽約施工內容（待 office_staff 補報價、簽約後改為 extra）

/** 合約外/未簽約 的報價狀態。pending=待報價,quoted=已報價(有單價即視為已報價) */
export type QuoteStatus = "pending" | "quoted";
export type TenderImportStatus = "parsed" | "imported" | "failed";
export type LogStatus = "draft" | "submitted" | "approved" | "rejected";
export type ApprovalStage = "fill" | "review" | "audit" | "approve";
export type ApprovalDecision = "approved" | "rejected";
export type WeatherOption = "晴" | "多雲" | "陰" | "小雨" | "大雨" | "雨停";
export type DailyWeather = {
  am?: WeatherOption;
  pm?: WeatherOption;
};

export type DailyLogWorkItem = {
  work_item_id: string;     // FK 到 case_work_items.id
  qty: number;              // 永遠是「絕對量」（unit 的自然單位）。percent mode 也存 0-1 fraction。
  qty_mode?: "absolute" | "percent"; // UI 顯示模式；default absolute
  note?: string;
};

export type DailyLogSubcontractor = {
  trade: string;
  today?: number;
  accumulated?: number;
};

export type DailyLogMachine = {
  name: string;
  today?: number;
  accumulated?: number;
};

export type DailyLogManpower = {
  own?: number;             // 舊資料相容
  contract?: number;        // 舊資料相容
  today_total?: number;
  accumulated_total?: number;
  /**
   * 點工人數(2026-08 業主要求)。臨時加的人力,只請款不簽合約,
   * 因此與 today_total(合約內／會簽約的出工)**分開累計**,兩者不相加。
   */
  day_labor?: number;
  day_labor_accumulated?: number;
  /** 這些點工今天做什麼 — 請款時要有依據 */
  day_labor_note?: string;
  /**
   * 今日上工名單(2026-12):今天在這個工地上工的員工 id。打卡的人自動勾好、主任補漏;
   * 出勤登記頁拿來當線索。點工沒有帳號,不在這裡。見 lib/logs/crew.ts
   */
  crew?: string[];
  /** 今日上工名單裡只上半天的人(crew 的子集;2026-12-22)。沒有 = 全部全天 */
  crew_half?: string[];
  subcontractors?: DailyLogSubcontractor[];
  /** 下包廠商進場(2027-01):哪一家、材料和數量、做了什麼。見 lib/logs/sub-vendors.ts */
  sub_vendors?: import("@/lib/logs/sub-vendors").SubVendor[];
  machines?: DailyLogMachine[];
  /**
   * 本日無施工(2026-09 業主要求):下雨 / 放假 / 等材料的日子主任也要送日誌,
   * 一樣走完整簽核。true 時 work_items / today_total 都是空的,
   * 送出不受「至少 1 個工項」限制。放 manpower jsonb 是為了不用 migration。
   */
  no_work?: boolean;
  /** 無施工原因(選填,自由文字;表單提供天候 / 假日等常用選項) */
  no_work_reason?: string;
};

export type DailyLogExtraItem = {
  name: string;             // 施工項目名稱
  unit?: string;
  qty?: number;
  headcount?: number;       // 人數
  location?: string;        // 位置
  requested_by?: string;    // 甲方交辦人員
  reason?: string;          // 事由
};

export type DailyLogUnsignedItem = {
  name: string;
  unit?: string;
  qty?: number;
  headcount?: number;       // 人數
  category?: "點工" | "變更追加";
  quote_amount?: number;    // 報價金額
  reason?: string;          // 尚未追加/報價事由
};

/**
 * 日誌照片(每張可附文字說明)。舊資料是純 string[](僅 path),
 * 新資料是 LogPhoto[];讀取時用 normalizeLogPhotos 統一處理。
 */
export type LogPhoto = {
  path: string;
  caption: string;
  /** 有標註時:path 是標註後的圖,這裡指向未標註的原始檔(網站日後選圖用)。
   *  cleanup-orphan-photos cron 的 collectPaths 也認這個欄位,原檔不會被清 */
  original_path?: string;
};

export type DailyLog = {
  id: string;
  case_id: string;
  supervisor_id: string | null;
  log_date: string;
  weather: string | null;   // JSON string: { am, pm }
  manpower: DailyLogManpower;
  work_items: DailyLogWorkItem[];
  extra_items: DailyLogExtraItem[];      // 非合約內
  unsigned_items: DailyLogUnsignedItem[]; // 未簽約
  photos: LogPhoto[];        // 舊資料 jsonb 可能是 string[]，讀取時用 normalizeLogPhotos 處理
  vendor_notices: string | null;
  notes: string | null;
  status: LogStatus;
  current_stage: ApprovalStage | null;     // submitted 時表當前在哪關；其他狀態為 null
  submitted_at: string | null;
  pdf_path: string | null;                  // 核定通過後產生的 PDF 在 daily-log-pdfs bucket 的路徑
  pdf_status: PdfStatus;                    // PDF 產生狀態（migration-2.11 起）
  pdf_error: string | null;                 // 失敗原因（pdf_status='failed' 時填）
  // migration-2.22:首次送出時的 GPS 戳記。post-edit 不重寫,保留原始送出位置。
  submit_lat: number | null;
  submit_lng: number | null;
  submit_accuracy_m: number | null;
  submit_distance_m: number | null;
  submit_within_geofence: boolean | null;
  /** migration-2.43:代理填寫 — 這份是 supervisor_id(代理人)替哪位請假的主任填的;
   *  null = 本人填。migration 沒跑時欄位不存在(undefined),一律當本人填 */
  proxy_for?: string | null;
  created_at: string;
  updated_at: string;
};

/** PDF 產生狀態,搭配 pdf_path 使用。migration-2.11 起。 */
export type PdfStatus = 'pending' | 'generating' | 'done' | 'failed';

/**
 * 施工日誌送出後的編輯軌跡。每次 post-submission edit 寫一筆,
 * 紀錄誰、何時、改了哪些欄位、編輯前的完整快照。approved 之後不再開放編輯。
 */
export type DailyLogRevision = {
  id: string;
  log_id: string;
  editor_id: string | null;
  editor_role: UserRole;
  edited_at: string;
  log_status_at_edit: LogStatus;
  snapshot: DailyLogSnapshot;
  changed_fields: DailyLogEditableField[];
  reason: string | null;
};

/** 可被 post-submission edit 改動的欄位 key */
export type DailyLogEditableField =
  | "log_date"
  | "weather"
  | "manpower"
  | "work_items"
  | "extra_items"
  | "unsigned_items"
  | "photos"
  | "vendor_notices"
  | "notes";

/** 編輯前可還原的 daily_log 快照(只含可改欄位) */
export type DailyLogSnapshot = {
  log_date: string;
  weather: string | null;
  manpower: DailyLogManpower;
  work_items: DailyLogWorkItem[];
  extra_items: DailyLogExtraItem[];
  unsigned_items: DailyLogUnsignedItem[];
  photos: LogPhoto[];
  vendor_notices: string | null;
  notes: string | null;
};

export type LogApproval = {
  id: string;
  log_id: string;
  stage: ApprovalStage;
  approver_id: string | null;
  decision: ApprovalDecision;
  comment: string | null;
  signature_url: string | null;
  created_at: string;
};

export type Case = {
  id: string;
  code: string | null;
  name: string;
  location: string | null;
  client: string | null;
  company: string;
  status: CaseStatus;
  started_at: string | null;
  expected_end: string | null;
  notes: string | null;
  // migration-2.20:打卡座標。lat/lng 必須同時 null 或同時有值;radius 預設 200 m。
  lat: number | null;
  lng: number | null;
  geofence_radius_m: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type CaseWorkItem = {
  id: string;
  case_id: string;
  parent_id: string | null;
  sort_path: string;
  depth: number;
  item_type: WorkItemType;
  tender_code: string | null;
  name: string;
  unit: string | null;
  quantity: number | null;
  unit_price: number | null;
  total_price: number | null;
  brand_note: string | null;
  spec_text: string | null;
  skipped: boolean;
  modified_by_user: boolean;
  import_id: string | null;
  // 以下為 migration-2.13 新增欄位,僅 item_type IN ('extra','unsigned') 使用
  quote_status: QuoteStatus | null;        // 待報價/已報價；有單價即視為已報價
  contract_signed_at: string | null;       // 未簽約 → 合約外的時間戳（legacy：已搬到 extra_contracts.signed_at，但欄位保留）
  contract_note: string | null;            // 簽約備註（legacy：已搬到 extra_contracts.note）
  created_by: string | null;               // 誰建立（標單匯入為 null；手動新增帶 auth.uid）
  // migration-2.16 新增:item_type='extra' 必有,指向所屬「追加合約」
  extra_contract_id: string | null;
  created_at: string;
  updated_at: string;
};

/**
 * 追加合約 — 把多筆「未簽約」工項一次包成一份報價單/合約(以合約為單位)。
 * bundle_price 為整份的優惠後總價;若 null 則回退用各品項 total_price 加總。
 */
export type ExtraContract = {
  id: string;
  case_id: string;
  name: string;
  bundle_price: number | null;
  note: string | null;
  signed_at: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type FieldReportStatus = "pending" | "merged" | "archived";

export type FieldReportPhoto = {
  path: string;
  caption: string;
  /** 同 LogPhoto.original_path:標註後保留原始檔的指標 */
  original_path?: string;
};

export type FieldReport = {
  id: string;
  case_id: string;
  author_id: string | null;
  note: string | null;
  photos: FieldReportPhoto[];
  status: FieldReportStatus;
  merged_into_log_id: string | null;
  merged_by: string | null;
  merged_at: string | null;
  // migration-2.22:建立時的 GPS 戳記。後續編輯不重寫。
  submit_lat: number | null;
  submit_lng: number | null;
  submit_accuracy_m: number | null;
  submit_distance_m: number | null;
  submit_within_geofence: boolean | null;
  // migration-2.68:主管判的合不合格(null = 沒判過)、下包廠商
  passed?: boolean | null;
  judged_by?: string | null;
  judged_at?: string | null;
  subs?: unknown;
  created_at: string;
  updated_at: string;
};

/**
 * 打卡事件(migration-2.21)。
 * 上班 / 下班 各寫一筆 row,immutable(無 update / delete)。
 * case_id 為 null 表示「在公司 / 跨工地移動」,note 應在 UI 強制填。
 */
export type AttendanceEventType = "clock_in" | "clock_out";

export type AttendanceEvent = {
  id: string;
  user_id: string;
  case_id: string | null;
  event_type: AttendanceEventType;
  lat: number;
  lng: number;
  accuracy_m: number | null;
  distance_m: number | null;
  within_geofence: boolean | null;
  source: "web" | "liff";
  user_agent: string | null;
  note: string | null;
  created_at: string;
};

/** 請假(migration-2.23;2.65 起簽核跟加班單同一套:工地主任或直屬主管 → 協理 → 核定人,資料層在 lib/leaves) */
export type LeaveType =
  | "personal"
  | "sick"
  | "official"
  | "annual"
  | "menstrual"
  | "bereavement"
  | "marriage"
  | "other"
  /** 補休(migration-2.61):月薪人員拿加班換的 */
  | "comp"
  /* 以下 migration-2.64 */
  | "family_care"
  | "prenatal"
  | "maternity"
  | "paternity"
  | "injury"
  /** 留職停薪 */
  | "unpaid"
  /** 日薪人員臨時不能來 */
  | "absence";

export type LeaveStatus = "pending" | "approved" | "rejected" | "cancelled";
/** undone = 核准之後被撤銷 */
export type LeaveDecision = "approved" | "rejected" | "undone";

export type TenderImport = {
  id: string;
  case_id: string;
  file_name: string;
  file_path: string | null;
  status: TenderImportStatus;
  parse_stats: Record<string, number>;
  warnings: { row: number; msg: string }[];
  imported_count: number;
  skipped_count: number;
  imported_by: string | null;
  created_at: string;
};

/**
 * 站內消息(migration-2.33)。與 LINE 通知不同:不需綁定、不吃官方帳號額度,
 * 登入就看得到 — 業主 2026-08 回報「簽核意見底下的人不會跳通知」的解法。
 */
export type AppMessageEvent =
  | "log_comment" // 簽核通過但有留意見
  | "log_rejected" // 退回(含強制退回)
  | "log_revoked" // 撤回核定
  | "log_edited" // 送出後被修改(含退回改完重送)
  | "leave_proxy_assigned" // 被指定為請假代理人(migration-2.43)
  | "leave_proxy_ended" // 請假代理取消(假單取消 / 退回、換人)
  | "payslip_ready" // 月結鎖定 → 薪資單可以看了(migration-2.50)
  | "overtime_approved" // 加班單核准 / 退回(migration-2.61)
  | "overtime_rejected"
  | "leave_approved" // 假單核准 / 退回 / 撤銷、提前復職(migration-2.65)
  | "leave_rejected"
  | "leave_changed"
  | "request_approved" // 預支、津貼核准 / 退回(migration-2.62)
  | "request_rejected"
  | "request_paid" // 預支已匯款
  | "leaving_changed" // 離職單:最後上班日改了 / 撤回(migration-2.63)
  | "cert_confirmed" // 證照歸檔 / 退回(migration-2.66)
  | "cert_rejected"
  | "cert_training" // 公司送訓,要簽約定書或上傳證書
  | "cert_expiring" // 證照快到期、已過期
  | "stop_insurance" // 留職停薪核准,會計要辦勞健保續保或退保
  | "stop_return" // 留職停薪快復職
  | "grade_changed" // 職等核定、調整(migration-2.67)
  | "grade_decided" // 自己提出的職等調整被核定 / 退回
  | "pay_changed" // 薪水調整
  | "onboarding_arrived" // 新人確認到職,要加保(migration-2.69)
  | "detail_done" // 員工基本資料的更新,會計確認 / 退回
  | "detail_rejected"
  | "bank_changed" // 薪水帳戶換了
  | "handbook_published" // 員工守則有新版,要重新簽
  | "punch_request" // 補打卡申請等你確認(migration-2.68)
  | "punch_decided" // 補打卡被核准 / 退回
  | "report_failed" // 主管說回報不合格,要改
  | "report_fixed" // 不合格的回報改好了
  | "shift_plan_sent" // 日薪人員送出下個月的班表(migration-2.70)
  | "shift_plan_decided" // 班表被確認 / 退回
  | "shift_change_asked" // 對方提出改班,等同意
  | "shift_change_decided"; // 改班有回覆了

export type AppMessage = {
  id: string;
  profile_id: string;
  event_type: AppMessageEvent | string;
  title: string;
  body: string | null;
  link: string | null;
  related_id: string | null;
  actor_id: string | null;
  read_at: string | null;
  created_at: string;
};
