# Yu Min Admin — 專案指令

裕民工務內部工程管理系統。Claude Code 進入此資料夾請先讀此檔再開始工作。

> **最後大更新：2026-07-04。** 本檔描述「現在的系統」；歷史決策的 why 在
> [`docs/decisions.md`](decisions.md)，DB 變更順序在 [`docs/MIGRATIONS.md`](MIGRATIONS.md)。
> 規劃任何架構改動前，這三份都要讀。

## 專案概覽

- **客戶**：裕民工務（三家公司共用一個 instance，員工跨公司）
- **顧問/開發者**：Evelyn @ Still Lab（兼職 + AI 協作）
- **狀態**：Phase 1-2 已上線試用中（production: https://yumin-admin.vercel.app）
- **業務目標**（所有功能決策回到這六件事）：
  1. 工人（現場人員）方便回報現場狀況
  2. 工地主任方便寫施工日誌
  3. 辦公室助理順利管理與追蹤案件
  4. 老闆 Phil 看了滿意（dashboard、簽核順手）
  5. 不漏收臨時／追加工作的錢（合約外、未簽約、追加合約流程）
  6. 提升裕民整體工作效率

## 技術棧

- **Next.js 16**（App Router、React 19、Turbopack）+ TypeScript
  - ⚠ Next 16 的 middleware 慣例改名 `proxy.ts`；寫 code 前先讀 `node_modules/next/dist/docs/`（見 AGENTS.md）
- **Tailwind CSS v4** + **shadcn/ui**（Radix + Lucide）
- **Supabase**（PostgreSQL 17 + Auth + Storage）— production instance 在**裕民自己的帳號**下
- **xlsx**（標單 parser）、**react-signature-canvas**（簽名）、**react-hook-form + zod**（表單）
- **leaflet + OpenStreetMap**（案件座標 picker，vanilla 動態 import）
- **@react-pdf/renderer**（核定後日誌 PDF）
- **vitest**（`npm run test`）；CI 跑 lint + test（`.github/workflows/ci.yml`）

## 角色（5 種，enum `user_role`）

| role | 主要裝置 | 首頁 | 做什麼 |
|---|---|---|---|
| `field_assistant` 現場人員 | 手機 | /home | 現場回報、打卡、請假；主任請假時被指定為**代理人**就能代寫、送出施工日誌 |
| `site_supervisor` 工地主任 | 手機 | /home | 施工日誌、打卡、現場回報、請假、簽日薪人員的假單 |
| `office_staff` 辦公室助理 | 桌機 | /dashboard | 開案、標單匯入、審核、報表、帳號管理、追加合約 |
| `reviewer` 審閱人（2026-09） | 桌機+手機 | /approvals | **加簽**辦公室審核通過的日誌（跟流程無關、簽名不進 PDF）；日誌／案件唯讀；請假直接給 owner 簽 |
| `owner` 老闆 Phil | 手機+桌機 | /dashboard | 核定簽名、dashboard、報表、帳號管理 |

- 「系統管理員」角色**沒有做**：帳號管理放在 `/accounts`（2026-12-21 從 `/staff` 拆出來），office_staff / owner 皆可操作。
  - **不能透過帳號管理拿到比自己大的權限**（2026-12-07，`lib/staff/manage-rules.ts`）：新增核定人帳號、把人改成核定人或把核定人改掉、
    重設核定人的密碼、停用／啟用核定人 → 只有核定人能做；「可處理薪資」助理的密碼只有核定人或同樣有薪資權限的人能重設。
    改角色時，不適用新角色的個人設定會一併清掉。畫面上對應的按鈕會收起來，真正的防線在 `app/(app)/accounts/actions.ts` 與 `lib/staff/account-active.ts`。
- 「監工」角色（提案 #14/#22）**沒有做**，若業主重提再議。
- **主任跨案件是設計不是漏洞**：裕民 2026-05 拍板主任可看所有案件、對任何案件建日誌
  （daily_logs / cases read-all）。但 signatures bucket 仍隔離（只能讀自己 folder）。

## 簽核流程（三關，每關都要手寫簽名）

```
draft →[主任填表+簽名 fill]→ submitted+audit
     →[辦公室審核 audit]→ submitted+approve
     →[核定人簽名 approve ×1]→ approved（自動產 PDF）
     →[任一關退回]→ rejected →[修正重送]→ 回到 audit

（旁支，不在鏈上）審閱人「加簽」：audit 通過後（核定中或已核定）隨時可簽，
  寫一筆 stage='review' 的 log_approvals，daily_logs 不動、不擋核定、不進 PDF
```

- role ↔ stage 對照集中在 `lib/approvals/stages.ts`（`STAGE_FOR_ROLE`），不要再各檔抄一份。
  主任與審閱人都沒有自己的關卡（fill 的簽名寫在 saveLogAction；加簽走 `endorseLogAction`）。

- **退回後的重送有兩條路**（2026-08 修，業主回報「改完只能存檔、送不出去」）：
  - **主任本人**：`/logs/[id]/edit` 是 classic 模式 → 改完按「送出核定」，要**重新手寫簽名**
    （會再寫一筆 `fill` 的 log_approvals）。同頁的「暫存修改」不會把日誌打回 `draft`，
    狀態維持 `rejected`（以前會降級成 draft，整份從所有人清單消失且不發通知）。
  - **辦公室助理 / 核定人**：post-submission 模式 → 「存檔並重新送出」直接把日誌送回
    `submitted` + `audit`，不需要重簽（與「助理可改簽核中日誌」一致）。同時更新
    `submitted_at`（「本輪」靠 submitted_at 判定），
    並發 `log_resubmitted` LINE 通知。內容沒動也照送 — 按鈕語意就是重送。

- **核定是單簽**（2026-09-09 業主拍板）：一位核定人簽完就 `approved` + 產 PDF。
  2026-07 的「雙簽」構想整套拿掉（第二位核定人始終沒到職，production 從 2026-08-04
  起就是單簽）。`daily_logs.approve_signatures` 欄位留著但程式已不讀寫。
- **審閱人加簽**（2026-09-13 業主定案；09-09 曾做成閘門式「審閱關」，同週改掉）：
  `reviewer` 在日誌通過辦公室審核後（`canEndorseLog`：核定中或已核定）隨時可以加簽，
  `endorseLogAction` 只寫一筆 stage='review' 的 `log_approvals`，**daily_logs 完全不動、
  不擋核定、不發 LINE**；同一輪只能簽一次（退回重送 / 撤回核定後可再簽）。
  **簽名與意見都不進 PDF**（`omitReviewStage()`）；有寫意見才發站內消息。
  審閱人的 `/approvals` 是「加簽」清單（`endorse-list.tsx`：audit 已過、這一輪還沒簽的最近 100 份，
  沒有紅色待辦數字），點進去是同一個簽核頁但只有簽名 + 意見（`ApprovalActions mode="endorse"`）。
  沒有任何開關；`app_settings` 目前是空表。`review` 這個 stage 值 2026-09 前是「主任複核」，
  production 從沒用過。
  ⚠ **UI 文案一律寫「核定人」不寫「老闆」**（2026-08 業主要求，畫面上不點名老闆）。

- 統一走 `approveStageAction` / `rejectStageAction`（role↔stage map 集中驗證）。
- **簽核意見與內容變動會發站內消息**（2026-08-04 業主要求）：任一關「通過**但有填意見**」、
  退回、強制退回、撤回核定、**送出後被修改**（含退回改完重送）→ 寫 `app_messages`，
  收件人是該份日誌的主任 ＋ 前面關卡的經手人（排除操作者本人）；重送再加上全部
  辦公室助理（那份會回到他們的待審核清單）。
  **通過而沒填意見不發、首次送出也不發**（業主原話：「有意見，再有消息就好」；
  首次送出靠導覽列「待審核」紅字就夠了）。
  站內消息不需綁 LINE、不吃官方帳號額度 — 見下方「通知有兩條路」。
- **辦公室助理可全權修改日誌內容**（工項、數量、照片、備註都可以）：
  - `submitted` / `rejected` → 直接編輯（silent post_edit，寫 `daily_log_revisions`）。
    入口有三個：日誌詳情頁右上「編輯」、**審核頁標題右側「直接修改這份」**、
    **待簽列表每張卡片下緣的「直接修改這份」**（後兩個是 2026-08-04 補的 —
    功能一直都在，但助理整天待在 `/approvals`，那裡沒按鈕等於沒有這個功能）
  - `approved` → 不能直接改，先按「撤回核定」（`revokeApprovalAction`）退回 audit 關，
    簽名作廢、PDF 標為過期，改完重走核定。需 migration-2.31 的 RLS policy。
  - 改過的日誌在列表 / 詳情頁 / 待簽核清單掛「經助理修改」標籤，
    編輯軌跡用 `lib/log-diff.ts` 把 snapshot 算成人看得懂的前後對照（原文小字）。
- 卡住的日誌：owner / office_staff 可在逾時後「強制處理」（有 audit trail，含 DELETE trigger）。
- 請假（`/leaves`）另有簽核：直屬主管（日薪人員是工地主任）→ 協理 → 核定人，跟帳號角色無關，見「人事／薪資」節的「請假與特休」。
  正式站在 migration-2.65 之前還是舊的：依申請人 role 自動往上送。
- **請假代理人**（2026-09-27，migration-2.43 已套正式站；Phil：「主任請假就沒人送日誌」）：
  工地主任請假時可指定一位**現場人員**當代理人（`leave_requests.proxy_id`，選填，送出後本人／助理／老闆可改）。
  - **假單送出就生效**（簽核中或已核准都算，不等核准）；退回 / 取消 → 代理失效。
  - 代理人只能填**請假期間那幾天**（台北日期）的日誌；新建只能在請假第一天 ~ 最後一天 + 3 天（補寫），
    已經建的草稿 / 退件之後照樣能改好重送（只看日期）。
  - 代理日誌的 `supervisor_id` = 代理人本人（他填、他簽、退回也是他改），`proxy_for` = 請假的主任；
    畫面、通知、PDF 顯示「王小明（代理 陳主任）」，PDF 表頭「工地主任」寫請假主任並註明代理填寫。
  - 代理人能做：填 / 暫存 / 簽名送出、併現場回報、新增未簽約臨時項、改退件重送、刪自己的草稿。
    不能做：送出後自己改（DB trigger 也擋）、複製日誌、下載 PDF。請假主任看得到代理日誌（唯讀）並收站內消息。
    併現場回報**不開 RLS**（開了會跟「作者可改自己的回報」組合成漏洞），由 `saveLogAction` 驗完代理身分後用 service role 做。
  - 代理權限從假單來，所以 2.43 同時加了**請假單守門 trigger**（`guard_leave_request_write`）：送出後內容不能改、
    狀態只能照簽核流程走、申請人不能自己核准 — 改請假流程時要一起看這個 trigger。
    2.65 起登入者根本不能直接寫假單，全部走資料庫函式；`proxy_id`（代送日誌）跟 `agent_id`（職務代理人）是兩件事。
  - 現場人員平常沒有日誌入口；代理期間打卡／回報頁最上面出現「寫施工日誌」卡，導覽列多「代理日誌」。
  - 規則寫兩處、要一起改：`lib/leave-proxy.ts`（程式）與 DB 的 `is_log_proxy()` / `has_proxy_duty()`（RLS）。
  - 名字一律用 `lib/logs/proxy.ts` 的 `loadProfileNames()`（service role）— **主任 / 現場人員讀不到別人的
    profiles（RLS）**，embed `profiles!…(full_name)` 在他們那邊是空的（請假頁申請人「—」就是這樣來的，同批修掉）。

## 功能地圖（route → 用途）

