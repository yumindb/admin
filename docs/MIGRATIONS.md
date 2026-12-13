# Supabase Migration 執行順序

新環境或重建時依此順序跑;現有環境只跑沒跑過的。所有檔案都冪等(可重複跑)。

| # | 檔案 | 用途 | 狀態 |
|---|------|------|------|
| 1 | [`schema.sql`](schema.sql) | 6 張表 + enum + RLS + auth trigger | 必跑 |
| 2 | [`fix-auth-3.sql`](fix-auth-3.sql) | 修 auth.users 8 個 token 欄位 NULL → '' (新版 Supabase 必要) | 若手動 INSERT auth.users 後失敗才跑 |
| 3 | [`seed-accounts.sql`](seed-accounts.sql) | 建 3 個 POC 帳號(office / supervisor / owner)| POC 環境跑 |
| 4 | [`storage.sql`](storage.sql) | 建 daily-photos + signatures bucket | 必跑 |
| 5 | [`migration-2.1.sql`](migration-2.1.sql) | daily_logs 加 extra_items + unsigned_items jsonb | 必跑 |
| 6 | [`migration-2.2.sql`](migration-2.2.sql) | daily_logs 加 vendor_notices text | 必跑 |
| 7 | [`migration-2.3.sql`](migration-2.3.sql) | daily_logs 加 current_stage approval_stage(四關正式流程,取消 auto-pass) | 必跑 |
| 8 | [`migration-2.4.sql`](migration-2.4.sql) | daily_logs 加 pdf_path + 建 daily-log-pdfs bucket(核定後自動產 PDF) | 必跑 |
| 9 | [`migration-2.5.sql`](migration-2.5.sql) | approval_stage enum 加 'fill'(填表人簽名) | 必跑 |
| 10 | [`migration-2.6.sql`](migration-2.6.sql) | user_role 加 'field_assistant'(現場人員)+ profiles.is_active 停用旗標 | 必跑 |
| 11 | [`migration-2.7.sql`](migration-2.7.sql) | field_reports 表(現場回報)+ field_report_status enum + RLS | 必跑 |
| 12 | [`migration-2.8.sql`](migration-2.8.sql) | daily_logs.photos 從 `string[]` 轉成 `[{path, caption}, ...]`(每張照片可填說明) | 必跑(已有資料時) |
| 13 | [`migration-2.9.sql`](migration-2.9.sql) | daily_log_revisions 表(送出後編輯的 audit trail)+ RLS | 必跑 |
| 14 | [`migration-2.10.sql`](migration-2.10.sql) | role-based RLS(取代 POC `poc_authenticated_all`)+ daily_log_revisions 收緊只 INSERT + storage 翻 private + path 限定 `auth.uid()/...` + signed URL 流程 | 必跑(取代 storage.sql 的舊 policy) |
| 15 | [`migration-2.11.sql`](migration-2.11.sql) | daily_logs 加 `pdf_status` enum + `pdf_error` text(讓 PDF 背景生成的 generating / failed 狀態能在 UI 透明顯示)| 必跑 |
| 16 | [`migration-2.12.sql`](migration-2.12.sql) | cases.company / profiles.company 補成 3 家正式公司名 + default 改為「裕民工務企業有限公司」| 必跑(若有舊資料) |
| 17 | [`migration-2.13.sql`](migration-2.13.sql) | 合約外/未簽約升等為 case_work_items(work_item_type 加 'extra'+'unsigned';case_work_items 加 quote_status/contract_signed_at/contract_note/created_by) | 必跑 |
| 18 | [`migration-2.14.sql`](migration-2.14.sql) | 開放 site_supervisor INSERT case_work_items(限 item_type IN ('extra','unsigned'))— 解 2.13「新增臨時項 RLS 擋」 | 必跑(配 2.13) |
| 19 | [`migration-2.15.sql`](migration-2.15.sql) | field_reports 加 office_staff/owner DELETE policy(限 status='pending'/'archived')— 配 2026-05-08 業主回饋:辦公室助理可定期清掉處理過的回報 | 必跑 |
| 20 | [`migration-2.16.sql`](migration-2.16.sql) | extra_contracts 表(以「合約」為單位的追加合約)+ case_work_items.extra_contract_id FK + RLS;舊 'extra' 工項自動轉成單品項合約。配 2026-05-08「合約外 → 追加合約」需求 | 必跑 |
| 21 | [`migration-2.17.sql`](migration-2.17.sql) | login_attempts 表(登入速率限制)— 3 次失敗 15 分鐘鎖,配 2026-05-11 健檢 A5 | 必跑 |
| 22 | [`migration-2.18.sql`](migration-2.18.sql) | signatures bucket SELECT 收緊(只讀自己 folder)— 配 2026-05-11 健檢 B4(縮小) | 必跑 |
| 23 | [`migration-2.19.sql`](migration-2.19.sql) | audit_logs 表 + trigger(profiles / case_work_items 財務欄 / extra_contracts)— 配 2026-05-11 健檢 B1 | 必跑 |
| 24 | [`migration-2.20.sql`](migration-2.20.sql) | cases 加 lat / lng numeric(9,6) + geofence_radius_m int default 200(GPS 打卡基礎)| 必跑 |
| 25 | [`migration-2.21.sql`](migration-2.21.sql) | attendance_events 表(上下班打卡事件)+ RLS(read-all + insert-own,不可改/刪)| 必跑 |
| 26 | [`migration-2.22.sql`](migration-2.22.sql) | daily_logs / field_reports 加 submit_lat/lng/accuracy_m/distance_m/within_geofence(隱式 GPS 戳記)| 必跑 |
| 27 | [`migration-2.23.sql`](migration-2.23.sql) | leave_requests + leave_approvals 表(請假流程,簽核鏈依申請人 role 自動往上送)+ RLS | 必跑 |
| 28 | [`migration-2.24.sql`](migration-2.24.sql) | daily_logs 加 DELETE audit trigger(配「卡住日誌強制處理」功能,留證據誰刪了哪份日誌)| 必跑 |
| 29 | [`migration-2.25.sql`](migration-2.25.sql) | login_attempts 加 user_agent + ip(登入紀錄管理頁 /reports/logins)| 必跑 |
| 30 | [`migration-2.26.sql`](migration-2.26.sql) | attendance_events 支援辦公室補登(source 加 'manual'、lat/lng 可空)| 必跑 |
| 31 | [`migration-2.27.sql`](migration-2.27.sql) | LINE 通知:line_bindings(綁定碼流程)+ notification_queue(推播佇列)+ RLS(見 [`LINE.md`](LINE.md))| 必跑 |
| 32 | [`migration-2.28.sql`](migration-2.28.sql) | LINE 通知偏好:line_bindings 加 notification_prefs jsonb(白名單制分類開關,/staff 設定)| 必跑 |
| 33 | [`migration-2.29.sql`](migration-2.29.sql) | 核定關雙簽名:daily_logs 加 approve_signatures(兩位 owner 都簽才完成;race 用 compare-and-set)| 必跑 |
| 34 | [`migration-2.30.sql`](migration-2.30.sql) | 儀表板警示「先不理」:dashboard_dismissals(per-user、7 天後自動再提醒)+ RLS | 必跑 |
| 35 | [`migration-2.31.sql`](migration-2.31.sql) | 撤回核定:log_approvals 開放 office_staff/owner 寫「approve 關 + decision=rejected」的紀錄(順帶修好助理強制退回核定關日誌時軌跡寫不進去的洞)| 必跑 |
| 36 | [`migration-2.32.sql`](migration-2.32.sql) | 資料清理:daily_logs.photos / field_reports.photos / log_approvals.signature_url 裡的 signed URL 收斂成 storage path(程式端已於同批修好,這支只清既有資料)| 建議跑(不跑不會壞,只是資料肥) ✅ **production 已於 2026-08-16 執行**(Supabase MCP `apply_migration`,已驗證 3 欄位 signed URL 歸零;原值 119 筆備份在 `_backup_migration_2_32`,RLS 鎖住,穩定一陣子後可刪表)|
| 37 | [`migration-2.33.sql`](migration-2.33.sql) | 站內消息:app_messages 表 + RLS(只讀自己、只能標自己已讀;寫入限 service-role)— 簽核意見要在 App 裡跳出來,不必綁 LINE | 必跑 ✅ **production 已於 2026-08-04 執行**(Supabase MCP `apply_migration`,已驗證:RLS on、2 policies、4 indexes)|
| 38 | [`migration-2.34.sql`](migration-2.34.sql) | 系統設定表 app_settings(key-value + audit trigger)+ 核定雙簽開關 `approval.dual_sign_enabled`(種入 **false** — 第二位核定人未到職);寫入限 service-role,UI 在 /staff | 必跑 ✅ **production 已於 2026-08-04 執行**(值 = false;同批把 19 份卡在核定關的日誌回填為已核定,見 decisions.md)|
| 39 | [`migration-2.35.sql`](migration-2.35.sql) | 新角色「審閱人」:`user_role` enum 加 `reviewer`。**只有這一行,要先單獨跑完** — 新 enum 值不能在同一個 transaction 裡被 2.36 的 policy 使用 | 必跑(先) ✅ **production 已於 2026-09-13 執行**(enum 列出 5 個值含 reviewer)|
| 40 | [`migration-2.36.sql`](migration-2.36.sql) | 審閱關:log_approvals 的 review 關 INSERT 改給 reviewer、daily_logs 加 `logs_reviewer_stage_update`(只能動停在 review 關的日誌)、profiles 讀取加 reviewer、app_settings 種入 `approval.review_stage_enabled` = **false**、刪掉 `approval.dual_sign_enabled` | 必跑(2.35 之後) ✅ **production 已於 2026-09-13 執行**(app_settings 只剩 approval.review_stage_enabled=false,dual_sign 已刪)|
| 41 | [`migration-2.37.sql`](migration-2.37.sql) | 審閱改成「加簽」(跟流程無關):拿掉 2.36 的 `logs_reviewer_stage_update` policy 與 `approval.review_stage_enabled` 設定。保留 reviewer 寫 review 關紀錄的 policy 與 profiles 讀取 | 必跑 ✅ **production 已執行**(2026-09-26 經 Supabase MCP 唯讀驗證:daily_logs 只剩 logs_read_all / logs_office_write / logs_supervisor_write 三條 policy,app_settings 為空表)|
| 42 | [`migration-2.38.sql`](migration-2.38.sql) | **資安緊急修補**(2026-09-26 健檢,細節見 [`SECURITY.md`](SECURITY.md)):profiles 只准一般使用者改自己的姓名/電話(原本可以把自己 role 改成 owner)、handle_new_user 不再信任註冊者自帶的 role(一律建成停用的現場人員,/staff 會覆寫)、current_user_role() 擋停用帳號、拿掉 daily-log-pdfs 的 3 條 POC 全開 policy、日誌狀態守門 trigger(只有核定人能核定、主任不能改/刪已核定)、function EXECUTE 權限收斂、照片/簽名 bucket 大小與類型上限。還原腳本:[`migration-2.38-rollback.sql`](migration-2.38-rollback.sql)(套用前從正式站讀出的原始定義) | 必跑 ✅ **production 已於 2026-09-26 執行**(Supabase MCP,Evelyn 同意後;自我檢查通過;另用模擬角色 + rollback 驗證:升權 / 主任自己核定 / 改刪已核定 / 助理跳過核定人全部擋下,改姓名 / 送出中編輯 / 審核 / 撤回核定 / 核定仍正常;同日 /staff 新增 admin 帳號也正常)|
| 43 | [`migration-2.39.sql`](migration-2.39.sql) | 系統監控:request_logs(每次頁面 / 操作的耗時)+ error_logs(伺服器 / 資料庫 / 瀏覽器錯誤)+ 6 個 monitor_* 彙總 function(只給 service_role)+ 4 條效能索引(日誌 案件+日期、主任+日期、簽核人、工項 import_id)。寫入端見 `lib/monitor/`,頁面 `/system/*` | 必跑 ✅ **production 已於 2026-09-26 執行**(Supabase MCP;RLS on、authenticated 讀不到、service_role 可寫、索引與 function 都在)|
| 44 | [`migration-2.40.sql`](migration-2.40.sql) | **人事／薪資 Phase A**:`profiles.can_manage_payroll`(老闆授權助理看薪資)+ `has_payroll_access()` + `employee_pay_profiles`(薪制,append-only、只有本人與有薪資權限的人可讀、寫入限 service-role)+ `holidays`(假日行事曆,種入 2026 年 17 天)+ `app_settings` 種入 `payroll.*` 六組規則預設(勞基法一例一休倍率;遲到扣款預設關)。程式端 `lib/payroll/`,頁面 `/payroll/*`、`/staff` 的「薪制」按鈕。**沒跑也不會壞**:規則回預設值、薪制頁顯示「資料表還沒建立」 | 必跑 ✅ **production 已於 2026-09-26 執行**(Supabase MCP `apply_migration`,Evelyn 授權;先以強制 rollback 乾跑一次自我檢查再套。驗證:欄位在、has_payroll_access() authenticated 可執行 / anon 不可、兩張新表各 1 條 read policy、audit trigger 在、payroll.* 6 組、2026 假日 17 天)|
| 45 | [`migration-2.41.sql`](migration-2.41.sql) | **人事／薪資 Phase B 排班**:`shift_templates`(班別範本,種入「日班 08:00–17:00 休 60 分」;end <= start 代表跨日;不刪只停用)+ `schedule_entries`(某人某天排哪個班,可多筆 = 兩頭班,範本或自訂時間二擇一,可綁案件;同人同天同班別不重複)。RLS:範本全員可讀;班表本人 + office_staff / owner / site_supervisor 可讀;寫入限 service-role。頁面 `/schedule`、`/schedule/templates`,打卡頁「本週班表」卡。**沒跑也不會壞**:頁面顯示「資料表還沒建立」、打卡頁不顯示卡 | 必跑 ✅ **production 已於 2026-09-26 執行**(Supabase MCP `apply_migration`,Evelyn 授權;先乾跑 rollback 一次。驗證:兩張表各 1 條 read policy、日班種子 1 筆、no_dup unique index、updated_at trigger 都在)|
| 46 | [`migration-2.42.sql`](migration-2.42.sql) | **排休**:`day_off_requests`(員工在排班前標「這天不能上」;一人一天一列;本人可寫刪自己的,office_staff / owner / site_supervisor 可讀全部;不簽核)+ `schedule_entries` 加 audit trigger + `app_settings` 種 `payroll.day_off`(開放、每月上限 0 = 不限、截止日 0 = 不限、至少提前 1 天)。員工端在打卡頁「排休」迷你月曆;排班格子顯示「休」、存檔再確認、快速排班跳過。**沒跑也不會壞**:打卡頁不顯示排休卡、格子當沒人排休 | 必跑 ✅ **production 已於 2026-09-26 執行**(Supabase MCP `apply_migration`,Evelyn 授權;先乾跑 rollback 一次。驗證:3 條 policy、audit trigger、payroll.day_off 設定都在)|
| 47 | [`migration-2.43.sql`](migration-2.43.sql) | **請假代理人 + 請假單守門**:工地主任請假時指定一位現場人員代送施工日誌。`leave_requests.proxy_id`(不能指定自己)+ `daily_logs.proxy_for`(代理誰填)+ `is_log_proxy(主任, 日期, 要不要在代理期間)` / `has_proxy_duty()`(SECURITY DEFINER,只給 authenticated)+ 5 條**新增**的 policy:`logs_proxy_insert`(新建:日期在請假期間內、今天在代理期間含 3 天寬限)、`logs_proxy_update`(只看日期 — 退件過幾天也能改好重送)、`logs_proxy_delete`、`approvals_fill_proxy_insert`(只能掛在自己剛送出、在審核關的代理日誌)、`work_items_proxy_insert_unsigned`(代理期間新增未簽約)。代理人併現場回報**不開 RLS**,由 saveLogAction 驗完後用 service role 做。日誌守門 trigger:現場人員納入主任同一套規則 + 代理人只能改草稿 / 退件 + 新增時關卡要對得上狀態(主任也適用)+ 主任不能標代理。**請假單守門 trigger(新)**:新假單的角色 / 簽核鏈 / 第一關依申請人實際角色核對、只能簽核中、最多 30 天;送出後內容不能改;狀態只能照流程走(申請人取消、當關的人通過 / 核准 / 退回);代理人只有申請人或辦公室 / 老闆能改 — 補上 SECURITY.md 第二批「申請人可以把自己的假單改成 approved」。原有 policy 一條都沒動。還原腳本:[`migration-2.43-rollback.sql`](migration-2.43-rollback.sql)(代理人設定先備份再清空、欄位保留)。**沒跑也不會壞**:請假頁不顯示代理人欄、現場人員看不到代理入口 | 必跑 ✅ **production 已於 2026-09-27 執行**(Supabase MCP `apply_migration`,Evelyn 授權。先乾跑一次:整份 migration + 46 項角色模擬 — 主任 / 現場人員 / 助理 / 老闆各種該過與該擋的請假、代理日誌、填表簽名、現場回報、未簽約 — 全部通過後強制 rollback,確認沒留任何東西才正式套。驗證:兩個欄位、5 條代理 policy、兩個守門 trigger、anon 不能執行代理判斷、schema_migrations 有紀錄)|
| 48 | [`migration-2.44.sql`](migration-2.44.sql) | **每日出勤登記**:`attendance_days`(會計每天點名:一人一天一列,days 0 / 0.5 / 1、ot_hours、sites jsonb `[{case_id?, label}]`、note;沒有列 = 還沒點名、days = 0 = 明確記沒來;本人 + office_staff / owner 可讀,寫入限 service-role;audit trigger)+ `app_settings` 種 `payroll.roster`(點名名單的列入 / 排除)。裕民算薪水的依據是這張表,不是打卡也不是排班(2026-11 老闆娘的實際薪資檔)。頁面 `/payroll/attendance`。**沒跑也不會壞**:頁面顯示「資料表還沒建立」、存檔回中文錯誤 | 必跑 ✅ 已套用正式站(2026-11-28,Evelyn 同意後用 MCP 套;事前乾跑通過,事後唯讀驗證:11 欄、RLS 開、1 條 read policy、2 個 trigger、`payroll.roster` 已種、0 列)|
| 49 | [`migration-2.45.sql`](migration-2.45.sql) | **薪資加減項 + 勞健保(D2)**:`pay_items`(項目目錄:名稱 + 加項 / 扣項,不刪只停用,種 15 個老闆娘 Excel 上的項目)、`employee_pay_items`(每人每月固定,一人一項一列)、`pay_month_items`(某人某薪資月份的單筆,`pay_month` = YYYY-MM)、`employee_insurance`(每人勞健保:grade 照投保薪資 + 眷屬算 / fixed 直接指定 / none 不在公司投保)+ `app_settings` 種 `payroll.insurance`(費率、員工負擔比例、勞保上限、級距清單)。帶金額的三張表只有 `has_payroll_access()` 讀得到,寫入限 service-role,改動留 audit。頁面 `/payroll/items`。**沒跑也不會壞**:頁面顯示「資料表還沒建立」、存檔回中文錯誤;規則設定頁的勞健保費率顯示預設值 | 必跑 ✅ **production 已於 2026-12-05 執行**(Evelyn 指示後用 MCP `apply_migration`,與 2.46 同批。事前在正式站把 2.45 + 2.46 整份連同權限模擬乾跑一次後強制 rollback、確認沒留東西;事後唯讀驗證:15 個預設項目、四張表各 1 條 read policy、`payroll.insurance` 已種、資料 0 列)|
| 50 | [`migration-2.46.sql`](migration-2.46.sql) | **月結(D3)**:`pay_runs`(一個薪資月份一列:closed / reopened;不放金額,office_staff / owner 可讀)、`pay_slips`(鎖定時每人一列:各項金額 + `detail` jsonb 整張薪資單;只有 `has_payroll_access()` 讀得到;重新開啟時整批刪、舊值留 audit)、`close_pay_month()` / `reopen_pay_month()`(SECURITY DEFINER,只給 service_role;改 pay_runs + 換 pay_slips 同一個 transaction)、`is_pay_month_closed()`、**守門 trigger** `guard_closed_pay_month`(已鎖定月份的 `attendance_days`、`pay_month_items` 不能增改刪,SQLSTATE `YM001`;帳號被刪的 cascade 放行)。**順便補洞**:`audit_logs` 的讀取 policy 收緊 — 薪資類的列(薪制、固定項目、單筆、勞健保、薪資單)只有有薪資權限的人讀得到,原本所有辦公室助理都能在「操作紀錄」頁看到金額。`app_settings` 種 `payroll.day_pay`(加班公式 ÷ 1.33 × 1.67)。頁面 `/payroll/close`。需先跑 2.44、2.45。**沒跑也不會壞**:月結頁顯示試算、不能鎖定;出勤與加減項頁當作沒鎖 | 必跑 ✅ **production 已於 2026-12-05 執行**(Evelyn 指示後用 MCP `apply_migration`。乾跑時在正式站模擬五種角色:老闆看得到固定項目 / 單筆 / 勞健保 / 薪資單 / 薪資類操作紀錄,沒薪資權限的助理、審閱人、主任、現場人員全部 0 列;鎖定月份的單筆被擋、別的月份可寫;一般登入者不能直接呼叫結算。原本 `audit_logs_select_staff_owner` 的 USING 留底在 migration 註解裡。事後唯讀驗證:2 個守門 trigger、`payroll.day_pay` 已種、audit_logs policy 已收緊、資料 0 列)|
| 51 | [`migration-2.47.sql`](migration-2.47.sql) | **使用足跡與問題回報**:`blocked_messages`(使用者看到的錯誤 / 警告提示、操作回「沒成功」的訊息:誰、哪一頁、哪個操作、訊息文字、對應的 request id;保留 90 天)、`feedback_reports`(測試站右側「回報問題」送出的內容:類型、文字、頁面、裝置、畫面大小、狀態 新 / 已看 / 已處理;保留 1 年)。兩張表都開 RLS、**沒有任何 policy**、收回 anon / authenticated 的權限 — 只有 service role(伺服器端)讀寫。三個彙總函式 `monitor_people_activity()` / `monitor_user_days()` / `monitor_block_groups()`(只給 service_role)。頁面 `/system/timeline`、`/system/timeline/[id]`、`/system/feedback`。需先跑 2.39。**沒跑也不會壞**:訊息靜靜丟掉(伺服器只 warn 一次)、兩個頁面顯示「資料表還沒建立」、清理排程跳過這兩張表;「回報問題」按鈕本來就只在測試站出現 | 測試站 ✅ 2026-12-07 已套(MCP `apply_migration`,事前核對 project ref = `kpvszdxejuhtvmuifhdd`)。**正式站 ✅ 2026-12-13 已套**(Evelyn 同意後用 MCP `apply_migration`,事前核對 project ref = `sgeuznnfasrgxlsqzxpc`;自我檢查通過,套完再查:兩張表都開 RLS、0 條 policy、一般登入者讀不到、service role 寫得進,三個彙總函式跑得出結果) |
| 52 | [`migration-2.48.sql`](migration-2.48.sql) | **模組化地基:個人權限**。`role_perm_defaults`(每個角色預設有的權限,種子由程式的功能清單 `lib/modules.ts` 產生,66 列;沒有 policy,只給 `has_perm()` 讀)、`user_perm_overrides`(個人開通 grant / 關閉 deny;只讀得到自己的,核定人可讀全部;沒有寫入 policy,寫入限 service-role;改刪留 audit)、`has_perm(uid, perm_key)`(有效權限 = (角色預設 ∪ 個人開通) − 個人關閉;SECURITY DEFINER,一般登入者只能問自己)。**`has_payroll_access()` 改成查 `has_perm(…, 'payroll.money')`**;`profiles.can_manage_payroll` 保留,由 trigger `trg_profiles_payroll_perm` 同步成一筆開通(只有「辦公室助理 且 勾了」才算,跟舊規則一樣)。呼叫 `has_payroll_access()` 的 policy 一條都沒動。自我檢查對每個帳號比對新舊結果,有一個不同就整筆 rollback。需先跑 2.38、2.40。還原腳本:[`migration-2.48-rollback.sql`](migration-2.48-rollback.sql)(整套拿掉,程式自動退回只看欄位)。**沒跑也不會壞**:程式端權限 = 角色預設 + `can_manage_payroll` 欄位,跟以前一樣 | 測試站 ✅ 2026-12-07 已套(MCP `apply_migration`,事前核對 project ref = `kpvszdxejuhtvmuifhdd`。先整份乾跑 + 六種角色模擬後強制 rollback:有薪資權限的助理與核定人看得到金額與薪資類操作紀錄,其他四種 0 列;一般登入者寫不進權限表、改不了自己的旗標、讀不到角色預設表;勾選 / 取消 / 換角色時開通跟著同步;關閉優先;停用帳號沒有權限。套完再用九個假帳號實際登入跑 `PERMS_DB_CHECK=1 npx vitest run lib/__tests__/perms-db.test.ts` 11 項通過)。**正式站 ✅ 2026-12-13 已套**(Evelyn 同意後用 MCP `apply_migration`,事前核對 project ref = `sgeuznnfasrgxlsqzxpc`;自我檢查通過。套完再查:角色預設 66 列、個人開通 0 筆(正式站沒有人勾「可處理薪資」)、26 個帳號的薪資金額權限新舊判斷 0 個不同(有的就是 3 個核定人帳號)、兩個 trigger 都在。原本的 `has_payroll_access()` 定義留在還原腳本裡) |

## 排錯

### 「Could not find the 'X' column of 'daily_logs' in the schema cache」
→ 對應的 migration-X.X.sql 沒跑。對照上表跑該支即可。

### 「Database error querying schema」(登入失敗)
→ `seed-accounts.sql` 用了舊寫法,跑 `fix-auth-3.sql` 補 8 個 token 欄位 = ''。新 seed-accounts.sql 已修正,新環境不會再中。

### 工項進度沒更新 / 累計完成 = 0
→ 檢查日誌 status 是否為 `submitted` 或 `approved`(草稿 / 退回不計入)。

## 已棄用(不要再跑)

| 檔案 | 為何不用 |
|------|---------|
| `fix-auth.sql` | trigger pattern 修法,實際根本不是 trigger 問題,留檔當歷史紀錄 |
| `fix-auth-2.sql` | enum 權限修法,同上,真實原因是 token 欄位 NULL |
