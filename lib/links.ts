/**
 * 站內連結 — 「某一筆東西的網址」只在這裡組。
 *
 * 為什麼:同一種連結(某份日誌、某個案件、某張假單…)原本散在三四十個地方各寫一次,
 * 通知(LINE 按鈕、站內消息)、清單、報表、redirect、revalidatePath 都各自拼字串。
 * 之後要讓通知、搜尋、首頁卡片都指到同一個地方,或是哪一頁搬家,只改這裡。
 *
 * 規則:
 *   - 只回站內路徑(以 / 開頭),不含網域;LINE 按鈕要的完整網址由 lib/line 那邊補。
 *   - 純函式、沒有任何 import:server 與 client 元件都能用,也能直接丟給 revalidatePath / redirect。
 *   - 參數照原樣放進網址(id 是 UUID、月份是 YYYY-MM、日期是 YYYY-MM-DD,不需要編碼)。
 *     要帶使用者輸入的文字當查詢參數時,用 URLSearchParams,不要加在這裡。
 *   - 沒有參數的固定頁(/logs、/approvals…)在功能清單 lib/modules.ts,不用包成函式。
 *
 * lib/__tests__/links.test.ts 釘住每一個函式的輸出。
 */

/** 日誌詳情頁上可以直接捲到的段落 */
export type LogAnchor = "approval-trail" | "edit-trail";