| Route | 功能 |
|---|---|
| `/cases` `/cases/new` `/cases/[id]` | 案件 CRUD、標單 .xlsx 匯入 preview、工項樹 + 累計進度、合約外/未簽約區塊、出勤時間軸、座標 picker；有財務系統權限的人最下面多一塊「付款給廠商」（只在測試站，見 FINANCE.md） |
| `/logs` `/logs/new` `/logs/[id]` | 施工日誌（工項勾選、percent/absolute 數量、出工＋點工人數、照片+說明、天氣 chips、localStorage 草稿（依帳號分開，`lib/form-draft.ts`）、**「本日無施工」一鍵送單**：旗標在 `manpower.no_work`，零工項照走完整簽核） |
| `/approvals` | role-aware 待辦（同 URL：助理看 audit、核定人看 approve、審閱人看「加簽」清單） |
| `/field-reports` | 現場回報（field_assistant 為主；離線 IndexedDB 佇列） |
| `/attendance` | GPS 打卡（2026-12-23 改版：一顆依狀態變化的主按鈕、到下一個工地、下班先回報、離線補送記按下去的時間）。見下方「打卡」節。**可以整個關掉**（2026-12-21，`/admin/settings` 的「功能開關」，存 `app_settings` 的 `attendance.punch`，讀取用 `lib/attendance/settings.ts` 的 `loadPunchEnabled()`，沒設定＝開）：關掉後這頁只剩班表與排休、改叫「我的班表」，儀表板未打卡卡片、今日打卡、工時對帳、補登都收起來，舊紀錄照樣查得到。**新增跟打卡有關的畫面時要看這個開關** |
| `/leaves` `/leaves/new` `/leaves/[id]` | **請假**：我的（特休、補休剩多少＋我的假單＋待我簽核）／全部假單／特休餘額；先點假別再填；一張單看得到給不給薪、上限、簽核進度，核准後在同一張記扣薪、登記復職、撤銷。工地主任可指定現場人員代送施工日誌 |
| `/messages` | 消息中心（簽核意見 / 退回原因 / 撤回核定；header 鈴鐺紅點進來）|
| `/dashboard` | owner / office_staff 紅黃綠健康卡片 |
| `/dashboard/reminders` | **提醒天數**（2026-12，只有 owner，從儀表板最下面進）：待核定／退回／停滯／到期／先不理的天數、落後門檻、強制退回與刪除的天數。存 `app_settings` 的 `alerts.thresholds`，schema 與預設在 `lib/alerts/settings.ts`；**新的提醒天數加在那裡，不要寫死** |
| `/my-cases` | field_assistant / supervisor 的個人案件視角 |
| `/reports/*` | 出勤、簽核延遲、未簽約、工項、案件總覽等報表 + xlsx 匯出 |
| `/accounts` `/accounts/[id]` | **帳號管理**（系統，office_staff / owner，系統管理者唯讀）：新增帳號、角色、改密碼、LINE 通知、停用、連到哪位員工；「權限」進到某個人的權限（核定人＋系統管理者）。老闆編輯助理時可勾「可處理薪資」。舊網址 `/admin`、`/admin/people/[id]` 轉到這裡（`next.config.ts`） |
| `/accounts/bulk` | **一次建多人**（2026-12-23，office_staff / owner）：貼上名單或逐列填，一次建好幾個帳號並連到員工名冊。見「員工與帳號」節 |
| `/staff/places` | **打卡地點**（2026-12-23，office_staff / owner）：辦公室、倉庫這種不是案件的地方。見「打卡」節 |
| `/staff` | **人員管理**（人事，office_staff / owner）：全部員工，**不管有沒有登入帳號**；職務、公司、到職／離職、連到哪個帳號。見下方「員工與帳號」節。**薪制（月薪／日薪＋生效日）只在這裡設定**：有薪資權限的人多一欄「薪制」，按「設定／調整」（`components/payroll/pay-modal.tsx`）；`?show=no-pay` 只看還沒設定的人 |
| `/payroll/settings` `/payroll/holidays` | 薪資規則、假日行事曆（2026-09 Phase A，office_staff / owner）；每個人的薪制在 `/staff`。`/payroll` 本身沒有畫面（2026-12-21），看得到金額的人轉到月結、其他人轉到薪資規則。見下方「人事／薪資」節 |
| `/schedule` `/schedule/templates` | 排班（Phase B）：週曆格子（點格子排、快速排班、複製上週）、班別範本。office_staff / owner 編輯，site_supervisor 唯讀；工人在 `/attendance` 看「本週班表」卡 |
| `/day-check` | **出工核對**（2027-01，只在測試站）：主管每天看打卡與回報，按確認寫進出勤登記；補打卡申請、該來沒來與沒排班來上班的提醒、回報合不合格、各案場工數 |
| `/payroll/attendance` | **出勤登記**（D1，office_staff / owner）：會計每天點名（全天／半天／沒來、工地、加班、備註）＋整月總表；月結只看這張表。施工日誌／現場回報／打卡的線索打開就先帶好，**按儲存才算數**（2026-12-23） |
| `/payroll/items` | **加減項與勞健保**（D2，要薪資權限）：每人一張卡 — 每月固定項目、當月單筆、勞健保自付額，右上角是「本薪以外」合計；項目目錄與勞健保投保級距都在這頁設定 |
| `/payroll/slips` | **每月薪資總表**（2027-01-01，`payroll.money` 或 `payroll.totals`）：那個月每個人一列、日薪／月薪小計、各公司合計（手機只列本薪與實領）；點名字（`?user=`）看薪資單、列印。薪資單跟員工在 `/payslip` 看到的是同一個元件。鎖定的月份讀快照，還沒鎖的用現在的資料試算並標「預覽」（員工看不到） |
| `/me` | **我的資料**（2026-12-23）：本月打卡紀錄、薪資單入口、請假。現場人員、工地主任、辦公室助理有入口；頁面只查自己的 |
| `/certs` `/certs/handbook` `/certs/handbook/edit` `/certs/[id]/agreement` | **證照與守則**（2027-01-01，只在測試站）：上傳證照、到期提醒、公司送訓與訓練服務約定書、員工守則線上簽認。見下方「證照、進修與員工守則」 |
| `/onboarding` `/onboarding/[id]` `/onboarding/people/[id]` `/onboarding/docs/[kind]` `/join/[token]` | **報到與員工資料**（2027-01-01，只在測試站）：產生報到連結 → 新人用手機填資料、簽文件 → 協理審核、核薪 → 核定人核定 → 會計確認到職；員工基本資料、報到文件的編輯。`/join/…` 不用登入，只看得到自己那一頁。見下方「線上報到與員工基本資料」 |
| `/me/profile` `/me/papers/[kind]` | 本人的基本資料（改了要會計確認）、報到時簽過的文件（2027-01-01，只在測試站） |
| `/day-check/first-aid` | **急救資料**（2027-01-01，只在測試站）：血型、疾病、緊急聯絡人；工地主任、會計、核定人看得到，看誰的都留紀錄 |
| `/payslip` | **我的薪資單**（D4，2026-12-17）：員工看自己每個月的薪資明細（日薪人員是一欄的薪水條、月薪人員是應發／應扣兩欄，都有可展開的出勤明細）。只看得到自己的、只看得到會計已鎖定的月份；鎖定時系統發站內消息。見「人事／薪資」節 |
| `/payroll/close` | **月結**（D3，要薪資權限）：一個月每人實領多少 — 上面是合計與「本薪＋加班費＋加項−扣項−勞健保」，下面每人一列、點開看算式；確認鎖定後存成快照、出勤與當月單筆不能再改，可重新開啟；Excel 下載 |
| `/reports/work-hours` | 工時對帳（Phase C，office_staff / owner）：打卡配對成工作段 → 正常／分段加班／假日時數、遲到早退缺勤、請假時數、異常清單（連到補登）、Excel。只有時數沒金額 |
| `/roadmap` | **預計時程**（2026-12，給 Phil）：選單沒有連結、只有 owner 看得到（其他人 404）。地基時程、Phil 排功能先後並存檔（`app_settings` 的 `roadmap.ranking`，service role 寫入）、照排序推估預計月份、已完成的工作。內容在 `app/(app)/roadmap/content.ts`，**頁面不顯示時數**；repo 公開，不放金額與內部細節 |
| `/ask` `/api/ask` | **AI 問答**（2026-12-13；2026-12-31 起正式站也有，還沒設定金鑰所以不能問）：用講的問資料庫，也能叫它準備確認卡（按了才執行）。只開給核定人。見下方「AI 問答」節 |
| `/admin/roles` `/admin/activity` `/admin/settings` `/admin/records` | **管理員後台**（2026-12-21，核定人＋系統管理者）：角色權限、網站動態、設定、紀錄，直接排在選單「系統」的第二排。見下方「管理員後台」節。打卡地點在人事的 `/staff/places` |
| `/system/timeline` `/system/timeline/[id]` `/system/feedback` | **使用足跡／問題回報**（2026-12，只有系統管理者）：誰用過、最後停在哪、被擋住幾次；點進去看某個人一步一步做了什麼；測試站「回報問題」送來的內容。見下方「系統監控」節 |
| `/account` | 個人設定（改密碼、LINE 通知綁定） |
| `/home` | **全部功能**（2026-12-08；2026-12-13 起正式站也有）：功能清單畫成一張張卡片，依分區排；每個人只看到自己能用的，沒開通的收在最下面（鎖頭、不能點）。入口：桌機頂部列右邊的九宮格圖示、手機底部導覽列最後一格「全部」。**現場人員、工地主任登入後的首頁就是這一頁**，畫成大圖示（2026-12-23，見「大圖示首頁」）；其他角色仍是卡片目錄。見「功能清單、權限、站內連結」節 |
| `/finance` | **財務系統**（2026-12-13，第 1 步，**只在測試站**）：Phil 自己做的財務系統原樣接進來 — 我們的頁面裡嵌他的畫面，資料存裕民的資料庫、用裕民的帳號與權限。2026-12-21 起 13 頁分四組放在左側選單、顏色是裕民配色（他的檔案沒改，送出時才加）；案場清單＝案件總覽、員工名單＝人員管理、個案成本的工數＝出勤登記（`lib/finance/site-link.ts`，讀的時候併、寫的時候拿掉）；反方向：案件頁顯示這個案件付給廠商的合計（`lib/finance/claims-summary.ts`，算法照他的程式，他改了要跟著改）。核定人預設有，其他人個人開通；沒有權限的人是 404。**沒連測試站資料庫的環境整個功能不存在**（`lib/finance/enabled.ts`；正式站要開設 `FINANCE_ENABLED=1`）。見 [`docs/FINANCE.md`](FINANCE.md) |
| `/api/finance/*` | 財務系統的後端：送出 Phil 的程式檔、讀寫資料、附件。每一支都先驗 `mod.finance`。不進使用足跡 |
| `/bid` | **投標估價**（2026-12-21，第 1 步，**只在測試站**）：Phil 的投標估價系統接進來 — 上傳標單 → 拆包詢價 → 填成本 → 加成報價 → 議價定案 → 簽約交棒。核定人預設有，其他人個人開通；沒有權限的人是 404。環境開關 `lib/bid/enabled.ts`（正式站要 `BID_ENABLED=1`）。後端 `/api/bid/*` 每一支都先驗 `mod.bid`，不進使用足跡。見 [`docs/BID.md`](BID.md) |
| （每一頁最下面的版號） | **版次紀錄**（2026-12-21）：點開是視窗，列出每一版調整了什麼；依角色篩選，沒開放給他的功能不會出現；核定人每一段都看得到，包含「後端：…」。內容在 `lib/changelog/notes.ts`。測試站分兩個分頁：「測試站」照日期（`TEST_DAYS`，後來上正式站的標「已上正式站」）、「正式站」照版次（`VERSIONS`）。看過的記號存瀏覽器（依帳號），沒看過顯示「有更新」 |
| `/api/cron/*` | Vercel cron 入口（見下方「排程」節） |
| `/api/line/webhook` | LINE 官方帳號 webhook（綁定碼、解除綁定；詳見 [`docs/LINE.md`](LINE.md)） |

登入方式：**帳號（username）+ 密碼**，不是 email（server 端 username→email 映射）。

## 功能清單、權限、站內連結（2026-12-07，模組化地基）

> 這一節是「之後每個新功能都要照著做」的地基。why 在 decisions.md 2026-12-07「模組化地基」與 2026-12-31「權限：一個角色＋每項功能的開關」。

**三個檔案，各管一件事：**

| 檔案 | 管什麼 | 誰在用 |
|---|---|---|
| `lib/modules.ts` | **功能清單**：每個功能的 key、名稱、圖示、入口網址、一句話說明、區域、預設哪些角色有、底下有哪些頁、有哪些具名的操作（例：`payroll.money` 看薪資金額） | 導覽列、首頁導向、權限預設、資料庫的角色預設、監控頁的中文名稱檢查 |
| `lib/perms/` | **有效權限** = 角色預設 ∪ 個人開通 − 個人關閉（關閉優先），再加上系統管理者名單帶來的 | layout、薪資頁、之後所有要問「這個人能不能」的地方 |
| `lib/links.ts` | **站內連結**：某份日誌、某個案件、某張假單、某個月的月結…的網址只在這裡組 | 通知、清單、報表、redirect、revalidatePath |

**權限 key 兩種**：`mod.<功能 key>`（進不進得去這個功能）與 `<功能>.<操作>`（功能裡的某個動作，例 `payroll.money`）。
全部列在 `PERMS`；角色預設是 `roleDefaultPerms(role)`。

**怎麼問權限（伺服器端）**：
```ts
const perms = await getPerms(actor);                 // Set<string>，同一個 request 只查一次
if (await hasPerm(actor, "payroll.money")) { … }
const actor = await requirePerm("payroll.money");    // 沒有就 throw，訊息可直接回給 client
```
資料庫端是 `has_perm(uid, key)`（SECURITY DEFINER；登入者只能問自己的，service role 可以問任何人）。
RLS 裡寫成 `(select public.has_perm((select auth.uid()), 'key'))`，一次查詢只算一次。

**頁面開頭用 `requirePage("/路徑")`**（`lib/perms/page.ts`）：沒登入 → `/login`；沒有權限 → `/home?no=<權限 key>`，那一頁會寫是哪個功能沒有開給他。
回傳的 `opens("/別的路徑")` 用來決定連結要不要出現。**不要再在頁面裡比對角色決定進不進得去。**

**資料表（migration-2.48）**：`role_perm_defaults`（角色預設，**內容由 `lib/modules.ts` 產生**，測試逐列比對 migration 檔與程式）、
`user_perm_overrides`（個人開通／關閉，一人一個 key 最多一列）。兩張都開 RLS、沒有寫入 policy，
只有 `lib/perms/admin.ts` 的 `setPermOverride()` 用 service role 寫；讀取只開放本人與核定人。

**每個人一個角色，每項功能可以單獨打開或關掉**（2026-12-31，migration-2.59，**只在測試站**）：
- 角色帶出預設；`/accounts/[id]` 列出全部功能，每一項一個開關，切了立刻生效。只有核定人能切，不能切自己的。
- 清單上標 `wired` 的功能，頁面、server action、資料庫寫入規則三層都問同一個權限。改了一層要一起改另外兩層。
- **只能關、不能另外打開**（`grant.to` 是空的）：寫施工日誌、簽核、帳號管理、我的案場 — 簽名要看得出是哪個身分簽的，要給就改角色。
- **沒有開關**：請假、消息、我的帳號、我的資料（每個人都有）；管理員後台（跟著角色）、系統監控（只認 `SYSTEM_ADMIN_USERNAMES`，資料庫裡寫了也不算）。
- 換角色時，個人設定裡「新角色本來就有的開通」「新角色本來就沒有的關閉」會一併清掉（`lib/perms/plan.ts`、`resetGrantsAfterRoleChange()`）。
- 規則在 `lib/perms/rules.ts` 的 `checkOverrideChange()`，畫面和寫入都問它；寫入走 `setAccess()`，改動留在操作紀錄。
- ⚠ 關掉一項功能 = 進不去那些頁、做不了那些操作。案件、日誌、現場回報、打卡紀錄的**讀取**在資料庫這一層仍是登入者都讀得到（別的頁面要用到案名、工項）；
  薪資金額、員工名冊、出勤登記、操作紀錄的讀取有擋。

**「可處理薪資」**：`profiles.can_manage_payroll` 欄位留著給還沒套 2.48 的環境，trigger（`trg_profiles_payroll_perm`）只在欄位真的有變時才同步成 `payroll.money` 的個人設定。

**migration-2.48 還沒套的環境**（正式站 2026-12-13 已套；新建的環境才會遇到）：`getPerms()` 讀不到表 → 退回「角色預設＋`can_manage_payroll`」，
跟以前完全一樣，畫面不報錯。

**清單上的 `roles` 與 `alsoOpenTo`**：`roles` = 角色預設；`alsoOpenTo` = 沒有這個權限、頁面仍放行的角色（現場人員看自己代理寫的日誌）。
頁面還有 `onlyRoles`（核定人不能送假單）與 `orPerms`（有其中一個權限也進得去）。全部合起來 = `pageOpens()`，`requirePage()` 與卡片、導覽列都用它。
辦公室助理 2026-12-31 起預設有「打卡」。

**導覽列**（`lib/nav.ts`，2026-12-10 改版；2026-12-13 起正式站也是這一套）：**全公司一套排法**，不再每個角色一份。
- `ZONE_PAGES` 寫每一區有哪些頁、固定順序 — 現場（打卡、日誌、現場回報、我的案場）／工務（儀表板、簽核、案件總覽、我簽過的、報表）／
  人事（2026-12-21 起分組：**出勤**＝出勤登記、請假、排班 → **每月薪資**＝加減項與勞健保 › 月結 › 薪資單 → **人員與設定**＝人員管理、薪資規則、假日行事曆；員工自己的「我的薪資單」排最後）／財務（財務系統，2026-12-13 加，目前只有核定人）／系統（帳號管理：核定人與助理；角色權限、網站動態、設定、紀錄：核定人與系統管理者；系統監控：只有系統管理者）。每一格指向清單裡的一頁，**沒有那一頁的權限就不出現**；
  一區一頁都沒有，那一區也不出現。角色只影響名稱（待核定／待審核／加簽、我的回報、代理日誌）與紅色數字給誰看。
  清單裡新增的功能就算沒排進 `ZONE_PAGES`，也會自動接在它那一區（清單的 `zone`）最後。
- `buildNav()` 回 `{ zones, flat, mobileTabs }`。看得到的頁 ≤ `FLAT_MAX`（6，超過就會跟右邊圖示重疊）→ `flat`，桌機排成一排、區與區之間一條細線
  （審閱人、現場人員）；超過 → **桌機兩層**：深藍那一排是區（點了到那一區的第一頁，紅色數字是那一區的合計），
  下面白色那一排是「現在這一區」的頁（`components/desktop-nav.tsx` 的 `DesktopNav`＋`ZoneSubNav`）。
- 現在在哪一區、哪一頁：`lib/nav-locate.ts` 的 `locate()` 拿網址跟導覽列上所有頁比「最長的開頭」
  （`/approvals/history` 算「我簽過的」不算「簽核」；`/payroll/attendance` 算「出勤登記」不算「薪資」）。
  `/home`、`/account`、`/messages` 不屬於任何一區 → 沒有第二排、上面也沒有哪一區亮著。
- **手機底部**（`MOBILE_TABS`）：每個角色最常用的 4 格＋最後一格「全部」→ `/home`。現場人員與工地主任（2026-12-23）第一格是「首頁」→ `/home`，
  沒有「全部」：現場人員 首頁／打卡／（代理期間）日誌／回報／案場，主任 首頁（帶請假待簽數字）／打卡／日誌／回報。
  其餘的頁都從「全部」進去。格子上可以帶紅色數字（待核定／待審核、請假待簽）。
- 「請假」在清單上的 `zone` 從「個人」改成「人事」（Evelyn 2026-12-10），所以「全部功能」頁的請假卡片也排在人事那一組。
- **AI 問答獨立一格**（Evelyn 2026-12-16：「以後 Phil 會很常用」，不收在工務底下）：清單上自己一個分區 `ai`（全名「AI 助理」），
  排在所有分區最前面。`STANDALONE_ZONES` 裡的分區桌機上層直接是那一頁的連結（帶亮紅銅星星圖示、後面一條細線），沒有第二排；
  手機底部核定人在「待核定」後面多一格「AI 問答」（有 `mod.ask` 才出現，那時是 5 格＋全部）。「全部功能」頁也是第一組。
- **左側選單**（2026-12-21，`components/side-menu.tsx`；Evelyn 從三個設計裡選的 A 案）：頁多、要分組的分區（人事、財務）不畫第二排，
  改在左邊列出全部的組與頁。可以收起來，記在 cookie `ym-side-menu`（伺服器端先讀，開頁不會跳一下）。
  手機沒有左欄：頁面標題上面一行「人事 出勤 ▾」，點了從底部滑出同一份選單，超過 10 頁排兩欄。
  哪些分區有：`lib/nav-locate.ts` 的 `hasSideMenu()` — 這一區的頁有分組，或那一頁在 `PAGES_WITH_TABS`（目前是 `/finance`）。
  - 人事的組寫在 `ZONE_PAGES` 的 `group`。有名字的組不到兩組的人（工地主任、現場人員、審閱人）不分組，照舊是第二排。
  - 財務的頁在他的 iframe 裡：`finance-frame.tsx` 用 `setPageTabs()`（`components/page-tabs.tsx`）登記，分組在 `lib/finance/nav-groups.ts`。
  - 內容區因此少了約 200px：新的表格在 768 與 1024 寬都要看過，放不下就收欄位或改卡片。
- 還沒收進來的：報表頁面裡自己的那一排分頁（等於第三層）維持原樣。

`lib/__tests__/fixtures/nav-baseline.json` 是 48 種組合（角色 × 代理 × 薪資權限 × 系統管理者…）的基準，`nav.test.ts` 逐一比對 —
**基準檔只有在刻意改導覽列時才重產**（`WRITE_NAV_BASELINE=1`），並在 commit 訊息寫明改了什麼。

**「全部功能」頁（`/home`，2026-12-08）**：模組化第一個看得到的東西，2027-01 改版的首頁會從它長出來。
- 卡片由 `lib/module-cards.ts` 的 `buildModuleCards()` 算（純函式，有測試）：一個功能一張，可以用的依清單的 `zone` 分組，
  沒開通的另外一組。卡片的名稱、說明、圖示、入口、子頁全部來自清單 — **在清單加一個功能，這一頁自動多一張卡片**。
- 卡片上出現的連結一定點得進去：跟頁面用同一條 `pageOpens()`。
- **人事照左側選單的分組與順序排**（2026-12-21）：`arrange()` 讀 `ZONE_PAGES` 的 `group`，兩邊同一份。
  薪資的入口只負責轉址，清單標 `cardPerPage` → 底下每一頁各一張卡片（說明與圖示寫在那一頁的 `desc`／`icon`）。
- 沒有的功能：顯示鎖頭「未開通」— 這個角色本來有、被關掉的，以及可以另外開給這個角色的。不顯示：只給系統管理者的（`systemAdmin: "only"`）、
  選單上不公開的（`nav: false`，預計時程）、清單寫了 `lockedFor` 又不是那幾個角色的（財務、投標估價只有助理看得到上鎖的卡片）。
- 沒有某個功能、但有它底下的一頁（工地主任沒有「簽核」但有「我簽過的」）→ 卡片就是那一頁。
- 現場人員當請假代理人的期間，「施工日誌」從上鎖變成可以用（跟導覽列的「代理日誌」同一個條件）。
- **這一頁不多查資料庫**：權限與代理是 layout 同一個 request 的 cache；卡片上的待辦數字（待審核／待核定、請假待簽、未讀消息）
  是 layout 本來就算的那三個，經 `<NavCountsProvider>`（`components/nav-counts.tsx`）傳下來，頁面用 `<NavCountBadge>` 顯示。
  其他頁面要顯示同一個數字也用這個，不要再查一次。
- 卡片元件 `components/module-card.tsx` 不帶資料、不查權限；未開通的卡片留了 `action` 位置給之後的「申請開通」按鈕。
- **每張卡片一樣大**（2026-12-09；手機單欄除外 — 說明最多兩行、高度照內容，免得整頁很長）：標題列、說明（三行）、最下面那一排都是固定高度，內容多寡不會把卡片撐高；未開通的卡片另一個固定尺寸。
  所以卡片上的小連結**最多兩個**（`MAX_CARD_LINKS`），其餘畫成「＋N」、從功能的主頁進去；要個人開通才有的頁（薪資金額那兩頁）排前面。
  小連結上的字最後面如果重複功能名稱會拿掉（「報表」卡片裡的「工項累計報表」→「工項累計」）。清單新增功能時說明請控制在三行內（約 60 個字）。
- 卡片圓角 16px（全站其他地方還是 `rounded-md`）；圖示是淺紅銅底（`copper-soft`）＋亮紅銅（`copper`）；
  選到的時候（滑鼠移上去、鍵盤選到、手指按住）邊框變亮紅銅（`copper`）、微微浮起、圖示變亮紅銅底反白、箭頭往右。標題上方的短線也是亮紅銅。
  圖示對照在 `lib/module-icons.ts`（清單用了新圖示要加一行，有測試擋）。
- `/home` **不在功能清單裡**（它是清單的目錄，不是一個功能）：登入的人都看得到、沒有自己的權限 key、不用動 `role_perm_defaults`。
  網址與名稱是 `lib/modules.ts` 的 `ALL_MODULES_PATH`／`ALL_MODULES_TITLE`。
- 入口（2026-12-10 改）：桌機／平板是頂部列右邊、鈴鐺旁的九宮格圖示鈕（`components/all-modules-button.tsx`，md 以上才顯示）；
  手機是底部導覽列最後一格「全部」。
- `live-access.test.ts` 會用九個假帳號實際開這一頁，比對畫出來的卡片與 `buildModuleCards()`，並把卡片上每個連結點一遍。

**大圖示首頁**（2026-12-23，`app/(app)/home/tile-home.tsx`、`punch-tile.tsx`、`lib/home-tiles.ts`）：現場人員、工地主任的 `/home`。
- 打卡一格佔滿一排、寫今天的狀態；其他大圖示兩格一排；沒放成大圖示的功能（請假、案場…）在下方小清單。沒開通的不顯示。
- 要加大圖示：在 `lib/home-tiles.ts` 的 `TILES` 加功能的 key（第二批的收據、材料簽收單就是這樣加），格數單雙會自己排。
- 比卡片目錄多一次查詢（自己最近的打卡），主任再多一次（自己今天的與被退回的日誌）。
- 打卡功能關掉時沒有打卡那一格的狀態，代理人期間最上面一樣有「寫施工日誌」卡。
- 辦公室、核定人、審閱人的首頁還沒換（第二批）。

**新增功能或頁面時**：
1. `lib/modules.ts` 加一筆（或在既有功能的 `pages` 加一頁）；`lib/monitor/labels.ts` 加中文名稱 — 兩邊都有測試會擋。
2. 角色預設有變 → 新的 migration 重寫 `role_perm_defaults`（照 2.48 的標記區塊寫，測試只比對**最新一份** migration）。
3. 導覽列 → 功能的 `zone` 是現場／工務／人事就會自動出現在那一區最後；要指定順序或角色專用的名稱，在 `lib/nav.ts` 的 `ZONE_PAGES` 加一格；要上手機底部改 `MOBILE_TABS`。重產基準檔。
4. 連到「某一筆東西」的網址 → 用 `links.xxx()`；`links.test.ts` 會擋手拼的 /logs/${id} 這類樣板字串。新種類的連結先加進 `lib/links.ts`。

**還沒收進 `lib/links.ts` 的**（只有一處在用，或是整串查詢參數）：各清單頁自己組的篩選網址
（`/logs?…`、`/field-reports?…`、`/reports/audit?…`、`/reports/logins?…`、`/reports/attendance?…`）、
`/logs?scope=…`、問題回報跳到使用足跡的那一條（`links.timeline()` 後面接查詢參數）、沒有參數的固定網址
（`"/approvals"`、`"/logs"`、`"/leaves"` 這些直接寫字串，來源是功能清單的 `path`）。

## AI 問答（2026-12-13 第一版，migration-2.51；2026-12-31 上正式站，還沒設定金鑰）

> 設計全文在 `docs/AI-ASSISTANT-DESIGN.md`（本機草稿，未進 repo）的 A1。這裡只寫「現在的系統」。

- **誰能用**：**只有核定人**（2026-12-18 Evelyn：「目前只能讓老闆身分用」；原本系統管理者名單也可以，已拿掉）。功能清單 `ask`（`mod.ask`）只給 owner，
  頁面、`/api/ask`、👍👎 另外用 `lib/ask/access.ts` 的 `canUseAsk()` 擋角色 — 就算有人被手動開了 `mod.ask`，不是核定人一樣進不去。其他角色在「全部功能」頁看到上鎖的卡片，打網址 404。
- **入口**：導覽列最前面獨立一格「AI 問答」（2026-12-16 從「工務」拉出來，見上方「導覽列」）；手機底部核定人第三格。
- **怎麼運作**：`/ask` 聊天畫面 → `POST /api/ask`（NDJSON 串流）→ `lib/ask/run.ts` 的工具迴圈（Anthropic Messages API，`claude-opus-5-5`，effort medium，最多 10 輪查詢）。
  查詢工具三個（`lib/ask/tools.ts`）：`query_rows`（查列）、`aggregate`（分組統計，最多掃 20,000 列）、`case_progress`（案件累計進度，用跟案件頁同一個 `computeCaseProgress`）。
- **AI 自己不寫資料、看不到的就問不到**：工具一律用**提問者本人的 Supabase client** 跑，RLS 照常生效；
  白名單 `lib/ask/catalog.ts` 是第二道防線 — 只開放 11 張表、每張表列出可用欄位（薪資表、簽名圖、照片、GPS、請假原因、電話都不在裡面）。
  白名單同時是給 AI 看的資料目錄（`catalogText()`）；新增表或欄位時兩件事一起改。輸入一律 zod 驗證（`lib/ask/query.ts`）。
- **紀錄**：每一題寫一列 `ask_turns`（service role；本人可讀自己的），永不刪除。回答裡的連結只接受站內路徑（`lib/ask/markdown.ts`）。
- **花費守門**（`lib/ask/store.ts`）：每月預算 `app_settings.ask.budget`（預設 US$30、每月 1 號重算），超過就暫停到下個週期；
  同一個人同時只能跑一題；同一串最多 8 題（只帶前 6 題的文字當歷史）。花費照 Opus 5.5 定價估算（輸入 $4／輸出 $20／快取讀 $0.20 每百萬 token），
  畫面顯示「本月已用 / 預算」。Anthropic Console 另設同樣上限當第二道保險。
- **要有金鑰才會動**：伺服器環境變數 `ANTHROPIC_API_KEY`（Vercel Preview＝測試站、Production＝正式站分開設）。沒設時頁面顯示提示、不呼叫 API。
- **附標單開新案**（2026-12-13 同日加，`lib/ask/tender-attachment.ts`）：輸入框左邊「標單」鈕（只有辦公室助理／核定人看得到）→
  瀏覽器用開新案頁同一支 `lib/tender-parser` 解析（不花 AI 的錢）→ 只把**摘要**（表頭、最多 60 個章節、前 30 項、總價）送給 AI，
  伺服器用 `TenderSummarySchema` 再驗一次大小與格式 → AI 先查有沒有同名舊案，再用第四個工具 `propose_new_case` 放一張「建立案件」確認卡。
  **AI 不寫任何資料**：卡片是使用者自己看、自己改（公司一定要自己選）、自己按，按下去走開新案頁同一支 `createCaseAction`（同一套權限、自動編號、工項整份匯入），
  工項來自瀏覽器手上的解析結果，不經過 AI。同一份標單建過一次後，所有確認卡都變成「已建立＋連結」，不會重複建。
  `ask_turns.question` 前面會記 `［附檔：檔名］`。沒有新的 migration。
- **叫 AI 做事＝確認卡**（2026-12-18 第一批，`lib/ask/action-cards.ts`＋畫面 `app/(app)/ask/action-cards.tsx`）：九個工具，都**只放卡片、不寫資料** —
  退回日誌（要原因）、核准／退回假單、改案件資料、改案件狀態（結案附檢查清單）、新增合約外／未簽約項目、未簽約標記已簽約、建立追加合約、
  下載（工項表、案件月報、跨案總表、已核定日誌 PDF 打包）、整理批簽。
  - 放卡片前用**提問者本人的 client** 預先檢查（關卡對不對、假單輪不輪到他、項目是不是未簽約／有單價／同一案）— 只為了不放出按了一定失敗的卡片，不是防線。
  - 卡片上的欄位可以改，按下去呼叫**原本那一支 server action**（`rejectStageAction`、`approveLeaveAction`、`setCaseStatusAction`、`createExtraContractAction`…），
    權限、trigger、通知、操作紀錄全部照舊。改案件用新的 `patchCaseAction`（只改給的欄位、不 redirect；`updateCaseAction` 會跳頁，不能在對話裡用）。
  - **簽名不交給 AI**：「整理批簽」只把批簽頁開好並預先勾選（`links.approvalsPreselect()` → `/approvals?select=id,id`，最多 100 份、只認 uuid、只勾清單裡有的），
    簽名還是本人在那頁簽。提示詞要 AI 先排除有疑慮的（經助理修改、本日無施工、備註寫到問題、累計超過 100%）並說明排除了哪些。
  - **不交給 AI 的**：刪除、密碼與帳號、權限、薪資與勞健保、打卡、施工日誌內容的修改、簽名。
  - 工具清單對每個角色都一樣（快取前綴不變），權限在預先檢查裡擋。卡片型別放 `lib/ask/action-card-types.ts`（給瀏覽器用的小檔）。
  - 卡片按過就變「已完成＋連結」；重新整理頁面卡片就不見（要再做請再問一次）。
- **沒做的**（之後）：系統管理者看全部人的問答紀錄頁、LINE 上問、語音、第二批確認卡（核定人蓋圖章核定、排班、出勤登記等，見設計稿 §14）；附檔目前只收 Excel 標單（PDF／照片沒做）。

## 打卡（2026-12-23 改版，migration-2.55）

- **規則都在 `lib/attendance/punch.ts`**（純函式，有測試）：現在的狀態 `punchState()`、按鈕 `punchActions()`、
  換工地 `isSiteChange()`、補送 `isLateSync()`。首頁的打卡圖示、打卡頁、我的資料、伺服器共用。
- **到下一個工地 = 只打一張新的上班卡**：同一天、換了地方，前一段就算到那個時間；工時配對（`lib/payroll/work-hours.ts`）用同一條規則，不當成漏打下班。
- **時間**：`attendance_events.created_at` = **按下去的時間**（所有報表、計算都看它），`received_at` = 系統收到的時間。
  差 5 分鐘以上標「離線補送」。未來、7 天前的由伺服器與資料庫 trigger（`guard_attendance_event`）兩層擋；更早的請辦公室補登。
- **重送不重複**：手機產生 `client_event_id`（打卡）、`client_id`（回報），資料庫唯一索引擋第二筆，伺服器當作成功回。
- **收工才回報**（2026-12-27 Phil，取代 12-23 的「每離開一個工地先回報」）：換工地不問；打下班卡時把那一班去過、還沒回報的工地**一個一個**問完，
  第一個連下班卡一起送，順序固定「回報存進手機 → 打卡 → 送回報」，任何一步失敗都不影響卡。寫到一半關掉，再打開會接回同一張（時間仍是第一次按的）；
  卡打好之後才關掉的，沒回報的工地列在「今天的紀錄」可以補。不在案件上（固定地點、不在工地）不問回報。