export const links = {
  /* ---------- 案件 ---------- */
  case: (caseId: string) => `/cases/${caseId}`,
  caseEdit: (caseId: string) => `/cases/${caseId}/edit`,
  caseImport: (caseId: string) => `/cases/${caseId}/import`,

  /* ---------- 施工日誌 ---------- */
  log: (logId: string, anchor?: LogAnchor) =>
    anchor ? `/logs/${logId}#${anchor}` : `/logs/${logId}`,
  logEdit: (logId: string) => `/logs/${logId}/edit`,
  /** 新增日誌:帶案件、從某份複製(from)、或代理某張假單(leave)— 一次只帶一種 */
  logNew: (from: { case: string } | { from: string } | { leave: string }) => {
    if ("case" in from) return `/logs/new?case=${from.case}`;
    if ("from" in from) return `/logs/new?from=${from.from}`;
    return `/logs/new?leave=${from.leave}`;
  },
  /** 某個案件的日誌清單 */
  logsOfCase: (caseId: string) => `/logs?case=${caseId}`,

  /* ---------- 簽核 ---------- */
  /** 某份日誌的簽核頁(審核 / 核定 / 加簽共用) */
  approval: (logId: string) => `/approvals/${logId}`,
  /** 待簽清單，先勾好這幾份(AI 問答整理好的批簽;id 以逗號分隔) */
  approvalsPreselect: (logIds: string[]) => `/approvals?select=${logIds.join(",")}`,

  /* ---------- 現場回報 ---------- */
  fieldReport: (reportId: string) => `/field-reports/${reportId}`,
  fieldReportEdit: (reportId: string) => `/field-reports/${reportId}?edit=1`,
  fieldReportNew: (caseId: string) => `/field-reports/new?case=${caseId}`,

  /* ---------- 請假 ---------- */
  leave: (leaveId: string) => `/leaves/${leaveId}`,
  /** 全部人的假單(某個月) */
  leavesMonth: (month: string) => `/leaves?view=all&month=${month}`,
  /** 每個人的特休餘額 */
  annualBalances: () => "/leaves?view=annual",

  /* ---------- 加班 ---------- */
  overtime: (requestId: string) => `/overtime/${requestId}`,
  /** 全部人的加班單(某個月) */
  overtimeMonth: (month: string) => `/overtime?view=all&month=${month}`,
  /** 每個人的補休餘額 */
  compBalances: () => "/overtime?view=comp",

  /* ---------- 預支、津貼 ---------- */
  request: (requestId: string) => `/requests/${requestId}`,
  /** 會計看一個人現在能申請哪些津貼 */
  allowanceCheck: (employeeId: string) => `/requests?view=check&person=${employeeId}`,

  /* ---------- 離職 ---------- */
  leaving: (leavingId: string) => `/leaving/${leavingId}`,
  /* ---------- 報到、員工資料 ---------- */
  onboarding: (onboardingId: string) => `/onboarding/${onboardingId}`,
  /** 新人用手機打開的報到連結(不用登入) */
  join: (token: string) => `/join/${token}`,
  /** 簽好的報到文件 */
  onboardingPaper: (onboardingId: string, kind: string) => `/onboarding/${onboardingId}/paper/${kind}`,
  /** 報到附的檔案;會轉到 5 分鐘的暫時連結 */
  onboardingFile: (onboardingId: string, key: string) => `/onboarding/${onboardingId}/file/${key}`,
  /** 一位員工的基本資料卡 */
  employeeDetails: (employeeId: string) => `/onboarding/people/${employeeId}`,
  employeeDetailsFile: (employeeId: string, key: string) => `/onboarding/people/${employeeId}/file/${key}`,
  hrDocument: (kind: string) => `/onboarding/docs/${kind}`,
  /** 自己簽的報到文件 */
  myPaper: (kind: string) => `/me/papers/${kind}`,

  /** 訓練服務約定書 */
  certAgreement: (certId: string) => `/certs/${certId}/agreement`,
  /** 證照的檔案(n 從 1 開始);會轉到 5 分鐘的暫時連結 */
  certFile: (certId: string, n: number) => `/certs/${certId}/file/${n}`,

  /* ---------- 出工核對 ---------- */
  /** 某一天的打卡與回報;不帶 = 今天 */
  dayCheck: (date?: string) => (date ? `/day-check?date=${date}` : "/day-check"),
  /** 各案場工數 */
  siteWork: (month: string) => `/day-check?view=sites&month=${month}`,

  /** 每個月的班表:我可以確認的日薪人員各排到哪裡 */
  planList: (month: string) => `/day-check?view=plans&month=${month}`,
  /** 某個人某個月的班表(主管看) */
  shiftPlan: (userId: string, month: string) => `/day-check/plan/${userId}?month=${month}`,

  /* ---------- 打卡 / 排班 ---------- */
  /** 自己排某個月的班(日薪人員) */
  myPlan: (month: string) => `/attendance/plan?month=${month}`,
  /** 打卡頁,先選好案件 */
  attendanceAt: (caseId: string) => `/attendance?case=${caseId}`,
  /** 排班表的某一週(week = 那週週一,YYYY-MM-DD) */
  schedule: (week: string) => `/schedule?week=${week}`,

  /* ---------- 薪資(month = YYYY-MM) ---------- */
  payrollClose: (month: string) => `/payroll/close?month=${month}`,
  /** 會計看每個人的薪資單;不帶人 = 名單上第一位 */
  payrollSlips: (month: string, userId?: string) =>
    userId ? `/payroll/slips?month=${month}&user=${userId}` : `/payroll/slips?month=${month}`,
  /** 年度薪資總表;by = paid 依發薪日、work 依工作月份 */
  payrollYearly: (year: number, by: "paid" | "work") => `/payroll/yearly?year=${year}${by === "work" ? "&by=work" : ""}`,
  payrollItems: (month: string) => `/payroll/items?month=${month}`,
  /** 出勤登記;view = "month" 是整月總表,不帶是每日點名 */
  payrollAttendance: (month: string, view?: "month") =>
    view ? `/payroll/attendance?month=${month}&view=${view}` : `/payroll/attendance?month=${month}`,
  payrollHolidays: (year: number | string) => `/payroll/holidays?year=${year}`,
  /** 員工自己的薪資單;不帶月份 = 最新一張 */
  payslip: (month?: string) => (month ? `/payslip?month=${month}` : "/payslip"),

  /* ---------- 報表 ---------- */
  /** 出勤報表:某個案件,或某個人的一段日期 */
  reportAttendance: (filter: { case: string } | { user: string; from: string; to: string }) =>
    "case" in filter
      ? `/reports/attendance?case=${filter.case}`
      : `/reports/attendance?user=${filter.user}&from=${filter.from}&to=${filter.to}`,
  /** 工時對帳:某個月,可以再指定一個人 */
  reportWorkHours: (month: string, userId?: string | null) =>
    userId ? `/reports/work-hours?month=${month}&user=${userId}` : `/reports/work-hours?month=${month}`,

  /* ---------- 財務系統(第 1 步:原樣接進來的那一版,見 docs/FINANCE.md) ---------- */
  /** 某一版財務系統的畫面(放在 iframe 裡;version 例 phil-2026-12-07) */
  financeApp: (version: string, opts?: { embed?: boolean }) =>
    `/api/finance/app/${version}/index${opts?.embed ? "?embed=1" : ""}`,
  /** 財務系統的一個附件(請款單、發票照片、合約 PDF);開的時候才換成有時效的下載網址 */
  financeFile: (assetId: string) => `/api/finance/file/${assetId}`,

  /* ---------- 投標估價(第 1 步:Phil 版接進來,見 docs/BID.md) ---------- */
  /** 某一版投標估價的畫面(放在 iframe 裡;version 例 yumin-2026-12-20) */
  bidApp: (version: string) => `/api/bid/app/${version}/index`,

  /* ---------- 帳號管理 ---------- */
  /** 某個人的權限 */
  adminPerson: (userId: string) => `/accounts/${userId}`,

  /* ---------- 系統監控 ---------- */
  /** 某個人的使用足跡 */
  timeline: (userId: string) => `/system/timeline/${userId}`,
} as const;