- **下班卡一天只能打一次**（2026-12-27 Phil）：打了當天就不能再打任何卡（`punchState().done`，畫面收起按鈕、`clockAction` 也擋）；
  真的又回來上班由本人按「申請補打卡」（原因「收工後又回來」），主管核准後就能再打下班。早上下班的夜班不算。上班不到 7 小時就按下班會再問一次。
- **回報要有說明**（2026-12-28 Phil）：只有照片不能送、也不算回報。更新前就存在手機裡的只有照片的回報照收，但不算合格。
- **哪個工地哪天回報了沒**：`lib/attendance/site-report.ts`（`reportedBy()`、`siteDays()`，純函式有測試）— 本人那天那一案有現場回報，
  或本人寫的那一天那一案施工日誌已送出（草稿不算）。過夜的班算在上班那天，那一班去過的每個工地都是。主任的日誌寫好了就不問、直接打卡；還沒寫就先給「寫施工日誌」、下面才是簡單回報。
  下班後，打卡頁「今天的紀錄」列出還沒回報的工地，可以補。回報的 `created_at` 也是寫的當下（離線補送不會算到隔天）。
- **定位**：沒允許定位 → 不能打，畫面教怎麼打開；允許了但抓不到（室內）→ 可以打，標「沒有定位」。
- **範圍外能不能打**（`lib/attendance/range.ts`）：`app_settings` 的 `attendance.punch.range_only`，在「系統 → 設定」切換，**預設關**（打得進去、標「超出範圍」）。
  打開後超出範圍、沒有定位、沒選工地都擋在 `clockAction`；定位誤差最多讓 100 公尺，工地還沒標座標的照收。離線補送的卡、主管核准的補打卡不擋。
- **打卡地點**（辦公室、倉庫）：`app_settings` 的 `attendance.places`（`lib/attendance/places.ts`），辦公室助理與核定人在「人事 → 打卡地點」（`/staff/places`）加；
  名稱、地址、位置、範圍。**只停用不刪除**，停用的打卡時選不到、舊紀錄照樣看得懂。系統不預先放任何地點，**地址與座標不寫進程式或 repo**。
  打卡時把當下的名字存進 `place_name`，之後改名不影響舊紀錄。沒設就是「不在任何工地」＋打字說明。
- `attendance_events` 只增不改沒有變；漏打由本人「申請補打卡」、主管核准後補一張（`source = 'manual'`），其他情況請辦公室補登。

## 通知有兩條路（兩條都送，互不影響）

| | LINE 推播 | 站內消息 |
|---|---|---|
| 程式 | `lib/notifications/notify.ts` + `events.ts` 的 `notify*` | `lib/notifications/messages.ts` + `events.ts` 的 `message*` |
| 收得到的人 | **只有綁定 LINE 且分類開關有開的人** | 所有啟用中的收件人，不用綁任何東西 |
| 成本 | 官方帳號免費額度 200 則/月（批簽走彙總省額度）| 0（自己的 DB）|
| 看得到的地方 | LINE 對話 | header 鈴鐺紅點 → `/messages`；日誌詳情頁頂部 banner |
| 送什麼 | 待辦推進、核定、退回等全流程事件 | 只送「有話要說」類：簽核意見、退回原因、撤回核定、日誌被修改 / 重送 |

⚠ **要通知「底下的人」時不能只呼叫 `notify*`。** 2026-08-04 業主回報「我核過的日誌
有在下面給意見，可是底下的人不會跳通知」— 原因就是主任 / 助理都沒綁 LINE
（問過也沒有想綁的意思，助理習慣用電腦），`sendNotification()` 直接把他們濾掉了。
新增「一定要讓對方知道」的事件時，兩條都要接。

## 資料庫

- 表：profiles, cases, case_work_items, daily_logs, log_approvals, tender_imports,
  field_reports, daily_log_revisions, extra_contracts, login_attempts, audit_logs,
  attendance_events, leave_requests, leave_approvals, line_bindings,
  notification_queue, app_messages, app_settings, request_logs, error_logs,
  blocked_messages, feedback_reports, role_perm_defaults, user_perm_overrides,
  employee_pay_profiles, holidays, shift_templates, schedule_entries, day_off_requests,
  attendance_days, pay_items, employee_pay_items, pay_month_items, employee_insurance,
  pay_runs, pay_slips, ask_turns（+ storage buckets:
  daily-photos, signatures, daily-log-pdfs — 全部 private + signed URL）
- **只在測試站的**（migration-2.49，財務系統第 1 步）：finance_docs、finance_assets，bucket finance-assets、finance-app。
  都沒有 RLS policy，只有伺服器碰得到；寫入只走 `finance_write()`（帶版本檢查）。見 [`docs/FINANCE.md`](FINANCE.md)
- **只在測試站的**（migration-2.52，投標估價）：正本 bid_raw、bid_blobs；查詢用 bid_cases、bid_lines、bid_packages、bid_vendor_quotes、
  bid_vendor_prices、bid_price_groups、bid_price_items、bid_files（從正本拆出來，**不要直接改**；查之前先呼叫 `refreshBidQuery()`）；bucket bid-app、bid-files。見 [`docs/BID.md`](BID.md)
- **資料庫層的防線（migration-2.38）**：一般使用者只能改自己 profiles 的姓名／電話；
  `current_user_role()` 對停用帳號回 null；`trg_daily_logs_guard` 只准 owner 把日誌變成 approved、
  主任不能改／刪已核定的日誌（2.43 起請假代理人〔現場人員〕同一套規則）。**改簽核流程時要一起看這個 trigger**，不然合法流程會被擋。
  新帳號的 profile 由 trigger 建成「停用的現場人員」，`/accounts` 再用 service role 設角色並啟用。
  健檢結果與還沒擋的項目見 [`docs/SECURITY.md`](SECURITY.md)。
- **RLS 是正式 role-based**（migration-2.10 起），不是 POC 全開版。改 policy 前先讀
  MIGRATIONS.md 2.10 / 2.14 / 2.15 / 2.18 的收緊歷史。
- **profiles 的 RLS 只讓主任 / 現場人員讀自己那一列**（`profiles_self_read`：本人 + office_staff / owner / reviewer）。
  他們開得到的頁面要顯示別人時，embed `profiles!…(full_name)` 會是 null、`from("profiles")` 只撈得到自己：
  名字用 `lib/logs/proxy.ts` 的 `loadProfileNames()`，要列帳號（出勤報表人員篩選）用
  `lib/staff-directory.ts` 的 `loadStaffDirectory()`，要列員工（排班、今日上工）用 `lib/employees.ts` 的 `loadEmployeeDirectory()`。都是 service role、只回最少欄位，**頁面先做完角色檢查再呼叫**；
  embed 留著當備援。**不要放寬 policy** — RLS 整列放行，profiles 還有電話、薪資權限旗標。
  2026-09-27 全站掃過一輪（decisions.md 同日「別人的名字是空的」節）。
- **`daily_logs.manpower` 是 jsonb**：出工（`today_total`）、點工（`day_labor` +
  `day_labor_note`，臨時人力只請款不簽約，**與出工分開累計**）、外包工別、機具都在裡面，
  加欄位不用 migration。
- **attendance_events 是 immutable event log**：故意不開 UPDATE/DELETE，修正只能補新事件。
- **Migration 流程**：新增 `docs/migration-2.X.sql`（必須冪等）→ 登記到 `docs/MIGRATIONS.md`
  → **先套測試站**（`yumin-admin-test`，見 [`TEST-ENV.md`](TEST-ENV.md)）在本機實際用過
  → 再套正式站（Evelyn 明確同意後；貼 SQL editor 或用 MCP）。
- ⚠ **用 Supabase MCP 前，先確認這條 MCP 現在連到哪個專案**。這件事會變：
  2026-08 以前這份文件寫「MCP 連的是 Evelyn 個人帳號、不是 production」，當時成立，
  後來已改指到裕民 production；之後也可能再換。**不要憑這份文件的記憶假設，每次自己查。**
  - 查法：`list_projects` / `get_project_url` 取得 project ref，跟 App 實際用的
    `NEXT_PUBLIC_SUPABASE_URL`（`.env.local`，或 Vercel 環境變數）裡的 ref 比對。
  - **ref 相同 = 正式站**：唯讀查詢可直接跑（production 狀態要查就查，不用猜）；
    **任何寫入（migration、資料修補）動手前先跟 Evelyn 確認**，執行時包在同一個
    transaction、附自我檢查（不符預期就 `raise exception` 整筆 rollback），
    並在改動前把原值留一份（例：寫進 `audit_logs`，retention 1 年）。
  - **ref = `kpvszdxejuhtvmuifhdd` = 測試站**（2026-11-28 起，同一個裕民帳號底下的第二個專案）：
    可以直接寫入、套 migration、灌資料。但它的結果**不能拿來推論 production 狀態**。
    兩個專案 MCP 都碰得到，**每次呼叫都要核對 `project_id`**，不要靠「上一次用的是哪個」。
    注意本機現在有兩份設定：`.env.local` 是正式站、`.env.development.local` 是測試站 — 比對 ref 時看清楚是哪一個檔。
  - **其他的 ref = 不認識的環境（例如 Evelyn 個人帳號）**：它的結果不能拿來推論 production 狀態，
    也不要把 yumin migration 跑在上面；production 狀態以 MIGRATIONS.md + Evelyn 確認為準。
  - **查不出來就當正式站處理**（保守優先），並在回報時說明無法確認。

## 部署與排程

- **Push `main` → Vercel 自動 deploy**（Hobby plan）。
- **Push `test` 分支 → Vercel 測試站**（2026-12-02 起）：同一個 Vercel 專案的 Preview 環境，環境變數指到測試站資料庫，
  網址 https://yumin-admin-test.vercel.app（2026-12-07 起公開，不用登入 Vercel；員工用正式站的帳號密碼登入）。正式站的資料庫／LINE／排程金鑰只給 Production。見 [`TEST-ENV.md`](TEST-ENV.md)。
- ⚠ **Vercel Hobby 限制**：cron 只能每日一次、數量有限。`vercel.json` 違反限制會造成
  **silent deploy failure**（push 後完全不 deploy、無報錯）— 踩過一次（2026-05-17）。
  改 `vercel.json` 後務必確認 deploy 有觸發。
- 現有 cron：`cleanup-orphan-photos`（23:30 台北）、`recheck-stuck-pdfs`（00:00 台北）。
  資料留存清理（audit/log 表 retention，`lib/retention.ts`）與 LINE 通知重試/佇列清理
  （`lib/notifications/notify.ts`）都掛在 `recheck-stuck-pdfs` route 內執行。
- **每日備份**：GitHub Actions `backup.yml`（02:00 台北）→ DB pg_dump + Storage → Cloudflare R2；
  失敗寄 email、每週寄 heartbeat。2026-09-27 起也備份**登入帳號**（`auth.users` / `identities`，含密碼雜湊 →
  加密後才上傳，解密私鑰只在 `D:\Evelyn\_secrets\yumin-backup-auth-key.pem`，要另留一份給裕民）、
  storage 設定與規則、PDF 字型。還原步驟（新專案整套重建）與換金鑰見 [`docs/BACKUP.md`](BACKUP.md)。

## 系統監控（2026-09-26）

六頁：`/system/timeline` 使用足跡、`/system/feedback` 問題回報（這兩頁 2026-12-07 加，見本節最後）、
`/reports/logins` 登入紀錄、`/system/usage` 常用操作、`/system/slow` 慢請求、`/system/errors` 錯誤紀錄。
`/system/*` 與上方的「系統監控」入口**只有 `SYSTEM_ADMIN_USERNAMES` 名單上的帳號看得到**（Vercel 環境變數，
逗號分隔的登入帳號；目前是 `admin` = Evelyn）。名單外的人打網址是 404；登入紀錄仍照舊開給助理 / 老闆。
本機開發的名單放 `.env.development.local`。

資料怎麼來（`lib/monitor/`，表在 migration-2.39，保留 90 天）：
- **request_logs**：proxy 在每個已登入的請求貼上 `x-ym-*` header（起始時間、request id、user id；
  client 送來的同名 header 一律清掉）→ `createClient()` 第一次被呼叫時登記、`getActor()` 補上角色 →
  用 `after()` 在**回應送完之後**寫一筆（耗時 = proxy 收到請求到回應送完，不含使用者端網路）。
  server action 的名稱從 Next 的 server-reference manifest 取 `exportedName`。
  開頁面／站內換頁看瀏覽器的 `Sec-Fetch-Mode`（Next 16 的 `headers()` 會刪掉 `RSC` 這類 header，proxy 也看不到）。
  `/api/*`、公開頁不記；prefetch 只跑到 loading 邊界、執行不到 `createClient()`，自然不會被記。
- **error_logs**：伺服器錯誤走 `instrumentation.ts` 的 `onRequestError`；資料庫錯誤走 `wrapDbError`
  （記下 DB 原文，使用者只看到中文）；瀏覽器錯誤由 `app/error.tsx`、`global-error.tsx`、
  `instrumentation-client.ts` 用 sendBeacon 送到 `/api/monitor/client-error`（每人 10 分鐘最多 30 則）。
- 記錄失敗絕不影響正常功能（全部吞錯；表不存在時只 warn 一次）。
- **本機 `next dev` 預設不寫**：本機連的也是正式 DB，開發模式的編譯時間（5～30 秒）會灌爆慢請求頁。
  要在本機測監控功能時，在 `.env.development.local` 加 `MONITOR_IN_DEV=1`，測完拿掉。
- 彙總一律用 `monitor_*` SQL function（PostgREST 單次 1000 筆上限，不能拉原始列回來算）。

⚠ **新增頁面或 server action 時，要在 `lib/monitor/labels.ts` 加中文名稱** —
`lib/__tests__/monitor.test.ts` 會掃 `app/` 底下所有 page 與 `'use server'` 檔，漏了測試會失敗。

### 管理員後台（2026-12-21，migration-2.53）

選單「系統」區。把散在各處的權限、設定、紀錄集中起來。各頁直接排在導覽列第二排；手機沒有第二排，頁面最上面另有一列分頁（`AdminTabsMobile`）。
- **某個人的權限**（`/accounts/[id]`，從帳號管理按「權限」）：照分區列出全部功能，每一項寫「開著／關著」和是不是角色預設，核定人按一下就換。
  不能切的寫原因。開關由 `lib/admin/perm-view.ts` 的 `personAccess()` 算，寫入走 `setPersonPermAction` → `setAccess()`，同一條規則。
- **角色權限**：功能 × 角色的預設值，由 `lib/modules.ts` 畫出來，唯讀；要調整某一個人就到他的權限頁。
- **設定、紀錄**：連到既有的頁面，看得到哪些照每一頁原本的規則。**新的設定頁做好後在 `settings/page.tsx` 加一行。**
- **網站動態**（核定人＋系統管理者）：大家做了什麼，一條時間軸。不另外存一份，讀取時把
  `request_logs`（操作）、`audit_logs`（改了什麼）、`blocked_messages`（沒成功的原因）、`login_attempts` 合起來（`lib/admin/activity.ts`，純函式有測試）。
  同一次操作靠 `request_id` 對起來，**對不到就分開列，不用時間猜**；同一個人對同一件事相隔 10 分鐘內併成一列（Excel 不併）。
  薪資類的異動要有「薪資金額」權限才看得到。每種紀錄最多讀 5,000 筆，超過時畫面會講。

**新增 server action 時**：網址看不出動到哪一筆的（新增、批次、從清單頁按的），在成功之後加一行
`void noteActivity({ target: links.xxx(id), detail: "送出" })`（`lib/monitor/server.ts`）。detail 不放金額、不放使用者打的內容。

**誰改的**：`lib/supabase/server.ts` 對資料庫的寫入會帶 `x-ym-uid`／`x-ym-rid`，留底 trigger 讀來填 `changed_by`／`request_id`。
只用在紀錄，不做授權；2.53 以前、由伺服器代寫的紀錄沒有這兩項，畫面寫「沒記到是誰」。

### 員工與帳號（2026-12-21，migration-2.54）

兩份名單，互相連結：`profiles` ＝登入帳號（系統 → 帳號管理），`employees` ＝員工（人事 → 人員管理）。員工不一定有帳號，帳號也不一定是員工（核定人、審閱人通常不在員工名冊裡）。
- **`employees.id = profiles.id` ＝同一個人**，只有這一條規則，沒有另外的對照欄位。出勤、班表、薪制、加減項、勞健保、薪資單的 `user_id` 都是**員工 id**。
- 幫已經有的員工開帳號：帳號直接用員工的 id 建。連到既有帳號、解除連結：`relink_employee()` 換 id，名下資料一起跟過去。
  員工名下已經有薪資資料時，只有看得到薪資的人可以連（連了對方就看得到薪資單，`linkBlock()`）。
- **停用帳號 ≠ 離職**：能不能登入看 `profiles.is_active`；點名、排班、薪資、今日上工的名單看 `employees.is_active`。標離職時可以順便停用帳號。
- 角色分開：`profiles.role` 決定能用什麼功能；`employees.role` 是職務，決定點名表排在哪一組。姓名、電話兩邊用 trigger 同步；公司只在人員管理改，帶到帳號。
- **建帳號只有一條路**：`lib/staff/create-account.ts` 的 `createAccount()`（單筆與一次建多人共用，裡面會驗 `canAssignRole`）。
- **一次建多人**（`/accounts/bulk`，規則在 `lib/staff/bulk.ts`，有測試）：只收現場人員、工地主任、辦公室助理；核定人、審閱人回帳號管理一個一個建。
  已經有帳號的不建、名冊上沒帳號的直接連、離職或同名的要人看過；同名不同人可以勾「照樣建」。伺服器每一列都重新比對一次。
  沒填帳號時用電話號碼，沒電話就 `ym01` 往下編。初始密碼由瀏覽器產生、每人不同、**不存**，離開頁面就看不到（回應斷線時畫面上還有，不會變成沒人知道的密碼）。
  分批送（`BULK_CHUNK`），做到一半斷線只停在那一批。
- 帳號管理的「還沒登入過 N 人」＝啟用中、`last_sign_in_at` 是空的（`/accounts?show=never`）。
- **寫新的人事功能時，名單一律從 `employees` 撈**，不要用 `profiles`；打卡與請假要登入才能做，維持看 `profiles`。

### 使用足跡與問題回報（2026-12-07，migration-2.47）

目的：Evelyn 不在裕民公司裡，Phil 和員工在測試站試用時她看不到。這三樣讓她事後看得到「誰試了什麼、試到哪裡、卡在哪裡」。
**正式站也會記被擋住的訊息**（2.47 於 2026-12-13 套上正式站）；「回報問題」按鈕只在測試站出現。

- **被擋住的訊息**（`blocked_messages`，保留 90 天）= 使用者看到的錯誤／警告提示，加上操作送出後回來是「沒成功」。
  **不放 `error_logs`**：那邊是「程式壞了」，這邊是「系統照規則擋下來」（密碼不對、欄位沒填、狀態不允許），混在一起會把真正的錯誤淹掉。
  - 畫面跳出的提示：`components/blocked-message-reporter.tsx` 訂閱 sonner（`useSonner()`），`toast.error` / `toast.warning` 都會被記 —
    **不用改任何一個呼叫 toast 的地方**，新寫的 `toast.error(...)` 自動算在內。
  - 操作回「沒成功」：`lib/monitor/blocked-client.ts` 的 `installActionObserver()` 在瀏覽器端看 server action 的回應
    （有 `next-action` header 的 fetch，複製一份回應來讀，不影響 Next 自己處理），回傳值是 `{ ok: false, error }` 就記。
    本系統 370 個回傳點沒有共用 helper，所以在傳輸層看一次。解析（`softFailureFromFlight`）看不懂一律當沒事。
  - 兩邊是同一件事時合併成一筆（`kind = action`、`shown = true`）；只有 `shown = false` 的代表「操作沒成功，但畫面沒跳提示」— 這種最值得查。
  - proxy 把 request id 也貼在**回應**的 `x-ym-rid` header，瀏覽器帶回來，足跡上才能把訊息掛在「那一次操作」底下。
  - 瀏覽器每 1.5 秒（或離開頁面時）用 sendBeacon 送到 `/api/monitor/blocked`；每次載入頁面最多 40 則、伺服器每人每 10 分鐘最多 60 則。
    時間用伺服器時鐘往回推（不信任瀏覽器時鐘）。寫入條件同 request_logs（正式環境，或本機 `MONITOR_IN_DEV=1`）。
  - **只記系統顯示出來的文字**。使用者在表單裡填的內容、畫面截圖、滑鼠軌跡都不記，也不送任何第三方服務。
    ⚠ 所以**不要把使用者輸入的內容原樣塞進 toast 訊息**（那段文字會跟著被記下來）。
  - 抓不到的：寫在欄位旁邊、不是用 toast 跳出來的紅字（表單逐欄驗證），以及使用者自己關掉頁面。
- **使用足跡**（`/system/timeline`）：列出這段期間有使用的人（最後出現、最後停在哪一頁、頁面／操作／被擋住／錯誤／回報各幾次），
  下面是「最常擋住人的訊息」（同一句話歸一組，日期與數字不算差異 — `blockGroupKey`）。
  點名字 → `/system/timeline/[id]`：選一天，把那天的 request_logs＋error_logs＋blocked_messages＋feedback_reports 排成步驟，
  相隔 30 分鐘以上切成另一次造訪（`lib/monitor/timeline.ts`，純函式有測試）。每一步顯示中文名稱、耗時、掛在底下的訊息，
  步驟之間停超過 1 分鐘會標出來；每次造訪最後寫「停在哪一頁」，被擋住或出錯之後就沒再動的會標色。
  步驟時間是**開始時間**（紀錄時間 − 耗時）。背景動作（更新照片連結之類）預設收起來。
  一天的明細用 `fetchAllRows` 分頁撈（單人單日量不大）；跨人的彙總走 `monitor_people_activity()` 等 SQL function。
- **問題回報**（`feedback_reports`，保留 1 年）：`components/feedback-button.tsx` 是貼在畫面右緣的直式小標籤（不擋底部導覽列與送出按鈕），
  **只在連著測試站資料庫時出現**（`feedbackEnabled()` = `supabaseTargetOf(...) === "test"`，server action 也再檢查一次）。
  選一種狀況（卡住了／看不懂／資料不對／想建議）＋一段文字；自動附上頁面、角色、裝置、畫面大小、時間。不收截圖與檔案。每人每小時最多 20 則。
  `/system/feedback` 由新到舊列出，可標 新／已看／已處理，「看他當時的使用足跡」直接跳到那個人那一天、那一則回報的位置。
- 測試站的黃色色條多一句「操作過程會記錄下來，用來改善系統」（`components/env-ribbon.tsx`）；正式站的紅色色條沒動。
- 2.47 沒套的環境：訊息靜靜丟掉、兩頁顯示「資料表還沒建立」、清理排程跳過。
- Secrets / production 憑證放 `D:\Evelyn\_secrets\`（本機）+ GitHub Actions secrets，
  **絕不進 repo**（.gitignore 已有 `*secrets*` 防呆）。

## 鐵則

1. **`SUPABASE_SERVICE_ROLE_KEY` 只在 server-side**（`lib/supabase/` 與 server actions），絕不傳到前端
2. **欄位命名 `snake_case`**（DB 端）；TypeScript 端可 camelCase
3. **建表後立即建 RLS**，不留到後面補
4. **時間用 `TIMESTAMPTZ`**；FK 用 UUID（`gen_random_uuid()`）
5. **每個 Server Action 開頭必須驗證**：(1) 前置 status (2) 操作者角色
6. **Migration 檔必須冪等**（可重複跑），寫完登記 MIGRATIONS.md
7. **手機優先**：主任/工人介面觸控目標 ≥ 44px、表單回饋用 sonner toast、爛訊號要能存草稿
8. **UI 文案**：台灣繁體、全形標點、對話感、不用「您」；引導提示一律用 `<NextStepHint>` 元件
9. **會影響效能／DB 查詢量／storage 成本的功能，動工前先警告 Evelyn**
   - **auth 一律走 `tryGetActor()` / `getActor()` / `requireRole()`**（`lib/auth/require-role.ts`，
     已包 React `cache()`，會擋停用帳號）。不要在 page / layout / action 自己寫
     `supabase.auth.getUser()` + 撈 profile — 那是真的打一趟 Supabase Auth server，也沒看 is_active。
     2026-09-26 起 proxy 與 `getActor()` 用 `getClaims()`（ES256 公鑰本機驗章，不打 Auth server）；
     只有 proxy 處理 `/login` 時用 `getUser()`（停用帳號的 JWT 還沒過期時，只看 JWT 會無限導向）。
   - **同一頁的獨立查詢用 `Promise.all`**，不要一個個 await 排隊。
   - **日誌表單的工項／累計只撈「當下這一案」**（`lib/logs/case-form-data.ts`），
     換案時由 client 呼 `loadCaseFormDataAction` 補抓。不要再一次撈全部 active 案件。
10. **不確定的事查證，查不到就明說，不要編造**（包含 production DB 狀態）
11. **新功能先登記到 `lib/modules.ts`**；問「這個人能不能」用 `lib/perms`；連到某一筆東西的網址用 `lib/links.ts`
    （見「功能清單、權限、站內連結」節 — 三件事都有測試擋）
12. **每次改動都要寫進版次紀錄**（`lib/changelog/notes.ts`，Phil 從這裡看每天做了什麼）：推上測試站 → 寫進 `TEST_DAYS` 當天那一格；推上正式站 → `VERSIONS` 最上面開新版 `vA.年.月日`，並在 `TEST_DAYS` 那一段補 `live: "版號"`。畫面上看不出來的改動（資料庫、備份、速度、安全）標題用「後端：…」、`who: BACKEND`
    （同一天第二版加 `.2`）。一次上線一版，不是每個 commit 一版；文件、整理程式這種看不出差別的不寫

## 設計原則（簡述；詳見 `.claude/agents/frontend-designer.md`）

### 配色（裕民品牌，2026-12-09 改為「C3 亮紅銅」定版）
- 主：深海軍藍 `#002B4E`（headers、主按鈕）；背景：淺米白 `#F8F7F5`；內文：藍黑 `#26313D`
- 重點色分兩個：**深銅 `#8B532F`**（`accent`，淺底上的字與按鈕）、**亮紅銅 `#CE8456`**（`copper`，可以當線條與邊框，淺底上不當字；淺底上的線條、圖示、符號用它，深銅只給字 — 2026-12-09 Evelyn 放寬，原本寫「只放深藍底上，每頁最多一處」，兩條都拿掉）
- 輔助面色：淺藍灰 `#E9EEF3`（`secondary`）、淺紅銅 `#FDEEE6`（`copper-soft`）
- **色值只寫在 `app/globals.css`**，頁面一律用色名（`bg-surface`、`text-muted-foreground`、`border-warning-line`…）；
  吃不到 CSS 變數的地方（PDF、LINE、canvas、inline style）用 `lib/brand-colors.ts`。
  寫死 `[#hex]` 會被 CI 的 `npm run lint:colors` 擋；舊分支合併前跑 `node scripts/color-tokens-codemod.mjs` 自動換。
  完整色名表在 `.claude/agents/frontend-designer.md`。
- 標題（h1–h3）預設深藍，寫在 `@layer base`，所以標題自己加的 `text-*` class 會生效。
- **狀態色（紅黃綠）不塗滿大區塊**（2026-12-10）：提示框是白底＋左側細色條，數字卡是白卡＋頂端細色條＋圓點；
  淺色底只留給小標籤與被選中的選項。toast 也是白底＋左色條（不用 sonner richColors）。Tailwind 內建色（`text-red-700`）同樣被 `lint:colors` 擋。

### 反 SaaS 模板規則
- ❌ `rounded-xl` 到處用 → ✅ `rounded-md` 為主
- ❌ `shadow-lg` 浮動效果 → ✅ 邊框 `border-border`
- ❌ AI 預設藍色按鈕 → ✅ 深海軍藍主按鈕

## 驗證方式

- `npm run lint`、`npm run test`（vitest，parser 等單元測試在 `lib/__tests__/`）、`npm run build`
- UI 改動後：以對應角色視角實際走一遍流程（可用 sim subagents 審查）
- **動到權限、導覽列、頁面的角色檢查時**，跑這兩個「要跑才跑」的檢查（都只讀、只碰測試站）：
  - `PERMS_DB_CHECK=1 npx vitest run lib/__tests__/perms-db.test.ts` — 九個假帳號實際登入測試站資料庫：
    角色預設與程式一致、薪資表與薪資類操作紀錄誰讀得到、不能看別人的權限、不能自己寫入。
  - `LIVE_CHECK_URL=http://127.0.0.1:<port> LIVE_SYSADMINS=<名單上的假帳號> npx vitest run lib/__tests__/live-access.test.ts` —
    九個假帳號實際登入本機開發站：導覽列、清單裡每個網址進得去／進不去、薪資金額、系統監控，都跟清單一致（約 10 分鐘）。
- 完成一批功能後跑 `qa-reviewer` / `uiux-reviewer` / `guidance-reviewer` subagent

## Subagent 使用（`.claude/agents/`，13 個）

- `backend-engineer` — Server Actions、Supabase queries、RLS
- `frontend-designer` — UI 元件、shadcn 覆寫、品牌風格
- `db-architect` — Schema、migrations、RLS policy
- `line-integrator` — LINE OA / LIFF（Phase 5，尚未開始）
- `qa-reviewer` — 完成 Phase 後品質審查
- `uiux-reviewer` — UI/UX 審查（觸控、表單、回饋）
- `guidance-reviewer` — NextStepHint 引導覆蓋率審查
- `layout-consistency` — 版面一致性審查
- `owner-sim` / `site-supervisor-sim` / `office-staff-sim` — 第一人稱使用者驗證
- `brand-page-designer`、`proposal-editor` — 提案/品牌頁面（多用於 parent 資料夾）

## 重要文件

- [`docs/decisions.md`](decisions.md) — 各 Phase 決策記錄（why）。**改架構前必讀**
- [`docs/MIGRATIONS.md`](MIGRATIONS.md) — migration 執行順序 + 排錯
- [`docs/LINE.md`](LINE.md) — LINE 通知架構、後台設定、額度成本、疑難排解
- [`docs/SECURITY.md`](SECURITY.md) — 資安 / 效能健檢紀錄（修了什麼、還要 Evelyn 處理什麼、第二批建議）
- [`docs/BACKUP.md`](BACKUP.md) — 備份機制
- [`docs/PAGE-SHELL.md`](PAGE-SHELL.md) — 共用頁面外框的現況盤點與提案（2026-12；還沒實作，等介面改版）
- [`docs/FINANCE.md`](FINANCE.md) — **財務系統**（第 1 步，只在測試站）：Phil 的系統怎麼原樣接進來、轉接層對上他的介面、兩人同時改的保護、怎麼換版與灌資料、上正式站前要決定的事
- [`docs/BID.md`](BID.md) — **投標估價**（第 1 步，只在測試站）：六步流程、正本與查詢用資料庫、兩人同時改的保護、怎麼換版、上正式站前要決定的事
- [`docs/TEST-ENV.md`](TEST-ENV.md) — **測試站**（yumin-admin-test）：本機預設連它、色條怎麼看、migration 先套測試站再套正式站、怎麼複製正式站日誌過來
- [`docs/SETUP.md`](SETUP.md) — 初始建置紀錄（歷史文件，內容為 POC 時期）
- `docs/schema.sql` — 初始 schema（之後的變更都在 migration-2.X.sql）
- `標單範例/` — Phil 給的真實標單供 parser 測試
- 提案與品牌素材在 parent 資料夾 `D:/Evelyn/yumin/`（見該處 CLAUDE.md）

## 與 Phil 對接的承諾

- 程式碼歸 Still Lab，裕民永久完整使用授權
- 所有雲端帳號（Supabase / Vercel / GitHub）以裕民名義
- Repo：https://github.com/yumindb/admin（裕民擁有）
- 試跑期 bug 視為保固，不另計費

## 人事／薪資（2026-09 起，分階段）

> **2026-11-28 改向（以這段為準）**：老闆娘 Sunny 給了實際的薪資 Excel 與做法，跟 9 月的假設不同 —
> **裕民算薪水的依據是會計每天點名**（每人每天 1／0.5／0 天＋工地＋加班小時＋備註），
> **沒有排班表、也沒人打卡**；工地人員以「天」計薪，只有加班算小時。餐飲分公司**暫不考慮**。
> 所以 Phase B（排班）、C（打卡工時引擎）保留但不是裕民月結的路；月結改走 D1 → D4。
> 介面要求（Evelyn）：**簡單好懂、排版明確有設計感**。

實際薪資怎麼算（`薪資範例檔.xlsx`，一張工作表 = 一個月）：
- 工地（日薪）：出勤天數 × 日薪 ＋ 加班費 − 勞健保 ± 具名加減項（績效獎金、慰問金、運動津貼、伙食費、
  交通費、代墊費用、特休獎金、自提 6%、借資、土水、醫藥費、請假／遲到）。
- 辦公室（月薪）：底薪＋每月固定績效獎金＋伙食津貼＋技能加給 − 勞健保 − 請假／遲到 ＋ 運動津貼
  （兩個月一次、憑發票、每人不同、手 key）。
- 勞健保：照每人投保薪資與眷屬人數算員工自付額（**D2 已做**，推翻原本的「不做」；申報仍不做）。
- **加班費照他們現行公式**：`ROUNDUP(日薪 ÷ 8 ÷ 1.33 × 1.67 × 加班小時, 0)`；**週六日出勤照一般日薪**。
  （Evelyn 2026-11-28：先依他們的公式做，列為待確認。）
- 對帳目標（2026-10，月結做完要重現）：A 39,996／B 79,468／C 29,604／D 41,755／E 34,651／F 39,613。

**待跟老闆娘／Phil 確認**（不擋開發）：
1. 加班公式等於時薪 × 1.26，低於勞基法平日前 2 小時的 1.34 — 本意還是寫錯？
2. 週六日出勤無休息日加給、有人單月 29 天（七休一）— 要不要調整？
3. 「土水」「醫藥費」「慰問金」各是什麼情況？（目錄先照她的公式／所在區塊放：慰問金＝加項，土水、醫藥費＝扣項，可在「項目設定」改）
4. 勞健保：三個金額用公式都重現了（29,500 → 1,196；33,300 → 1,349；29,500＋1 眷屬 → 1,654），所以**不需要級距表原檔**；要跟她確認的只剩每個人的投保薪資與眷屬人數（A、F 推定各有 1 位眷屬）。
5. 辦公室「請假／遲到」扣款怎麼算？6. 日誌的「本日出工人數」含不含外面叫來的人（影響對照）。
7. 月薪人員如果有加班怎麼算？（她的表上辦公室沒有加班欄；系統先用月薪 ÷ 30 當日薪套同一條公式，並在月結頁標出來。）
8. 月結鎖定／重新開啟要不要限定只有核定人能做？（現在有薪資權限的人都可以，有紀錄。）

| 階段 | 內容 | 狀態 |
|---|---|---|
| A | 薪制檔案、假日行事曆、規則設定、權限（migration-2.40） | ✅ 2026-09-26 上線 |
| B | 排班（migration-2.41／2.42 排休）— 裕民目前不用 | ✅ 上線，備用 |
| C | 打卡工時引擎＋ `/reports/work-hours` — 裕民目前不用 | ✅ 上線，備用 |
| **D1** | **每日出勤登記** `attendance_days`（migration-2.44）＋ `/payroll/attendance`（每日點名／整月總表／調整名單），施工日誌・現場回報・打卡的線索一鍵帶入、日誌出工人數對照 | ✅ 2026-11-28 程式完成 |
| D1b | 施工日誌「今日上工」名單（打卡自動勾、主任補）→ 出勤登記一鍵帶入、下班卡算加班 | ✅ 2026-12-16 程式完成（免 migration，先上測試站） |
| **D2** | **加減項與勞健保**（migration-2.45）＋ `/payroll/items`：項目目錄、每人每月固定項目、當月單筆、勞健保（投保薪資＋眷屬 → 自付額；費率在規則設定頁） | ✅ 2026-11-28 程式完成；migration 2026-12-05 已套正式站 |
| **D3** | **月結**（migration-2.46）＋ `/payroll/close`：即時試算 → 結算前檢查 → 確認鎖定（存快照）→ Excel；可重新開啟。2026-10 六個數字在測試站重現 | ✅ 2026-12-02 程式完成；migration 2026-12-05 已套正式站 |
| **D4** | **員工薪資單**（migration-2.50）＋ `/payslip`：本人看自己已鎖定的薪資單＋當月出勤明細；鎖定時發站內消息 | ✅ 2026-12-17 程式完成，2026-12-31 上正式站|
| D5 | 季獎金（滿勤看出勤登記天數） | 未做 |

**每日出勤登記**（`lib/payroll/attendance-days.ts`、`app/(app)/payroll/attendance/`）：
- `attendance_days` 一人一天一列。**沒有列 = 還沒點名；`days = 0` = 明確記沒來**（通常帶備註：特休／病假／颱風）。
  `sites` 是 `[{case_id?, label}]`：對得到案件帶 id，「20號倉庫」「桃機辦證」這種只有名稱。寫入只走 service-role
  （`saveDayAttendanceAction`，office_staff／owner；沒有金額所以不需薪資權限）。未來的日子不能點。
- 頁面一次撈整個月，切日期／切檢視都在前端。**每日點名**：日期列（綠＝全點完、橘＝點一半）、每人一列
  「全天・半天・沒來」＋案場選單（一天選一個，可能的排最上面，也能自己填；`buildSiteOptions()`）＋加班＋備註；改了底部出現儲存列，換日期／換月自動先存。
  **整月總表**：人 × 31 天（●全天 ◐半天、沒來顯示原因第一個字、右上角加班小時），右側天數與加班合計 = 她 Excel 的「工資天數」。
- **分組照薪制**（2026-12-21，Evelyn：工地也可能有人領月薪）：出勤登記、加減項、月結、薪資單都分「日薪人員／月薪人員／還沒設薪制」
  （`payGroupOf()`，看那個月最後一天生效的薪制）。沒有薪資權限的助理在出勤登記看不到誰領什麼薪，照職務分（工地／辦公室）。
  案場選單每個人都有，不再只給工地人員。
- **名單**：`payroll.roster`（included／excluded）；沒指定的：核定人、審閱人不列，其餘啟用中的都列。頁面右上「調整名單」。
- **跟施工日誌的整合（先帶好，但按儲存才算數 — 2026-12-23，Evelyn 同意）**：
  送出施工日誌的人、送出現場回報的人、日誌上工名單、打卡 → 還沒點名的人打開就先填好（`prefillDraft()`），標「帶入，還沒存」。
  帶入的跟自己改的分開記（`attendance-board.tsx` 的 `prefillOf`／`edits`）：**換日期、換月的自動存檔只存自己改過的**，帶入的只有按「儲存」才寫進去。
  打卡跟上工名單對不起來的人（`findMismatches()`：有打卡不在名單、在名單沒打卡、工地不同）排在最上面；那天沒人打卡或沒有名單就不比。
  「今天的施工日誌」卡把每份日誌的**本日出工人數**對照點名在該工地的人數（相符／差 N 人，連到日誌）。
  沒有線索時退而求其次給「同上次」的工地。核准的假單會在名字旁標「已請特休」。
- **今日上工名單（D1b，2026-12-16）**：施工日誌「出工人數」區最上面多一排人名（`app/(app)/logs/new/crew-picker.tsx`），
  存在 `daily_logs.manpower.crew`（員工 id 陣列，免 migration；`lib/logs/crew.ts`）。
  當天在這個案件打過上班卡的人**一打開就勾好**（標打卡時間），主任只補沒打卡的人；點工沒有帳號，照舊填點工人數。
  主任還沒自己填出工人數時，出工人數跟著勾選人數走；填過之後以他填的為準，差幾人會提示。
  人名與打卡走 `loadCrewDataAction`（service role，先驗角色：主任、助理、核定人、正在代理的現場人員）。
  已送出的日誌照存的名單，不會因為後來有人補打卡而變；只有草稿還沒勾過人時才自動勾。
  名單上的人在點名頁變成「上工名單」線索；**打卡**另外帶時間：名字下面顯示「打卡 08:02–19:10」，
  帶入時換算成天數與加班（`convertClockDay()`，2026-12-27 Phil 的規則）：現場 08:00–17:00、超過 18:00 才下班就從 17:00 起算加班，每半小時一格捨去；
  辦公室 08:30–17:30、加班不從打卡帶；午休 12–13 點不算；時數不上不下的先往上算、標出來請人確認。
  只有一張卡標黃、不猜加班。全部仍是**會計按儲存才算**。
- **只來加班**：`days = 0` 也可以有加班時數與工地（沒上白天班、晚上來的）。
- **曠職提醒**（`awolAlerts()`）：連續 3 個工作日（跨月也算）或當月 6 天，出勤登記與結算前都會提醒；只提醒，不自動處理。
- **請整天假又有打卡**：出勤登記排最上面，結算前也提醒。

**加減項與勞健保**（`lib/payroll/pay-items.ts`、`lib/payroll/insurance.ts`、`app/(app)/payroll/items/`）：
- 她 Excel 下半部那一串。四張表：`pay_items`（目錄：名稱＋加項／扣項，**不刪只停用**）、`employee_pay_items`（每月固定，一人一項一列）、
  `pay_month_items`（某個薪資月份的單筆，同項目可多筆；`pay_month` 是「哪個月的薪水」不是發薪月）、`employee_insurance`（每人勞健保）。
  **金額一律存正整數，加還是扣看項目的 kind**；要沖銷就記一筆反方向的項目。
- **停用的項目不再算進薪水**（每月固定的那幾筆不算；當月特地記的單筆照算）。**代墊款不走薪水**（走請款，2026-12-27 Phil）：名稱含「代墊」的項目不能新增或啟用。
- **勞健保不是目錄裡的項目**（放進去會重複扣，action 與 migration 自我檢查都擋）。每人三種模式：
  `grade` 照級距算、`fixed` 直接填金額（月中到離職按天算的月份用）、`none` 不在公司投保；沒有列 = 還沒設定（畫面黃色提醒）。
  算法照勞保局／健保署分擔表：勞保 = round(投保 × 普通事故 11.5% × 20%) + round(投保 × 就保 1% × 20%)，投保超過 45,800 以上限計；
  健保 = round(投保 × 5.17% × 30%) × (1 + 眷屬，最多 3 口)。費率與級距清單在 `payroll.insurance`（規則設定頁「勞健保」），每年公告調整時改那裡。
- 畫面：每人一張卡（工地／辦公室分組，名單沿用 `payroll.roster`），列出每月固定（有「每月」標）、當月單筆、勞健保，
  右上角「本薪以外」= 加項 − 扣項 − 勞健保。點任何一行修改；「加一筆」選項目（加項／扣項分開的按鈕）、金額、只有這個月或每月固定。
  每筆立刻存（不像點名是一整天一起存 — 這裡是零星、離散的輸入）。
- 權限：全部都是金額 → `requirePayrollAccess()`；三張帶金額的表 RLS 只給 `has_payroll_access()`，
  **員工本人也讀不到**（他們之後看的是月結確認後的薪資單，不是草稿）。
- 驗證：`lib/__tests__/pay-items.test.ts` 用她 2026-10 的數字 — 三個勞健保金額，以及辦公室三位
  「底薪＋加減項−勞健保」= 41,755／34,651／39,613。工地三位還要出勤天數與加班費（D3）。

**月結**（`lib/payroll/month-close.ts` 純函式、`month-close-data.ts` 資料層、`app/(app)/payroll/close/`）：
- 算法照老闆娘的表：日薪人員 **出勤天數 × 日薪**（逐日查當天生效的日薪，月中調薪前後分開算）、月薪人員**整月照底薪**（不看出勤天數，請假扣款記在加減項）；
  加班費 = 無條件進位（日薪 ÷ 每日工時 ÷ 1.33 × 1.67 × 加班小時），月薪人員有加班時日薪以月薪 ÷ 30 代入並在畫面上標出來；
  實領 = 本薪＋加班費＋加項 − 扣項 − 勞健保。加班公式的兩個數字在 `payroll.day_pay`（規則設定頁「出勤計薪與加班費」）。
- **鎖定前畫面是即時試算，鎖定後是快照**（`pay_slips.detail` = 當下算出來的整張薪資單）。之後調薪、改每月固定項目、改勞健保或費率，
  都不會動到已鎖定的月份。鎖定時 server 自己重算，不信任 client 傳的數字；client 只傳「畫面上的實領總額與人數」，對不上就退回（代表她看的時候有人改了東西）。
- **鎖定的效果在 DB 層**（trigger `guard_closed_pay_month`）：那個月的 `attendance_days`、`pay_month_items` 不能增改刪；
  出勤登記頁整頁唯讀、加減項頁的當月單筆鎖住（每月固定與勞健保照常可改，只影響還沒鎖的月份）。要改 → 月結頁「重新開啟」
  （快照刪掉、舊值留在操作紀錄），改完再鎖一次。鎖定是有薪資權限的人都能做；重新開啟只有核定人可以、要寫原因（2026-12-31）。誰、什麼時候都記在 `pay_runs`。
- **結算前檢查**（`checkBeforeClose`）：擋 — 月份還沒過完、沒有人可結、有人有出勤或加減項卻沒設薪制；
  只提醒 — 勞健保沒設定（以 0 計）、日薪人員整月沒出勤、實領為負、月薪人員有加班、沒設薪制且沒資料的人（不列入）。
- 名單沿用 `payroll.roster`；月底沒有生效薪制的人不產生薪資單。預設月份是**上個月**。
- **兩家以上公司時分開列**（`groupByCompany()`，看員工檔案的公司）：月結頁與 Excel 都一家一段、各有小計，最後才是全部合計。
- Excel（`lib/excel/payroll-month.ts`）：「薪資總表」一人一列、每個加減項各一欄、最後一列合計；「明細」一筆一列。還沒鎖的月份檔名帶「試算」。
- **操作紀錄不再外洩金額**：薪資類資料表的修改紀錄（`audit_logs`）只有有薪資權限的人讀得到（2.46 一起修；之前所有助理都看得到）。
- 驗證：`lib/__tests__/month-close.test.ts` 用她 2026-10 的資料重現六個數字（39,996／79,468／29,604／41,755／34,651／39,613），
  測試站 `/payroll/close?month=2026-10` 實際鎖定、下載、重新開啟都走過。
- 沒做：季獎金。月中到離職的月薪按比例也沒做（用加減項手動調）。

**2027 薪資新制**（2026-12-31，照 Phil 的人事試改版；`lib/payroll/new-pay.ts` 純函式、migration-2.57，2026-12-31 上正式站）：
- `payroll.new_pay.start_month`（預設 2027-01）起的月份用新制，之前的月份走原本的公式，數字不變。設定在「薪資規則」最上面那張卡，
  只有核定人或能處理薪資的人能改；標準天數旁邊會寫那一季最多可以上幾天（`maxWorkDays()`：每週休 1 天＋國定假日），超過不能存。
- 日薪人員：日薪拆成「正常工資＋定額假日工資」（`splitRate`，正常工資不低於最低工資）；加班費用正常工資＋回報獎金的每日平均算，
  前 2 小時 × 4/3、之後 × 5/3；休息日／第 7 天／國定假日「應付」多於日薪裡已含的才補差額；
  另有**回報獎金**（`attendance_days.reported` 的天數）與**季績效獎金**（2、5、8、11 月的薪水發上一季；達標準天數、沒曠職、做滿整季）。
- 月薪人員：加班一律換補休；`monthly_ot_payable` 打開後，出勤登記才能選「給加班費」（預設關）。月中到離職按天算。
- 算出來的東西在 `Slip.extra`（只有新制的日薪單有）＋`extra_total`／`comp_hours`；畫面、Excel、薪資單都看有沒有 `extra` 決定要不要列。
- **鎖定前要確認「沒有出勤紀錄的日子」**：client 送回它看到的清單（`missingDaysKey`），server 重算對不上就退回；確認的人與清單存在 `pay_runs.rules.missing_days`。
- **重新開啟只有核定人可以、必填原因**（`pay_runs.reopen_reason`）。
- 上一季在系統裡沒有出勤紀錄時（2027 年 2 月發 2026 年第 4 季），績效獎金算不出來，月結頁會提醒改用加減項補。
- 驗證：`lib/__tests__/new-pay.test.ts`；另外拿 Phil 那一版的算法用隨機資料逐筆比對過，沒有差異。

**員工薪資單**（D4，`app/(app)/payslip/`、`lib/payroll/payslip-data.ts`，migration-2.50）：
- **版面照業主 2026-12-22 定的薪水條**（`payslip-view.tsx`）：日薪人員由上往下一欄 — 日薪 × 天數 → 加班費與獎金 → 合計 → 勞健保與扣項 → 實際領到 → 這一季績效獎金進度 → 工資明細小字；
  月薪人員維持應發／應扣兩欄。公司名稱結算時一起存進快照（`Slip.company`；2026-12-31 以前鎖定的月份沒有）。改版面前先跟業主的試改版並排對過。
- **只給看已鎖定的快照**：資料就是 `pay_slips.detail`（跟月結頁「已鎖定」、Excel 同一份），試算中的數字員工看不到。
  重新開啟的月份快照會被刪掉，員工那邊那個月就暫時消失，再鎖一次又出現。
- 權限兩道：RLS `pay_slips_self_read`（本人＋那個月 `is_pay_month_closed`＋帳號啟用中）；程式一律帶 `user_id = 本人`
  （有薪資權限的人 RLS 讀得到全部，靠這一道把頁面收回「只有自己的」）。用登入者自己的 client，不用 service role。
- 畫面（手機優先）：上面月份切換（只有結算過的月份）→ 一張單 → 可展開的當月出勤明細（`attendance_days` 本人本來就讀得到；鎖定後不能改，所以跟單上天數一致）。
  **不顯示**給會計看的提醒（勞健保沒設定、月薪加班的算法）與「改出勤／改加減項」連結。
- 鎖定時（`closePayMonthAction`）用 `after()` 發站內消息 `payslip_ready` 給這個月每張薪資單的本人：「11 月薪資單可以看了」；
  重新開啟後再鎖一次寫「已更新」。**內文不放金額**，也**不發 LINE**（不吃額度，也不把薪資推到手機通知上）。
- 功能清單 `payslip`（人事區）：角色預設給現場人員、工地主任、辦公室助理；核定人、審閱人通常不在點名名單上，沒有入口（「全部功能」頁顯示鎖頭），頁面本身不擋。

**權限分兩層**（`lib/payroll/access.ts`）：
- 規則設定、假日行事曆 → `office_staff` / `owner`（`requireRole`）
- 薪資金額、月結、薪資單 → `owner`，或老闆在 `/accounts` 勾了「可處理薪資」的助理
  （`profiles.can_manage_payroll`；DB 端 `has_payroll_access()`）。
  2026-12 起 `hasPayrollAccess()` = `hasPerm(actor, "payroll.money")`（見「功能清單、權限、站內連結」節）：
  勾選框還是寫 `can_manage_payroll`，trigger 同步成個人開通；migration-2.48 沒套的環境直接讀那個欄位。
  權限**故意不放進 `loadActor`** — 表或欄位不存在時放進去全站登入都壞；另外查一次，查不到一律當沒權限。

**資料**：
- `employee_pay_profiles` **append-only**：調薪 = 新增一列新的 `effective_from`，舊列保留；
  某日生效的薪制 = `payProfileOn(rows, date)`（`lib/payroll/pay-profiles.ts`）。金額不放 `profiles`
  （profiles 全員可讀）。寫入只走 service-role。
- `holidays`：只放「實際放假的平日」（假日落在週六日就放補假日）；`is_workday = true` 是補班日。
  週六／週日是休息日／例假日由設定決定（餐飲店休可改）。`dayTypeFor()` 在 `lib/payroll/holidays.ts`。
- 規則在 `app_settings` 的 `payroll.*` 六組（`lib/payroll/settings.ts`，zod 每欄都有預設）：
  work_rules（8 小時／5 天／月薪÷30÷8／自動扣休息／加班以分計／每月 46 小時只警告）、
  overtime（平日 2h×1.34 + 2h×1.67；休息日 2h×1.34 + 6h×1.67 + 4h×2.67；例假日與國定假日 ×2）、
  late（**預設關**，寬限 10 分，按分鐘或固定額）、leave_pay_ratios（事假 0、病假 0.5、特休／公假／婚喪 1）、
  bonus（每季出勤 ≥ 60 天 → 天數 × 200；特休／公假視同出勤；季末後第 2 個月隨薪資發；可依季覆寫門檻）、
  payday（每月 5 號）。**讀不到一律回預設**，不會因為設定壞掉變成另一套規則。
  ⚠ **一律用 service role 讀**（`loadPayrollSettings(createServiceClient())`）：migration-2.60 之後登入者的連線讀不到 `payroll.*`
  （員工不該看到比例、上限、門檻），用錯連線會安靜地拿到預設值。傳到瀏覽器前只挑那一頁要用的欄位。
- 勞基法的倍率其實是 1⅓／1⅔，預設放 1.34／1.67（業主原話 1.33／1.66 是口語，四捨五入方向要對）。

**排班**（`lib/payroll/schedule.ts`）：
- `shift_templates` 班別範本：名稱、短名（格子上顯示）、起訖、休息分鐘；`end_time <= start_time` = 跨日班；
  **不刪只停用**（舊班表還指著它）。裕民種一筆「日班 08:00–17:00 休 60」；餐飲分公司自己加早／午／晚。
- `schedule_entries`：某人某天排哪個班，一天可多筆（兩頭班），範本或自訂時間二擇一，可綁案件、備註。
  `setDayScheduleAction` 是**整天覆寫**（先刪再寫）；`fillWeekScheduleAction` 只填還沒排的日子；
  `copyWeekScheduleAction` 把上週有排班的人整週覆寫到本週。
- **同一個人不能連續排超過 6 天**（`tooLongRun()`，跨週跨月一起看；三個寫入動作都擋）。休息日來上班照樣可以打卡，只是班表不能排。
- 週一起算（`weekStartOf`）。格子表頭帶假日名稱、週末／假日灰底。
- 排班是遲到判定與季滿勤的基準線；排了班的日子一律算平日（Phase C 的 `dayTypeFor` 要多吃這個參數）。
- **排休**（`day_off_requests`，migration-2.42）：員工在班表排出來**之前**標「這天不能上」，跟請假是兩回事
  （排休 = 給排班者的提醒、不簽核、不影響薪資；請假 = 班表已排、事後不能來、走簽核鏈）。
  員工在 `/attendance` 的「排休」迷你月曆點日期標／取消；只能標未來、還沒排班的日子（已排班要休走請假）；
  每月上限、截止日、至少提前幾天在 `payroll.day_off` 設定（預設都不限）。排班格子上顯示「休」，
  硬要排會再問一次；快速排班自動跳過排休日。2026-09-26 Evelyn 拍板：不用核准、裕民也開。
  2027-01-01 起，要自己排班的日薪人員不顯示排休（見下面「自己排班」），標過的日子會帶進他的預設班表。

**日薪人員自己排班、改班**（migration-2.70，2027-01-01 只在測試站）：
- 規則在 `lib/payroll/shift-plan.ts`（純函式，有測試），資料在 `lib/shift-plan/`；本人在 `/attendance/plan`，主管在 `/day-check?view=plans` 與 `/day-check/plan/[userId]`。
  誰確認誰跟出工核對同一套（`lib/day-check/checker.ts` 的 `personIMayConfirm()`）。開關是 `payroll.day_off.self_plan`（預設開）；月薪人員不用排。
- **送出**（`shift_plans`，一人一個月一張）→ 主管確認才把班寫進 `schedule_entries`；等確認時本人不能改，要請主管退回。可以排這個月（從今天起）到後兩個月。
  預設帶週一到週六、扣掉國定假日與標過的排休。擋：一週 7 天都排（國定假日放假不算休息的那一天）、連續超過 6 天（跨月一起看）；國定假日上班要本人勾同意。
- **改班**（`shift_changes`）：確認過的月份，一方提出、另一方同意才改 `schedule_entries`；同一天只能有一筆在等。加一天也要過上面的規則，等同意的當作會通過一起算。
- **「那天有沒有排班」只有一個答案**：`loadPlanBook().off()`。確認過的月份，沒排的日子就是沒排班；沒確認過的，那一週有排班、那天沒排才算。
  出工核對、月結（國定假日沒排不給假日工資）、請假（沒排班的日子不算天數）、加班單（沒排班來上班 = 假日加班，加上那天滿 7 天 = 例假）都看它。
- **辦公室的排班表不能繞過**：確認過的日子只能改班別與案件，快速排班與複製上週會跳過。

**加班單與補休**（`lib/overtime/`，migration-2.61，2027-01-01 只在測試站）：
- 三關：直屬主管（`employees.supervisor_id`；現場人員沒登記 → 全部工地主任）→ 協理（`duties` 有 `deputy`）→ 核定人。
  誰能簽只有 DB 的 `overtime_signers()` 一份，**簽的當下才查**；沒人可簽、或同一個人已經簽過的關跳過；核定人任何一關都能直接核定。
- 檢查規則在 `form.ts`（純函式，前端表單與 server action 共用）：上班時間內不能申請、例假不能、時段不能重複、
  一天上限（平日 4、假日 12，可設定）、每月上限（國定假日不計）、補單幾天內、補單要有完整的打卡。
- 讀取都在 `data.ts`、一律 service role，**頁面或 action 要先驗權限**：看全部人要 `overtime.all`，結清要 `payroll.money`。
- 接到出勤：`clockDays()` 多吃 `forms`（那天核准的單）→ 單子時段裡實際有打卡的才算加班；現場 18:00 後才下班的照舊自動算，
  辦公室沒有單子不算、標 `noForm` 給會計看。**出勤登記存的時數才算數**，加班單只是建議值。
- 補休幾小時**不存**：`compLedger()` 每次從 `attendance_days.ot_hours`（換補休的那幾天，從新制開始的月份算起）、補休假單、`comp_payouts` 算。
  先加先休；只能用同一年、休假那天以前的加班；簽核中的假單先佔時數。過期（隔年）不能再休，由 `settleOverdueComp()` 自動改發加班費（開月結／加減項／補休餘額時跑，正式站每晚排程也跑）。
- 結清 `settle_comp()`：照加班那天的月薪 ÷30÷8 × 平日加班倍率 × 剩下的比例，寫成一筆「未休補休工資」進第一個還沒鎖的月份。
  有補休假單在簽核中不能結清；**刪掉那筆加減項，時數就還回去**。

**預支與津貼**（`lib/requests/`，migration-2.62，2027-01-01 只在測試站）：
- 一張表 `hr_requests`（`kind` = advance／allowance）＋簽核 `hr_request_approvals`；三關會計（`duties` 有 `accountant`）→ 協理 → 核定人，
  誰能簽由 DB 函式決定、簽的當下才查，**工地主任的帳號一律不算**。
- 規則在 `payroll.requests`（`RequestRulesSchema`，預設全部 0／不開放，**實際數字不進 repo**）；
  沒有 `payroll.money` 的人，薪資規則頁拿到的是空的那一份，操作紀錄也看不到這個設定的改動。
- 純函式：`advance.ts`（上限、還款計畫、改這一期）、`allowance.ts`（資格、金額、介紹獎金三段）。
  `allowance.ts` 的結果有 `tell`：true 的原因可以直接給員工看，false 一律換成 `NOT_ELIGIBLE`。
- 錢的落點是 `pay_month_items.request_id`：預支按「已匯款」後排進每個月的扣款，津貼核准後進第一個還沒鎖定的月份。
  有 `request_id` 的列在加減項不能改刪，要回申請單；「預支、借支、預借」也不能再當加減項的名稱。
- 證明檔在私有 bucket `hr-files`，一律由伺服器簽 5 分鐘的連結；每日備份有包含。

**請假與特休**（`lib/leaves/`，migration-2.64／2.65，2027-01-01 只在測試站）：
- `rules.ts` 是純函式（假別、天數、上限、給薪、特休餘額），`data.ts` 讀資料，`close.ts` 給月結用。畫面與 server action 用同一套 `checkLeave()`。
- 假別照薪制分兩套：日薪 臨時不能來／生病／工傷／留職停薪（換日子休用排休，不填假單）；月薪 特休、補休、病、事、婚、喪、產、留停、其他。
  寫「其他」的由會計先判定（`classify_leave()`），判定完才輪到主管簽；判定後超過天數的只能退回（`over_limit`）。
- 簽核跟加班單同一支 `overtime_signers()`：直屬主管 → 協理 → 核定人，沒有人可簽的那一關跳過。
- **送單、判定、簽核、取消、撤銷、復職、記扣薪全部走資料庫函式**（只給 service role）；登入者只讀得到自己的假單，
  看全部的要有 `leaves.all`（預設辦公室助理、審閱人、核定人）。**工地主任讀不到別人的假別與事由**，輪到他簽的由伺服器給。
- 上限與給薪比例在 `payroll.leave_limits`／`payroll.leave_pay_ratios`，只有看得到薪資金額的人能看能改；
  員工畫面只有「特休剩幾天」，沒有其他上限與比例。證明檔在 `hr-files`，5 分鐘連結。
- 核准 → 整天的假寫進 `attendance_days`（`source = 'leave'`、0 天、備註假別）；會計已經記過的那天只補備註；鎖定的月份跳過。半天、幾小時的假不寫，月結會列出來請人看。
- 扣薪**不自動**：假單上算出照法令最多可扣多少（`leaveCuts()`，月薪 ÷ 30），會計按「記扣項」才進加減項（`leave_cuts`）；沒記的月結前會列出來。
- 留職停薪：底薪、打卡、漏登提醒看 `loadStops()`；那段期間不能打卡，會計登記復職日（`return_leave()`）就從那天開始算薪。
  核准時通知會計辦勞健保（`stop_insurance`）；復職前 7 天、前 1 天通知本人與會計（`stop_return`，每晚排程，`lib/leaves/stop-reminder.ts`）。
- 特休餘額 `annualBalance()`：`lib/leaving/annual.ts` 的年資算法＋簽核中的假單先佔天數。日薪人員的特休還沒算。

**離職與曠職**（`lib/leaving/`，migration-2.63，2027-01-01 只在測試站）：
- 一張表 `leavings`（`kind` = apply 本人提出／fire 曠職）；`status` open 交接中 → left 已離職，或 withdrawn 撤回。
  **本人簽名送出就生效，三關（會計 → 協理 → 核定人）是簽收、不是核准**，`step` 只記等誰簽收，不擋離職。
- 員工的入口在 `/me/leaving`（不出現天數規定與金額）；`/leaving` 給辦公室、審閱人、核定人，**工地主任一律沒有**。
  讀取走 service role，`/leaving/[id]` 自己擋：輪到簽收的、簽過的、`canHandleLeaving()`（登記的會計或有 `payroll.money`）。
- 最後上班日的隔天自動結清：`closeDueLeavings()`（開離職、月結、加減項時跑，正式站每晚排程也跑）→ DB 函式 `close_leaving()`：
  停用員工與帳號、沒休完的特休（月薪 ÷ 30 × 天）與補休加進最後一個月、沒扣完的預支集中一次扣、簽核中的申請退回。
  那個月已鎖定就進下一個還沒鎖的月份。**日薪人員的特休還沒算**（2027 年起再導入）。
- 特休在 `annual.ts`：勞基法 38 條，照到職日一年一輪；已休 = 特休假單＋出勤備註「特休」（同一天只算一次）＋人員管理填的上線前天數。
  沒有到職日 → 算不出來，畫面會提醒，不會當 0 天。
- 曠職看出勤登記備註「曠職」：連續 3 個工作日（沒登記、沒排班、假日不中斷），或一個月內 6 天，30 天內要處理。`fire_employee()` 一次做完登記、扣薪、結清。
- **有排班、沒來也沒請假**（`noShowDays()`／`loadNoShows()`，`lib/day-check/no-show.ts`）：曠職分頁列出來，會計按「記成曠職」或寫原因「有正當理由」。
  沒處理之前，月結就先把那一季的績效獎金停發並寫出是哪幾天。
- 撤銷 `undo_leaving()`：恢復在職、拿掉結清的加減項、預支照原本每期重排；已鎖定的月份、已退回的申請不動。
- 標成離職、停用／啟用帳號（人員管理、帳號管理）也限 `canHandleLeaving()`，擋在 `setAccountActive()` 與 `updateEmployeeAction()`。

**證照、進修與員工守則**（`lib/certs/`，migration-2.66，2027-01-01 只在測試站）：
- `/certs` 每個人都有「我的」：上傳證照、簽約定書、看守則並簽名。待處理／員工證照／守則簽認只給 `certAccess()` 有值的人：
  `"manage"`＝登記的會計或有 `payroll.money`，`"view"`＝登記的協理（只看、**看不到體格檢查報告**）。工地主任一律只有自己的。
- `employee_certs` 一張一列：`status` sign 待簽約定書 → upload 待上傳 → review 等會計確認 → filed 已歸檔，或 rejected 退回。
  公司送訓由會計登記；**只有專業進修、公司有付錢的才約定服務年數**，法定安衛與一般在職訓練不能約定、也不繳回。
- 年數門檻與到期前幾天提醒在 `payroll.training`（預設 0＝還沒設定，登記時會擋；**實際數字不進 repo**）。登記當下的年數寫進那一列，之後改設定不影響。
- 服務沒滿就離職：`trainBack()` ＝ 費用 × 還沒做滿的月數 ÷ 總月數，併進離職自動結清（`close_leaving()` 的 `train`）。
  公司的原因離職在離職單勾「不用繳回」；離職後可以改扣多少、其餘哪天還清（`set_leaving_train()`）。
- 檔案在 `hr-files`，網址是 `/certs/[id]/file/[n]`，每次點都重新檢查身分再轉到 5 分鐘連結。
- 到期提醒 `remindExpiringCerts()`：只通知本人與會計，每張只提醒一次；開證照頁時跑，正式站每晚排程也跑。
- 守則 `handbooks`（`version` 是日期，最新一版有效；一行一條、`#` 開頭是標題，內容在資料庫不在 repo）。發布新版 → 每個人重新簽；
  `handbook_signs` 一人一版一筆，沒帳號的人由會計登記紙本。還沒簽的人在首頁與打卡頁最上面看得到提醒，**不擋打卡**。

**日薪職等、年度總表、投保公司、遲到扣薪**（migration-2.67，2027-01-01 只在測試站）：
- 權限 `payroll.totals`（薪資總表與職等）：預設只有核定人；在人員管理登記成會計或協理的人**由 DB trigger 自動開通**
  （`sync_duty_pay_perm`，工地主任除外；拿掉登記就收回），所以會計、協理看得到每月／年度總表與每個人的薪資單，看不到加減項與月結。
- **職等** `grade_changes`（`lib/payroll/grades.ts` 純規則、`grades-data.ts`）：`/staff/grades`。現在的職等 = 最近一次核定的那一筆；
  登記的協理提出、核定人核定或退回，核定人也可以直接調。職等**只是職稱、不會動薪水**；「日薪對應第幾級」是拿日薪去對級距算出來的參考。
  級距（起點、每級差、滿幾個月提醒）在 `payroll.grades`，預設 0＝還沒設定，**實際數字不進 repo**。
- **調薪通知**：改薪制存檔後，系統送一則站內消息給本人（第一次設定、金額沒變、往前補登的不送），視窗上同時給一段可以複製的文字。
  公司通知在 `/me` 最上面，按「知道了」＝把那則消息標成已讀。
- **年度薪資總表** `/payroll/yearly`（`year.ts`、`year-data.ts`，CSV 在 `yearly/csv`）：鎖定的月份讀快照，最近 3 個沒鎖定的月份即時試算，更早的標「還沒結算」。
  「依發薪日」= 前一年 12 月到當年 11 月的薪水（發薪日落在當年），「依工作月份」= 當年 1–12 月。依公司分組，年中換公司的人兩家各一列。
- **投保公司** `insured_companies`（`insured.ts`）：一人多筆、`from_on` 一律每月 1 日；沒有紀錄 = 名冊上的公司。
  薪資單、月結、總表的公司都看那個月月底保在哪一家（`insuredCompanyOn`）。寫入走 `set_insured_company()`，已鎖定的月份不能換。
- **遲到扣薪**（`late.ts`、`late-data.ts`）：只算月薪人員，照打卡比規定上班時間；請假、假日、週末不算。一個月 `free_times` 次、
  每次 `free_each` 分鐘以內不扣，超過就扣掉寬限後照分鐘扣。加減項頁列出來，**會計按「記扣項」才會扣**（`add_late_cut()`，一人一個月一筆）；
  全勤、績效獎金由會計自己在加減項拿掉。日薪人員只在出勤登記標遲到幾分。
**出工核對、補打卡、改出勤留原因**（migration-2.68，2027-01-01 只在測試站）：
- 規則都在 `lib/day-check/rules.ts`（純函式，有測試），資料在 `data.ts`，`/day-check`。**確認才寫進 `attendance_days`**（`source = 'punch'`），
  不是打完卡自動記；同一份線索（`lib/payroll/attendance-sources.ts`）也給出勤登記用，兩邊算出來一定一樣。
- **誰確認誰**（`canConfirm()` 與 DB 的 `day_checkers()` 要一起改）：有登記直屬主管 → 那一位；沒登記的工地人員 → 工地主任；沒登記的辦公室人員 → 能點名的人；
  核定人都可以；自己一律不行。權限 `mod.day-check`：主任、辦公室助理、核定人預設有，登記成別人主管的現場人員（領班）由 trigger 自動開、取消就收回。
  領班只看得到自己帶的人，也看不到「各案場工數」。
- **補打卡** `punch_requests`：本人送（31 天內），`decide_punch_request()` 核准時才寫 `attendance_events`；放不放得進去看 `punchFits()`。
- **回報合不合格**：`field_reports.passed` 只有 service role 能寫（trigger 擋）；沒人看過 = null，有寫說明就算合格。
  本人改過、或之後補了回報／日誌 → `refreshReported()` 重算那天出勤的 `reported`。
- **出勤的寫入一律走 `save_attendance()`**：打卡上線且月份在新制之後，改已記的內容、或第一次記就跟打卡不一樣（`oddEntry()`）都要原因，寫進 `attendance_fixes`。
  只改備註不用。已鎖定月份才核准的假 → `attendance_fixes` 一筆 `todo`，重新開啟後改了就自動結掉。
- **「要處理的」**（畫面當下算，不存）：該來沒來（只提醒，曠職由會計在出勤登記記備註「曠職」，離職的曠職計算看這個字）、沒排班來上班、例假來上班；
  後兩種主管按過的決定存 `duty_decisions`（核准、改班＝補進班表、知道了）。
- **確認之後加班單才核准**：`refreshOvertime()` 照單子重算那天的加班，只加不減；會計自己登記的不動，月結前列出來請人核對。
- **月結前要看過的日子**（`MissingDay.why`）：沒有出勤紀錄、有打卡還沒確認、整天假卻有打卡、備註「請核對」，會計打勾看過才能鎖定；清單變了要重新看。
- **國定假日沒排班**：那一週有排班、那天沒排 → 日薪人員不給假日工資（`offHolidaysOf(..., unplanned)`），整週都沒排班照舊給；月結前列出來。
- **下包廠商** `field_reports.subs`、`daily_logs.manpower.sub_vendors`（`lib/logs/sub-vendors.ts`）：主任、領班才會問；日誌併回報時一起帶入，PDF 有一張表。

**線上報到與員工基本資料**（migration-2.69，2027-01-01 只在測試站）：
- 規則在 `lib/onboarding/rules.ts`（純函式，有測試），誰能做什麼在 `access.ts`，加密在 `seal.ts`，`/join` 的門鎖在 `join.ts`，資料在 `data.ts`。
- **流程**（`onboardings.status`）：fill 本人填 →（returned 退回補）→ review 等審核 → approve 等核定 → arrive 等到職 → done；沒來是 no_show。
  核定時才開帳號（角色依核定內容，啟用），到職前登得進來、**打不了卡**（`notArrivedYet()`）。「確認到職」走 `arrive_onboarding()`，
  一次寫進名冊、薪制、職等、投保公司、基本資料、證照、守則簽認，然後把報到那一列的個資清空，不留第二份。
  沒來報到：資料、檔案、簽名、帳號都刪掉，只留姓名和錄取的單位。
- **報到連結** `/join/[token]`：開到預定到職日、至少 7 天；要輸對手機末 4 碼，錯 5 次鎖住（資料庫那一列先鎖再加次數，換手機也一起算）。
  輸對之後發 httpOnly cookie，換手機要重新輸入。送出後連結就打不開內容。proxy 把 `/join` 列為公開頁，不能放任何其他人的資料。
- **誰看得到什麼**（`onboardingAccess()`）：`mod.onboarding` 預設給辦公室助理、審閱人、核定人，但一般助理只看得到進度（姓名、單位、到職日、加保）；
  登記的協理能審核、核薪，看得到本人填的，**看不到健康資料**；會計與可處理薪資的人看得到全部、做到職之後的事；核定人核定。**工地主任一律進不來**。
- **加密**：身分證號碼、薪水帳戶、血型與疾病放 `secret`（AES-256-GCM），金鑰在 Vault 的 `hr_data_key`。畫面預設只露末 4 碼，
  按「看完整內容」才解開，並記進 `private_views`。姓名、生日、地址、電話、聯絡人沒有加密；證件照片在 `hr-files`（私有），由 server 檢查權限後才給短時間的連結。
  新增要加密的欄位：加進 `SECRET_KEYS`，不要放進 `form`。
- **文件**（`hr_documents`）：會計在「報到文件」改、發布就是新的一版；簽過的人連到他簽的那一版。`{公司}{姓名}{單位}{職稱}` 顯示時才代入。
  全文不進 repo，新環境要從網頁貼上。
- **本人改資料**（`detail_edits`）：會計確認才生效；改薪水帳戶一定要附新的存摺封面，而且會計要先打「原本留的電話」確認、打勾才按得下去。
  姓名、身分證、生日、學歷本人不能改。換帳戶、確認、退回都會通知。
- **急救資料** `/day-check/first-aid`：`canSeeFirstAid()` = 工地主任、會計、可處理薪資的人、核定人；**先寫紀錄再顯示**，不能匯出。
- 加保三件（勞保當天、健保 3 天、勞退 7 天內）由會計打勾，只是提醒，沒有跟勞保局連線。

- 出勤登記的「休息日／例假」標示：`weekMark()`（日薪＝這一週第 6、第 7 天上班，月薪＝週六、週日），只提醒、不算錢。

**工時對帳引擎**（`lib/payroll/work-hours.ts`，純函式、17 個測試；資料層 `work-hours-data.ts`）：
- 配對：`attendance_events` 依時間序 clock_in → clock_out；連兩個上班卡＝前一段「沒下班卡」、沒開著的下班卡＝「沒上班卡」、
  相隔 > 18 小時＝兩邊都漏卡。**配不起來不猜**，列異常連到既有補登。工作段歸屬「上班那天」（台灣日界），跨午夜晚班不會被切。
- 每天：扣休息（有排班照班別休息分鐘總和；沒排班用「單段超過 N 小時扣 M 分」）；日型別＝有排班一律平日，
  否則 `dayTypeFor`；平日超過每日正常工時的部分依 `weekday_tiers` 分段（超出分段沿用最後倍率）、休息日全部進
  `rest_day_tiers`、例假日／國定假日整天 × `holiday_multiplier`；加班分鐘先依 `ot_unit_minutes` 無條件捨去。
- 遲到＝第一筆上班卡晚於排定上班＋寬限（超過就從排定時間起算全部分鐘）；早退＝最後下班早於排定下班；
  缺勤＝有排班、沒打卡、沒有核准的假。請假時數＝核准假單與該日的重疊小時，上限每日正常工時。
- 月彙總：排班天／出勤天／各倍率時數／加班合計對照每月上限（只標記）／遲到次數與分鐘／缺勤／各假別時數／異常。
- **只算時數 × 倍率，不算錢**；月結（Phase D）才乘時薪。

**桌機導覽列**：2026-09-26 的「人事 ▾／更多 ▾」下拉版，2026-12-10 換成兩層分區（現場／工務／人事），
見「功能清單、權限、站內連結」節的「導覽列」。沒變的：Logo 文字 md 只放徽章、lg 起「裕民工務」、xl 起全名；
姓名／公司區塊 xl 才顯示，之前用小頭像。純 CSS 斷點，不量寬度。實測 768／1024／1280 都不重疊。

**明確不做**（先講清楚）：勞健保**申報**、所得稅扣繳、薪轉檔不在範圍。
（勞健保的「查級距帶自付額」2026-11 改為要做，見上方 D2；月結留手動加減項。）

## 已知待辦（大方向）

- 人事／薪資 Phase B–E（見上節）；動工前要 Phil 確認的都已在 2026-09-26 拍板（見 decisions.md）

- **模組化**：地基（功能清單、權限模型、導覽列由清單產生、共用連結）2026-12-07 完成，migration-2.48 於 2026-12-13 套上正式站。
  「全部功能」卡片頁 2026-12-08、導覽列改版（電腦兩層分區、手機 4 格＋「全部」、請假歸人事）2026-12-10 提前做好，
  2026-12-13 一起進了 `main`（正式站）。
  接下來：2027-01 介面改版（把卡片頁變成登入後的首頁、申請開通、通知依功能分組）、共用頁面外框（`docs/PAGE-SHELL.md`）、
  （各功能的頁面／操作／寫入 RLS 改成問權限、可以對個人開關：2026-12-31 完成，migration-2.59，只套測試站）
- **財務系統**：第 1 步（原樣接，模擬資料）2026-12-13 在測試站完成，migration-2.49 **只套測試站**。
  接下來：畫面一頁一頁換成裕民的設計、跟案件／廠商／出勤對接（第 2 步）、真實資料匯入。上正式站前要決定的事列在 `docs/FINANCE.md` 最後一節
- **投標估價**：第 1 步 2026-12-21 在測試站完成，migration-2.52 **只套測試站**。接下來：NAS 資料夾掃描與路徑、查詢畫面、得標自動開案、畫面換成裕民的設計。見 `docs/BID.md`
- LINE 整合（Phase 5）：**通知推播已上線（2026-07，見 docs/LINE.md）**；LIFF 打卡未做
- LINE 訊息額度觀察：免費方案 200 則/月，試用期後視用量決定是否升級中用量（NT$800/月）
- 離線送出「日誌」（打卡與現場回報已有前景排隊；日誌還沒有）
- work_item_library 跨案工項詞典（Phase 3 構想）
- 登入頁仍顯示「POC 試用」字樣，正式命名後要改

（註：批簽、複製日誌、工項搜尋等舊 TODO 已完成 — decisions.md 各 Phase 的
「已知限制」是當時的快照，不要當成現在的待辦清單。）
