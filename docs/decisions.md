# Yu Min Admin — 開發決策記錄

> 這份檔案紀錄 POC → 正式版過程中**不顯而易見**的設計決策。
> 程式碼能說明 *what*；這裡解釋 *why*。每進一個 Phase 追加一節，舊節保留勿改。

---

## Phase 1 — Schema + Auth + 標單匯入 + 案件管理 (2026-04-26)

### 一、Schema 關鍵決策

**1.1 `profiles.company` 用單欄位 hardcode '裕民'**
- 提案曾討論「員工跨公司」是否需要 `profile_company` 多對多。
- POC 結論：先單欄位 `text` 預設 '裕民'，三家公司共用一個 instance，案件用 `cases.company` 自帶。員工跨公司由 admin 開案時指派處理（Phase 2 補 admin 介面）。
- 升級路徑：未來改多對多時，把 `profiles.company` 設為 main_company，新增 `profile_companies` 關聯表，現有資料零破壞遷移。

**1.2 `approval_stages` 暫不建表，POC 用固定 enum**
- 原計畫做動態 approval_stages 表保留 #22 監工彈性。
- POC 簡化：建 `approval_stage` enum (`review`/`audit`/`approve`)，POC 只用 `approve`。
- 待 Phil 拍板 #22 監工後，Phase 2 再決定要不要做動態表。動態化時，把 `log_approvals.stage` 改成 `stage_id` FK，enum 廢棄。

**1.3 `case_work_items` 用一張表 + `parent_id` + `sort_path` + `depth` + `item_type` enum**
- 階層深度可達 6（`壹.二.10.1.4.24`），closure table 太重；adjacency list + materialized path 是甜蜜點。
- `sort_path` 採 zero-padded segment（每段 4 碼，如 `0001.0002.0010.0001`），保證 `ORDER BY sort_path ASC` 出來就是樹的 DFS 順序。
- `item_type`: `section`（分類層、不可填量）/ `item`（工項，可填量）/ `spec`（item 下規格子項，可填量）/ `manual`（系統手動補項）。

**1.4 `case_work_items.modified_by_user` boolean — 重複匯入不覆蓋**
- 為了支援「Phil 給原版 → 後來追加版」的合併匯入（office-staff-sim 提的關鍵需求），需要區分「是匯入帶進來的」vs「使用者後來改過」。
- 規則：dedupe key = `(case_id, tender_code, name)`；若 dup 且 `modified_by_user = true` → skip update；否則 update。新項一律 insert。
- Phase 2 補 work_item 編輯 UI 時，UI 上每次 save 要把 `modified_by_user = true`。

**1.5 RLS — POC 用 `poc_authenticated_all`，每張表上方留正式版 TODO**
- 為了讓 Evelyn 1.5 天能 deploy 給客戶看，RLS 簡化到「authenticated 都能讀寫」。
- `schema.sql` 每張表上方註解都寫了正式版該長什麼樣（profiles 看自己 / cases 跟著 supervisor 指派 / daily_logs 看自己 / log_approvals 跟隨 logs）。
- Phase 2 第一週要把這些 TODO 兌現，否則三公司資料會洩漏。

**1.6 `auth.users → profiles` 自動建立 trigger**
- `handle_new_user()` 在 `auth.users` 插入時自動補 `profiles`，避免「Supabase Dashboard 建帳號→profile 不存在→login 後 layout 抓不到 role」的 race。
- 帳號用 `raw_user_meta_data` 帶 `full_name` / `role`；POC seed 的 3 個帳號就是這樣建的。
- 用 `search_path = ''` (空) + 完全 schema-qualified 引用 (`public.profiles`, `public.user_role`) 是 Supabase canonical pattern，建議比照（雖然 v1 用 `search_path = public` 也能跑，但 GoTrue 對 SECURITY DEFINER 函數的 introspection 更嚴）。

**1.7 ⚠ Manual `INSERT INTO auth.users` 必須帶所有 *_token 欄位 = `''`**
- Supabase 新版的 `auth.users` 對 `confirmation_token` / `recovery_token` / `email_change_token_new` / `email_change` / `email_change_token_current` / `phone_change` / `phone_change_token` / `reauthentication_token` 這 8 個欄位:**值是 NULL 時 GoTrue 會 panic** (Go 端 `Scan error: converting NULL to string is unsupported`),登入時回 "Database error querying schema"。
- 這些欄位的 default 通常是 NULL,所以 `INSERT` 不指定就會踩雷。
- 解法:`INSERT` 時顯式給 `''`(空字串)。`docs/seed-accounts.sql` 已修正。
- 此問題與 `handle_new_user` trigger 無關 — 即使 trigger 完美也會失敗。troubleshooting 時先看 Supabase Dashboard → Logs 找實際 Postgres 錯誤,不要先動 trigger。
- 已知 fix 腳本:`docs/fix-auth-3.sql`(對現有 row UPDATE 補 `''`)。

### 二、標單 parser 邊界處理

**2.1 標單 7 欄固定格式，無 AI、純規則 parser**
- 範例（EMT管空白標單.xlsx / 泵浦空白標單1140304-N.xlsx）證實格式高度規律。
- `lib/tender-parser.ts` 只用「項次有無」+「單位/數量有無」+「層級深度」三個訊號分流。
- 預估準確率 90-95%；剩下的靠 Preview UI 給 user 校對 + 勾「略過」。

**2.2 spec / section / item 認定規則**
- 有項次 + 沒單位/數量 + 深度 ≤ 4 → `section`（如 `壹.二.10` 機電工程、`壹.二.10.1` 電氣設備工程）
- 有項次 + 有單位/數量 → `item`（如 `壹.二.10.1.4.24 EMT管 E19`）
- 沒項次 + 有單位/數量 → `spec`（屬上一個 item，如 EMT管下的多種尺寸）
- 沒項次 + 沒單位 → `skip`（小計、空白行、表頭重複、雜訊）

**2.3 多行 cell 換行保留**
- xlsx 的 cell 內換行（`\n`）在泵浦標單第 11 列有大量出現（規格描述）。
- parser 把整段 `name` 原樣保留並寫入 `case_work_items.name`；UI 用 `whitespace-pre-line` 還原。
- 若 name 內含 `\n`，同步寫一份到 `spec_text` 欄供未來搜尋／顯示分離用。

**2.4 重複匯入合併 key = `(case_id, tender_code, name)`**
- 不是純項次比對，因為 `spec` 列項次是空的。
- 不是純名稱比對，因為「EMT管 E19」可能在多個 section 出現。
- 用「項次 + 名稱」雙鍵：section 改名不會撞、spec 撞名不同 section 不會誤合（因為 name 含上下文）。
- 邊界：若兩次匯入的同 item 在 sheet 內位置變了，sort_path 會被新 import 覆寫；不打架（client 修改不在 sort 上）。

**2.5 sort_path 在 server-side 會被 import 覆蓋**
- client 預覽時生的 sort_path 直接帶到 server，server 寫入時連同 parent_id 重建。
- 重複匯入時若 row 順序變了 → existing row 的 sort_path 會被新值蓋掉（這是預期行為，使用者顯示順序跟標單一致）。

### 三、UI 復用元件

**3.1 `WorkItemsTree` (`components/work-items-tree.tsx`) — preview 與 detail 共用**
- 接 `TreeItem[]` 扁平陣列（含 `parentId`），元件內重建樹。
- 透過 prop `showSkippedToggle` 切換 preview 模式（顯示「略過」勾選）vs detail 模式（純展示）。
- 預設展開規則：section / item 展開、spec 收起；preview 模式下用 `defaultExpandSpecs` 可改。
- detail page 直接從 DB 撈 `case_work_items` 餵進去；preview 從 parser 結果 `flattenTree(parsed.tree)` 餵進去。

**3.2 `ImportPreview` (`components/import-preview.tsx`) — 三步驟 client-only**
- Step 1 上傳 → Step 2 預覽（client-side parsing，檔案不傳到 server）→ Step 3 確認匯入（server action）。
- 解析在瀏覽器做的好處：parse 失敗 user 立刻看到、不浪費 server 時間、不需要 storage bucket（Phase 2 要存 .xlsx 時再加）。
- Server action `confirmImportAction` 接到的是已 normalize 過的扁平節點 + sort_path。

**3.3 `(app)/layout.tsx` 是所有登入後頁面共用 shell**
- App Router 的 route group `(app)` 包住所有受保護路徑，讓 `/login` 可以有自己的 layout（無 nav）。
- shell 內做了一次 `supabase.auth.getUser()` + `profiles` 撈 role/company，子頁不用再撈一遍（透過 props 傳或重撈）。

### 四、Auth / Routing

**4.1 `middleware.ts` → `proxy.ts`**
- Next.js 16 把 `middleware` 慣例改名為 `proxy`，舊名會 warn。
- 所有 supabase auth refresh + redirect 邏輯放 `lib/supabase/middleware.ts`，proxy.ts 只是 thin wrapper。

**4.2 Login 用 Server Action，不開 API route**
- `app/login/actions.ts` 的 `loginAction` 直接呼叫 Supabase + redirect。
- 不需要 `/api/auth/login` route；Server Action 內 `redirect('/')` 比 client-side router.push 更穩（Next 處理 cookie）。

### 五、已知限制 / Phase 2 TODO

1. **RLS 完全 wide-open** — 任何 authenticated user 可讀寫所有資料。Phase 2 第一週兌現 schema.sql 內的 TODO。
2. **沒做 storage bucket** — 標單 .xlsx 解析後直接丟掉（不存原檔）。Phase 2 加 `tender-files` bucket + signed URL，避免使用者「想看當初匯的 .xlsx」時找不到。
3. **手動補項 / 編輯 work item UI 還沒做** — `item_type = 'manual'` 預留欄位，但沒有「+ 新增工項」「編輯工項」UI。Phase 2 的「無標單小案」需求要靠這個。
4. **沒做 work_item_library** — 提案說的「跨案累積詞典」在 Phase 1 不做，純依匯入累積。Phase 3 才補 library + normalize。
5. **approval_stages 沒建表** — 用 enum 暫代。Phil 拍板 #22 監工後再決定要不要動態化。
6. **`profiles.company = '裕民'` hardcode** — 三公司共用 instance 的 UI 沒做。Phase 2 admin 介面再補。
7. **`tender_imports.file_path` 永遠是 null** — 因為沒有 storage。
8. **沒有 daily_logs UI** — schema 預留結構，Phase 2 才做填寫 UI（手機 first）。
9. **沒有簽核 UI** — `log_approvals` 同上。
10. **Excel parser 沒測過邊界 sheet**（多 sheet、隱藏列、合併 cell）。範例兩份檔案都單一 sheet 結構乾淨；Phase 2 拿 Phil 給的 19 份其他標單測。
11. **重複匯入時 `modified_by_user` 永遠 = false** — 因為還沒有編輯 UI 把它設為 true。Phase 2 補完編輯後此欄才開始發揮作用。

---

## Phase 2 — 施工日誌 + 老闆簽核 (2026-04-26)

### 一、角色導向

**2.1 三個 role 三個首頁**
- `office_staff` → `/`(案件列表)
- `site_supervisor` → `/logs`(我的日誌)
- `owner` → `/approvals`(待簽核)
- 在 `app/(app)/page.tsx` 第一行做 `redirect()`,nav 也照 role 條件渲染。
- 三個 role 都可手動切到其他頁(POC RLS 全放),正式版要 RLS + 路由 guard。

### 二、日誌 schema 與簽核流

**2.2 daily_logs.work_items 用 jsonb 不是另一張表**
- 結構:`[{ work_item_id, qty, note }]`。
- 用 jsonb 的原因:同一份日誌寫一次就好,不用 N 次 INSERT;查詢用 `?` operator 也夠用。Phase 3+ 若要做「跨案統計每個工項當月完成量」可以再 normalize 成 `daily_log_work_items` 表。
- TS 型別:`DailyLogWorkItem` 用 `work_item_id`(snake)而非 camelCase,讓 client picker → server action → DB 一條路不需轉換(踩過坑;見 git c90693c 後的 follow-up)。

**2.3 POC 兩關 auto-pass**
- 工地主任送出時,server action 自動寫兩筆 `log_approvals`:
  - `stage='review' decision='approved' approver_id=supervisor_id` (自核)
  - `stage='audit' decision='approved' approver_id=null`
- daily_logs.status 直接從 `draft` → `submitted`,等老闆 `approve`。
- 正式版這兩關要分別由 supervisor / office_staff 操作。enum 已經預留三 stage,擴充時改 server action 與 UI 即可,DB 不動。

**2.4 老闆簽核走 `/approvals`,不是 `/logs`**
- 兩條路徑分開:`/logs/[id]` 是「看細節」、`/approvals/[id]` 是「動手簽」。同 log 兩個視角不同。
- `/approvals/[id]` 開啟時若 status 已不是 `submitted`(別人搶簽過了),redirect 回 `/logs/[id]`。

**2.5 簽完跳下一份 vs 回列表**
- `nextPendingRedirect()` server action 撈下一個 submitted 的 log,有就 redirect 過去,沒有就回列表。
- 為什麼放 server action:client 知道哪個 log 已簽完不準(可能其他人剛搶簽);server 撈最即時。
- 副作用:沒有「全部簽完了 ✓」的 celebratory state,直接落到列表的 empty state。Phase 2.5+ 可加。

### 三、Storage 與照片

**2.6 Storage bucket POC 是 public**
- `daily-photos` + `signatures` 都是 public bucket。
- 為什麼:demo 階段直接用 `getPublicUrl` 顯示最快,不用 signed URL。
- 風險:照片 URL 如果外洩任何人都能看(構造 URL 較難但可能)。Phase 3 改 private + signed URL(每次發 URL 帶 60s 過期)。
- 路徑慣例:`{user_id}/{timestamp}-{rand}.{ext}`,避免衝突。

**2.7 簽名圖以 dataURL 上 server action 後再轉 Buffer**
- react-signature-canvas 出 PNG dataURL,client 直接傳給 server action 解 base64 上傳。
- 為什麼不 direct upload:server action 裡可以驗證 user 身份再上傳,且簽名圖小(< 50KB)不需要分段。

### 四、Sim 驗收後修正

**2.8 site-supervisor-sim 提的 high severity 已處理**
- ✅ 觸控目標 ≥ 44px(整列可點切換、stepper 按鈕 size-10、min-h-[56px] row、checkbox 變視覺裝飾、整列吃 hit area)
- ✅ 天氣改 6 個 chip 按鈕(晴/多雲/陰/小雨/大雨/雨停),不用打字
- ✅ 數量 stepper(±1 按鈕),戴手套也能按
- ✅ localStorage 自動存草稿(每 600ms debounce 寫,進頁面自動還原,儲存/送出後清掉)
- ✅ 照片並行上傳 + 進度條 (X/Y + bar)
- ⏳ 未做(Phase 3):離線送出、照片 client 端壓縮、複製昨日日誌、工項搜尋、手機 nav

**2.9 owner-sim (Phil) 提的 high severity 已處理**
- ✅ 簽名板 180px → 260px + `touch-action: none`(避免簽名時整頁捲動)
- ✅ 退回原因 5 個 preset chips(照片不夠清楚 / 工項數量怪 / 請補拍 / 工項漏報 / 備註不清楚),自由輸入也保留
- ✅ approve/reject 按下立即 disabled,防止訊號慢時雙擊重送
- ⏳ 未做(Phase 3):批簽、簽過記錄查詢、手機底部 tab bar、退回也記簽名

### 五、已知限制 / Phase 3 TODO

1. **RLS 仍 wide-open** — 跟 Phase 1 同。
2. **沒有 LINE 通知** — 老闆要主動開 web 才看得到待簽核。Phase 5 整合 LINE OA。
3. **照片是 public bucket** — 見 2.6。
4. **批簽未做** — Phil 明確提到希望可以一次簽 5 份,Phase 3 做。
5. **離線送出未做** — 工地主任訊號爛時送出失敗 = 資料丟。需要 Service Worker + IndexedDB 排隊。
6. **複製昨日日誌未做** — supervisor 重複工作的需求。
7. **工項搜尋未做** — 標單 200+ 項時 picker 滑很久。Phase 3 加搜尋框。
8. **`work_items` 沒做完整 normalize** — jsonb 內存的 `work_item_id` 沒 FK 約束,工項被刪掉會變 dangling pointer。Phase 3 改 normalize 表 + RESTRICT。
9. **沒有「我簽過的」歷史頁** — Phil 說想查證自己簽過什麼,目前要靠 SQL。
10. **中間兩關真的 auto-pass** — 不是 mock,是實際寫進 log_approvals。Phase 2 正式版要把這兩關分給對的角色操作。

---

## Phase 2.1 — 對齊真實日誌格式 + 工項進度 (2026-04-26)

### 一、對應裕民現有「內部施工日誌格式.xlsx」

讀過 Phil 提供的真實日誌表 (`裕民現有資料/表單/內部施工日誌格式.xlsx`),六大區塊:
1. 依施工計畫書執行 → 我們已有 `work_items`
2. 外包人員及機具 → 暫用 `manpower` 簡化(POC),Phase 3 擴展
3. 通知協力廠商 → 暫合併到 `notes`
4. 非合約內施工項目 → ✅ 新增 `extra_items jsonb`
5. 未簽約施工內容 → ✅ 新增 `unsigned_items jsonb`
6. 重要事項紀錄 → `notes`

### 二、工項數量加「百分比模式」

**2.1.1 為什麼**
- 標單單位是「組/式/套/個/處」時,1 組可能跨多天才做完。supervisor 想記「今天做了 30%」而不是「0.3 組」(對使用者反直覺)。
- 讀 site-supervisor-sim 與 Evelyn 都認同這需求。

**2.1.2 設計**
- `DailyLogWorkItem.qty_mode?: "absolute" | "percent"` — 預設 absolute
- 預設依 unit 自動切換:`{組,式,套,個,處,批,戶,棟,件,台,部,項,座,間}` → percent
- 儲存時:**`qty` 永遠是「絕對量」**(unit 自然單位)。percent mode 下 `qty` 是 0-1 fraction(50% = 0.5)。
- UI 顯示:percent mode 下輸入框值 ×100,旁邊顯示 `%`;切換 mode 時 qty 重置避免「30 米」被當成「30%」。
- 累計計算(progress)時 percent 要乘上「契約數量」還原成絕對量再 sum。

**2.1.3 邊界**
- 同一工項在不同日誌可以混用 mode(罕見但允許);總和都正確,因為一律以絕對量加總。
- 累計 > 契約量(>100%)用銅金色標示「超量」(可能漏報、誤填、或追加的數量)。

### 三、案件 detail 顯示「累計完成」進度

**2.1.4 計算範圍**
- 只計入 `status IN ('submitted', 'approved')` 的日誌。
- 草稿不計入(supervisor 還在編輯)。
- 退回的日誌:目前不計入(rejected 不在 IN list)。Phase 3 思考是否要計入 rejected 之前的版本(但被退回後 supervisor 應該會修正後重送,所以實務上沒影響)。

**2.1.5 為什麼放在 case detail 既有的工項表**
- supervisor-sim 提的需求是「在案件那邊看到已被登記完成的項目」,做一張獨立報表頁太重。
- 在現有 `WorkItemsTree` 加一欄「累計完成」最自然 — 用 `progress?: ProgressMap` prop 控制顯示。
- 顏色:0% 灰、50% 以下銅金、50-99% 琥珀、100% 松綠、>100% 銅金(超量)。

**2.1.6 為什麼用 jsonb 不另開表**
- 跟 Phase 2 的 `work_items` 同樣理由(2.2 章)。
- Trade-off:跨案統計每個工項當月完成量需要 jsonb 展開查詢;現階段量小不痛。Phase 3 量大時可改 normalize。

### 四、合約外 / 未簽約項目

**2.1.7 為什麼用 jsonb 不另開表**
- 同上。每份日誌的 extras / unsigned 加起來也就 0-5 筆,不會大。
- 結構彈性:未來欄位調整不用 migration。
- 缺點:沒法 cross-log 查「某主任今年回報的所有未簽約項目」,需要 `jsonb_array_elements` 展開。Phase 3 量大時改表。

**2.1.8 schema 欄位**
```
extra_items jsonb     [{name, unit?, qty?, headcount?, location?, requested_by?, reason?}]
unsigned_items jsonb  [{name, unit?, qty?, headcount?, category?: 點工|變更追加, quote_amount?, reason?}]
```
都 default `'[]'::jsonb`,already-existing logs 兼容。

**2.1.9 UI 復用**
- `ExtraItemsEditor<T>` 為 generic,接 `ColumnDef<T>[]` + `empty: T` template。
- 兩個 section 一個用 `EXTRA_COLS` 一個用 `UNSIGNED_COLS`,共用 component。
- 唯讀檢視用 `ExtraItemsTable<T>`,在 log detail / approval detail 共用。

### 五、Phase 2.1 已知限制 / Phase 3 TODO

1. **天氣沒拆 上午/下午** — 真實表有但 POC 維持單欄。Phase 3 改 `weather jsonb {am, pm}`。
2. **外包人員及機具沒做** — `manpower` 仍是 `{own, contract}` 簡化版。真實表有「工別 + 機具」,Phase 3 擴展。
3. **通知協力廠商沒獨立欄位** — 合進 `notes`。
4. **四級簽章圖** — 真實表底部要 工地主任 / 填表人員 / 審核人員 / 審定人員 / 核定人員 五個簽章區。POC 只有「核定」一關真的簽,其他 auto-pass 沒簽。Phase 2 正式版要做。
5. **跨日誌查詢效能** — jsonb 展開查每個工項當月進度,目前 case detail 是讀全部日誌再 sum。資料量大(>500 日誌)會慢。Phase 3 加 materialized view 或 normalize 表。

---

## Phase 2.2 — 下一步引導 + guidance-reviewer subagent (2026-04-26)

### 一、為什麼

裕民第一次用內部系統,使用者按完按鈕常不知道「接下來會發生什麼」。設計原則:每個 CTA 上方/下方輕輕提示一句,不擋畫面、不搶焦點。

### 二、共用元件 `<NextStepHint>`

`components/next-step-hint.tsx`,4 種 tone:
- `info`(預設米白 + 銅金 left border):一般引導
- `success`(松綠):已完成 / 確認狀態
- `warning`(琥珀):需注意/補做
- `muted`(灰):純說明

**新增 hint 一律用此元件**,不要直接寫 `<div>`。

### 三、目前覆蓋範圍

- `/cases/new` 表單底:建立並匯入 vs 只建立 的差別
- `/cases/[id]` 工項已建+無日誌:提示工地主任去填
- `/cases/[id]/import` Step 3:重複匯入合併規則
- `/logs/new` 送出按鈕上方:草稿 vs 送出 差別
- `/logs/[id]` 4 種狀態(draft / submitted / rejected / approved)各有對應 hint;`submitted` 依 owner / 非 owner 分支
- `/approvals/[id]` 簽核 CTA 上方:簽完跳下一份 + 退回切分頁

### 四、guidance-reviewer subagent

`.claude/agents/guidance-reviewer.md` — 跟 office-staff-sim / owner-sim / site-supervisor-sim 同類獨立 reviewer。

**為什麼選 subagent 不是 skill:**
- skill 是使用者主動觸發、操作步驟導向
- subagent 是獨立 audit 視角,跟現有 sim 同模式
- 每次 UI 改動後 invoke 它檢查 hint 覆蓋率

**用法:**任何頁面 / 狀態 / 流程改動後,以 general-purpose agent invoke,給它 reviewer.md 的 path 與改動範圍,它會列 ✓ / ❌ / ⚠ 三類回報。

### 五、設計原則(寫在 reviewer.md)

- 位置:在 CTA 上方/下方,目光自然會掃到處
- 時機:當下狀態才出現,已完成不要再叫使用者做事
- 長度:1-2 句、< 60 字
- 語氣:對話感(「老闆會收到通知」優於「通知已送出」),不用「您」「請貴」
- 不要擋畫面:inline banner / hint card,不要 modal / overlay
- 不重複 CTA label

### 六、本輪 audit 結果

reviewer 跑了一輪 checklist,找到 1 個必補 + 1 個建議補 + 4 個 ⚠,都已修正:
- ✅ `/cases/[id]/import` Step 3 改用 `<NextStepHint>`(原是純 `<p>`)
- ✅ `/logs/[id]` submitted 依 role 分支(owner / 其他)
- ✅ case-form / approval / submitted hint 都縮短到 < 50 字

---

## Phase 2.3 — 四關正式簽核流(取消 auto-pass) (2026-04-26)

### 一、為什麼

POC 階段為簡化只走「supervisor 送出 → owner 核定」,中間 review + audit 兩關 server action 自動寫 approved 跳過。客戶反饋:正式環境不能跳。本階段把所有三關都做成需要對應角色手動點。

### 二、四關流程

```
draft →[submit]→ submitted+review
              →[supervisor 通過]→ submitted+audit
              →[office_staff 通過]→ submitted+approve
              →[owner 通過 + 簽名]→ approved
              →[任一關退回]→ rejected →[supervisor 編輯重送]→ submitted+review
```

(填表本身是「supervisor 寫日誌按送出」,所以實際是 1 個填表動作 + 3 個簽核動作 = 4 關。)

### 三、Schema 決策

**2.3.1 新增 `daily_logs.current_stage approval_stage` nullable**
- submitted 時表當前在哪關;draft / approved / rejected 時為 null
- 不擴增 `log_status` enum(維持 4 個值清晰),用 `(status, current_stage)` pair 表示更彈性
- 加 partial index `WHERE current_stage IS NOT NULL` 加速「我這關該做什麼」查詢

**2.3.2 backfill 既有 submitted = 'approve'**
- POC 階段 auto-pass 已寫了 review + audit 兩個 approvals,所以舊 submitted 邏輯上只剩 owner 那關
- migration-2.3.sql 內 `update ... set current_stage = 'approve'` 一行搞定

### 四、Server Action 設計

**2.3.3 統一 `approveStageAction` / `rejectStageAction`**
- 取代原本只有 owner 用的 `approveLogAction` / `rejectLogAction`
- 內部:
  1. 撈 user 的 role
  2. 撈 log 的 current_stage
  3. 用 `STAGE_FOR_ROLE` map 驗證 role 對應 stage(不對就拒絕)
  4. 通過時推進到 `NEXT_STAGE[current_stage]`,若推進結果為 null(approve 通過)就 status='approved'
  5. 退回時直接 status='rejected', current_stage=null
- 只有 approve 階段強制簽名;review/audit 階段簽名是選填

**2.3.4 為什麼不分開三個 action(approveReview / approveAudit / approveApprove)**
- DRY:三個 stage 邏輯 95% 相同(寫 approval 紀錄 + 推進 stage)
- 角色驗證集中在一處,容易檢視
- 加新 stage(例如未來 #22 監工複審)只需加 enum + map,不用加 action

### 五、UI 決策

**2.3.5 `/approvals` 列表 role-aware,不開三個獨立路由**
- 三個角色看到的「我該做什麼」都在同一個 URL,網址簡單
- 內部 query 用 `STAGE_FOR_ROLE[role]` 過濾
- supervisor 額外加 `eq("supervisor_id", user.id)` 只看自己日誌(複核 = 自核)

**2.3.6 Nav 三個角色都顯示自己的待辦 link,但用詞不同**
- supervisor:「待複核」
- office_staff:「待審核」
- owner:「待核定」
- 內部都指向 `/approvals`,page 自動切換內容

**2.3.7 review/audit 不簽名,approve 簽名**
- approval-actions.tsx 用 `requireSignature = stage === "approve"` 切換 UI
- review/audit 階段顯示「這關不需簽名圖」+ 選填備註 textarea + 一顆通過按鈕
- approve 階段保留原本 260px 簽名板 + touch-action: none
- ⚠ 已被 2.5.1 取代:四關都收簽名

**2.5.1 四關都收手寫簽名(填表人 / 複核 / 審核 / 核定)**
- 業主回饋:既然有手寫板,每關都該留底,不只老闆。
- migration-2.5.sql 把 `approval_stage` enum 加 `'fill'`(在 review 之前)
- 填表人簽名:`new-log-form.tsx` 在送出時必填(草稿可省),簽完後 `saveLogAction`
  寫一筆 `log_approvals` (stage='fill', decision='approved')
- approval-actions.tsx 拿掉 `requireSignature` 切換,所有關卡都顯示簽名板 +
  選填備註 textarea
- approveStageAction 對所有 stage 都檢查 `signatureUrl`
- PDF 簽核紀錄區塊 STAGE_LABEL 加 `fill: "填表(工地主任)"`,
  四個簽名圖會依時序排列

### 六、guidance-reviewer 抓到的 5 個 issue 已修

1. ✅ owner nav 缺「施工日誌」入口 — 補上
2. ✅ `/logs` 列表 status badge label「待核定」過時 — 改「簽核中:複核/審核/核定」
3. ✅ `role === "approve"` typo — 改 `=== "owner"`
4. ✅ approve 階段「前往簽核」用詞不一致 — 統一「前往核定」
5. ✅ review/audit 通過 UI 視覺份量輕 — 加一行「這關不需簽名圖,點按鈕推進到下一關」收尾

### 七、Phase 3+ TODO

- 「自核」checkbox(supervisor 送出時可勾「我自己複核」一鍵跳過 review):PROJECT.md 提到的選項,目前 POC 不做
- supervisor 看別人的日誌(跨主任協同):目前 supervisor `/approvals` 只看自己的,Phase 3 看公司怎麼分工
- 退回後重送是否要保留歷史版本:目前 supervisor 編輯後 status 直接從 rejected → submitted+review,前一輪的 log_approvals 紀錄保留但日誌內容已覆寫

---

## Phase 2.13 — 合約外 / 未簽約 升等為案件級工項 (2026-05-03)

### 一、為什麼

POC 階段 合約外 / 未簽約 是 `daily_logs.extra_items` / `unsigned_items` jsonb 內的 free-form 列表 —
**每份日誌獨立**、沒跨日誌身份、沒進度、沒報價欄位整合。

業主回饋:這兩種工項也要能像合約內工項一樣被填寫累計進度、之前出現過的下次能直接勾選、辦公室能事後補報價、簽約後要能歸到合約外。

### 二、Schema 決策(migration-2.13)

**2.13.1 把 合約外/未簽約 升等為案件級工項**
- `work_item_type` enum 加 `'extra'`(合約外、已簽約追加)+ `'unsigned'`(未簽約)
- 視為 `case_work_items` 的一等公民,跟 `'item'` 共享 unit_price / quantity / progress 等所有欄位
- `daily_logs.work_items` jsonb(原本只放合約內 picker 的勾選)現在也吃 extra/unsigned 的 work_item_id —
  寫入時不需要區分 type,讀取時透過 join `case_work_items.item_type` 拆三組
- 這樣 site-supervisor-sim / 累計完成 / 100%自動隱藏 / percent mode / 月報 全部「免費」復用

**2.13.2 新欄位**
```
case_work_items
  + quote_status text             待報價/已報價(僅 extra/unsigned 用,有單價即視為 quoted)
  + contract_signed_at timestamptz 未簽約 → 合約外的時間戳
  + contract_note text             簽約備註(必填,例:「2026-05-08 LINE 同意追加」)
  + created_by uuid                哪個 profile 建的(標單匯入為 null)
```

**2.13.3 舊資料相容**
- `daily_logs.extra_items` / `unsigned_items` jsonb **保留不刪**,讓升等前的舊日誌仍能 read-only 顯示
- log detail / approval detail / 案件總覽 / 月報 都加了「(舊)…」section,只在資料存在時渲染
- 新日誌 jsonb 一律寫 `[]`(saveLogAction 內 payload.extraItems / payload.unsignedItems 收 client 傳的空陣列)

### 三、權限與流程

**2.13.4 新增臨時項權限放到三角色都可**
- `createExtraOrUnsignedAction` 接受 site_supervisor / office_staff / owner — 用 Phil 確認的「現場主任填日誌時可即時新增,辦公室助理/老闆編輯日誌或案件總覽也能新增」
- 編輯/刪除/標記簽約 仍限 office_staff / owner

**2.13.5 簽約流程**
- 未簽約必須先填單價(quote_status='quoted')才能標記簽約
- 標記簽約 = `markUnsignedAsSignedAction`:必填 contract_note + 設 contract_signed_at + 翻 item_type 'unsigned' → 'extra'
- UI:案件總覽未簽約區塊每列有「標記簽約」按鈕,彈 dialog 收備註

**2.13.6 picker 自動隱藏完成**
- `WorkItemsPicker` 已內建「累計達標單量則隱藏」邏輯(`isWorkItemCompleted`)
- extra/unsigned 走同一份 `priorAggregates` map,因此「填過一次 → 之後仍可勾;100% 完成 → 自動消失」是免費的

### 四、UI 整合

**2.13.7 三 picker / 三 section**
- /logs/new 與 /logs/[id]/edit:section 4 「合約外」+ section 5「未簽約」改用 `WorkItemsPicker`(原 `ExtraItemsEditor` 退役)
- 新增臨時項按鈕在 picker 上方;點開 `AddTempWorkItemDialog` → 立即 server insert → return id → useState append 到 picker items 並打勾,user 可立刻填本日數量
- 案件總覽 /cases/[id]:`WorkItemsTreeSection` 之下加 `ExtraUnsignedSection` × 2(extra / unsigned)
  - office_staff / owner 看到「+ 新增 / 編輯 / 刪除 / 標記簽約」操作
  - 共用 `WorkItemEditModal`,新增 `extraUnsignedKind` prop 切換到對應模式(隱藏「上層分類」、改 server action)

**2.13.8 樹狀只顯示合約內**
- 案件總覽 `WorkItemsTreeSection` 不再渲染 extra/unsigned(避免「未分類層」變成假 root section)
- TreeItem 的 itemType 仍是窄 union(`section/item/spec/manual`),case detail 在 map 進去時 cast(因為已先 filter)
- 案件統計卡片(Stat)從 4 卡改為:工項總數 / 已登記日誌 / 合約外項目 / 未簽約項目

### 五、Phase 3+ TODO

1. 月份性「未簽約 → 合約外」轉換報表(office_staff 結帳用)
2. 報價金額審核流程:目前 office_staff 直接編輯 unit_price,沒簽核;Phase 3 可考慮加 owner 確認單價
3. 合約外 / 未簽約 沒有 section/parent 概念,扁平。若未來工項數爆量,可加 tag/分類欄位
4. localStorage 草稿 key 升 v3,舊草稿(v2)會被忽略 — 影響:升級時若 supervisor 有未送出的 free-form 草稿會看不到,需要重填

---

## Phase 2.20 – 2.23 — GPS 打卡 (2026-05-16)

### 一、為什麼

業主回饋:工地主任、現場人員 應該要有 GPS 打卡，能證明確實到工地現場（薪資 / 工程證據 / 信任）。POC 階段 (`docs/PROJECT.md`「POC 不做」清單) 明列「打卡」延後，現在 Phase 2 已穩定，正式補上。

裕民跨案件設計（2026-05-11 已拍板:主任可看所有案件）讓打卡 UI 必須允許主任跨案選擇而非鎖定指派。

### 二、七項關鍵決策（Evelyn 與我對話確認後採用，全照推薦）

| # | 決策 | 採用值 | 理由 |
|---|---|---|---|
| D1 | geofence 硬擋 vs 軟警告 | **軟警告** | 工地門牌不準、GPS 飄移;硬擋會逼工人造假 |
| D2 | 上下班強制配對 | **不強制**，UI 提示 | 工地實況亂，硬規則會被罵 |
| D3 | 無案件 / 在公司打卡 | **允許**，case_id=null + note 必填 | 主任會跑多工地，禁了就沒人用 |
| D4 | 預設 geofence 半徑 | **200 m**（10–5000 可調） | 透天工地夠用;大工地由 office 調 500 m+ |
| D5 | 隱式戳記是否需要同意 | **首次彈一次同意，沿用瀏覽器 permission** | 一次告知符合台灣個資法 |
| D6 | 是否做地圖視覺 | **第一版不做**，顯示文字距離 + Google Maps link | 開發成本明顯較高，先驗證需求 |
| D7 | 打卡資料保留多久 | **永久** | 薪資 / 工程證據用 |

### 三、Schema 決策

**2.20.1 cases 加 lat/lng/geofence_radius_m**
- `numeric(9,6)` 給經緯度（6 位小數 ≈ 11 公分精度）
- `geofence_radius_m int default 200 check (1-5000)`
- DB constraint `cases_latlng_paired`:lat/lng 必須同時 null 或同時有值（避免半填）
- 沒有座標的案件仍可運作（打卡時 distance=null, within_geofence=null）

**2.21.1 attendance_events 為 immutable event log**
- 故意不開 UPDATE / DELETE policy → 打卡是證據，要修改只能再 INSERT 新事件
- INSERT 限 `user_id = auth.uid()`（不能代打卡）
- SELECT 開放給所有 authenticated（與 supervisor cross-case 設計一致）
- 同時記錄 distance_m + within_geofence(server 端用 evaluateGeofence 算)— 寫入時固定，避免案件之後改座標導致歷史紀錄飄移

**2.21.2 case_id 允許 null + note 必填的執行層**
- DB 層不擋（避免日後流程改動要動 schema）
- server action 邏輯:`!case_id && !note → reject`
- 取捨:DB constraint 更嚴格但較不彈性;邏輯層擋容易隨需求調整

**2.22.1 隱式戳記僅在「首次送出」寫入**
- daily_logs: 只有 `intent === "submit"`（draft → submitted 或 rejected → submitted）才寫 submit_*
- post_edit:**完全不寫** — 保留原始送出位置，否則編輯就能改證據
- field_reports: 只 create 時寫，update 時不寫

### 四、Client 隱式定位策略（D5 對應）

`useSilentLocationOnce` 在 `lib/use-geolocation.ts`:
- 先 query `navigator.permissions.geolocation`;`state !== "granted"` 直接 return
- 沒有 Permissions API 的瀏覽器（部分 Safari 版本）才會 fallback 呼 getCurrentPosition
- 失敗永遠靜默（不彈錯誤、不擋送出）

結果:使用者第一次到 `/attendance` 才會被詢問;之後 `/logs/new`、`/field-reports/new` 就免擾自動戳記。

### 五、UI 整合點

| 位置 | 功能 |
|---|---|
| 底部 tab（site_supervisor + field_assistant） | 「打卡」icon（clock） |
| `/attendance` | 顯式上下班打卡 + 推薦最近案件 + 今日時間軸 |
| `/logs/new` 送出時 | 隱式戳記 submit_lat/lng |
| `/field-reports/new` 送出時 | 同上 |
| `/cases/[id]` | 近 14 天案件出勤時間軸 |
| `/reports/attendance` | 全公司出勤報表 + 篩選 + xlsx 匯出 |
| 案件 form（new + edit） | 座標 picker（Google Maps URL 貼上 + Leaflet 點選） |

### 六、地圖實作:Leaflet + OpenStreetMap

- 用 `leaflet`（純 vanilla，無 react-leaflet）+ 動態 import + ssr: false，bundle 只在 picker 載入時下載
- Tile 來源:OpenStreetMap（零成本，符合 D6 不做付費地圖 API 的決策）
- Marker 用 inline SVG（深海軍藍 pin + 銅金中心），避免 webpack 對 leaflet 預設 PNG 路徑的問題
- Circle overlay 顯示 geofence 範圍視覺化

**故意不做**:
- 反向地理編碼（座標 → 地址）:成本（Google US$5/1000 calls）vs 價值（office 已可手動標 location 欄位）不對等
- 案件詳情打卡點地圖視覺:第一版用文字距離 + 個別 Google Maps link，第二版再評估

### 七、Phase 3+ TODO

1. **離線打卡**(PWA + IndexedDB)— 工地訊號爛時打卡失敗 = 漏卡。Phase 2.24 或更後做（取決於離線送日誌一起做的時機）
2. **LIFF 整合**:從 LINE 開打卡頁可拿到 LINE user ID + 訊號更穩；attendance_events.source 已預留 `'liff'`
3. **未下班提醒** — 晚上 21:00 cron 掃當天上班但沒下班的人 → LINE 推播
4. **批簽 / 月結時自動帶出勤** — 老闆審月薪時直接看到 X 主任本月在 OO 工地的出勤時數
5. **地圖視覺**:`/reports/attendance` 加切換「地圖模式」，顯示打卡點散佈 + heatmap
6. **GPS 防偽強化**:目前只信任瀏覽器值（瀏覽器假 GPS / DevTools 可改）。要真防偽需 LIFF + LINE Login binding，或要求每次打卡拍一張照（人像+環境）
7. **批次修正歷史座標**:若案件座標填錯，目前已寫入的 distance_m / within_geofence 不會自動重算（這是 immutable event log 的特性）。Phase 3 加管理介面手動重新計算

---

## Phase 2.24 — 離線打卡前景排隊 (2026-05-16)

### 一、為什麼不做 Service Worker

原本提案是 Service Worker + IndexedDB + BackgroundSync。深入評估後改做純前景排隊，理由:

1. **iOS Safari 不支援 BackgroundSync API** — 工地主任多 iPhone 用戶，做了 SW 也解不了「app 關閉時自動送出」的核心問題
2. **Next.js 16 + next-pwa 相容性風險** — 16 才剛出，PWA 工具鏈未跟上，SW 容易踩 caching 邊界
3. **實際情境** — 主任打卡 → 離開工地（訊號好）→ 隨手開 app 一下 → 就 flush。前景排隊已足夠涵蓋

### 二、設計

`lib/offline-clock-queue.ts`:
- IndexedDB `yumin-offline-clock` / `pending_clocks` store
- `enqueue` / `listPending` / `remove` / `bumpAttempts` 四個原子 API
- `MAX_ATTEMPTS = 5`,超過後保留但不再自動重試(避免無限重試 server 端拒絕的事件)

觸發 flush 的時機:
1. `/attendance` mount 時
2. `window` 觸發 `online` event 時
3. 使用者手動點「立即重試」

判斷該排隊 vs 該直接報錯:
- `navigator.onLine === false` → 不打 server,直接排
- server action throw → 用 `isOfflineErrorMessage(msg)` heuristic 判斷:net/fetch fail 排隊;業務 error(權限不足、validation)報給使用者
- server action 回 `{ok:false}` → 業務錯誤,不排隊(重試也不會成功)

### 三、何時不可用

- 隱私瀏覽模式(IndexedDB 受限) — `enqueue` catch + 顯示「不支援」提示
- 多裝置使用同帳號:queue 是裝置-local 的;手機排了 5 筆，從電腦不會看到

### 四、Phase 3+ 真正的 PWA

若未來 iOS 支援 BackgroundSync 或公司全面 Android,可加:
- Service Worker + manifest.json + 可安裝 PWA
- BackgroundSync API 處理「tab 關閉時也能送」
- 配合「離線送日誌」一起做(scope 較大)

---

## Phase 2.25 — 地址 geocoding + CasePicker 距離排序 (2026-05-17)

- 案件 form 貼「地址」也能取得座標（`lib/geocode.ts`），不一定要貼 Google Maps URL 或點地圖。
- 打卡頁 CasePicker 依「目前位置 → 各案件座標」距離排序，最近的工地排最前。
- 無 migration（沿用 2.20 的 cases.lat/lng）。細節見 commit cbca055。

---

## 2026-05-21 ~ 05-24 批次 — 備份、請假、帳號登入、儀表板、營運硬化

> 32 commits（a9e2c05 → f789020）。本節記錄非顯而易見的決策；完整清單看 git log 該區間。

### 一、每日備份 → Cloudflare R2（`.github/workflows/backup.yml`）

- **為什麼放 GitHub Actions 不放 Vercel cron**：Hobby plan cron 限制（見下）+ pg_dump 需要完整環境。
- 每天 02:00 台北（UTC 18:00）：pg_dump 全 public schema → gzip → R2；三個 storage bucket（daily-photos / signatures / daily-log-pdfs）rclone 同步；db 備份保留 90 天自動清理。
- **pg_dump 版本必須 17**：GitHub runner 預設 16.14，server 是 17.6，版本不合會失敗 — workflow 強制把 pg17 binaries 放 PATH 開頭（commit 67ce89b）。
- **Supabase S3 相容層要 `no_check_bucket`**（rclone），否則 listing 失敗（commit 6ad8217）。
- 失敗通知 email（Gmail SMTP，收件 yumindb@gmail.com + evelyn.evagor@gmail.com；GitHub Secrets `NOTIFY_EMAIL_USER` / `NOTIFY_EMAIL_APP_PASSWORD`）。
- **週一 heartbeat email**：備份成功且當天是週一才寄，內容含過去 7 天完成率 + R2 用量 — 「沒收到 🚨 就是健康」需要一封定期的正面確認，否則沉默 = 壞掉也沒人知道。
- 細節與還原步驟見 `docs/BACKUP.md`。

### 二、帳號（username）登入取代 email（commit 676de1f）

- 工人記不住 email；帳號規則 `/^[a-z0-9]{2,30}$/`。
- **實作是轉換層不是 schema 改動**：Supabase Auth 仍存 `<username>@yumin.local`；`lib/auth/username.ts` 提供 `usernameToEmail` / `emailToUsername`（顯示時反轉，非 @yumin.local 後綴則原樣顯示）。未來要改真 email 只需拔掉轉換層。

### 三、請假（migration-2.23；`/leaves`）

- **簽核鏈依申請人 role 自動決定**（`lib/leave.ts`）：
  field_assistant → supervisor → office_staff → owner；supervisor → office_staff → owner；office_staff → owner；**owner 不能申請**（最高關）。
- 狀態機：pending（current_step 逐關推進）→ approved / rejected / cancelled（申請人 pending 期間可撤回）。退回不能改單重送，要開新單。
- RLS：申請人本人 + office_staff + owner 可見；supervisor 只看自己的 + 自己在簽核鏈上的。不開 DELETE。

### 四、Dashboard + 營運報表（commits 0952af6, 8e6af09）

- `/dashboard`（owner / office_staff）四卡：待核定（含等最久天數）、進度落後案場（<30% 且開工 >60 天）、今日未打卡主任、本月追加金額。上方紅色異常 banner：退回 >2 天未重送、active 案件 >5 天無新日誌。
- 案場健康燈（`lib/case-progress.ts`）：紅 = 進度落後 或 合約外/未簽約 ≥5 筆；黃 = 有合約外項目 或 近 5 天無日誌；綠 = 其他。
- `/reports/today-attendance` 紅黃綠出勤（紅 = 今日沒打卡；黃 = 缺上/下班或超出範圍；綠 = 完整且在範圍內）。
- `/reports/sign-delays`：用 log_approvals.created_at 串 timeline 算各關處理時長 + Top 10 等最久。

### 五、卡住日誌強制處理（migration-2.24；commit 0267898）

- owner / office_staff 可對卡住日誌繞過正常關卡：**≥7 天可強制退回、≥30 天可強制刪除**（門檻是 code 常數）。
- 強制退回寫進 log_approvals（comment 帶「[強制退回·卡 N 天] 原因」）；強制刪除靠 **migration-2.24 的 daily_logs DELETE audit trigger** 把 before_values 留進 audit_logs — 刪除必留證據。
- 照片/PDF 不同步刪，交給每日 cleanup-orphan-photos cron。

### 六、資料留存（retention）cron（commit 7e62578）

- `lib/retention.ts`：login_attempts 30 天、daily_log_revisions 365 天、audit_logs 365 天。
- **掛在既有 `/api/cron/recheck-stuck-pdfs` route 內執行**，因為 Vercel Hobby 只給 2 個 cron — 新排程工作優先併入既有 route，不要加 vercel.json cron（會 silent deploy failure）。
- audit_logs 沒有 DELETE policy（使用者不可竄改），清理用 service-role。

### 七、離線與手機體驗

- `/field-reports/new` 加 localStorage 草稿（400ms debounce）+ IndexedDB 離線佇列（`lib/offline-report-queue.ts`，同打卡佇列的前景 flush 模式：mount / online event / 手動重試）。
- 未簽約工項 picker 上限解除（commit 5326c81）：**業主要求追加工項不設上限但 % 照算**。之前 client 設 totalQuantity=null 會在 refresh 後被 server 端撈回的預估量蓋掉 — 修法是在 new-log-form 入口把未簽約 PickerItem 的 totalQuantity 一律 null。
- 全站表單回饋改 sonner toast（inline banner 會被 router.refresh 沖掉）；觸控目標全面 ≥44px。

### 八、文案規範（commit 9044f58，87 檔 700+ 處）

- 中文 UI 一律**全形標點**（，：（）），排除 regex / URL / 比例 / 純英文字串。
- 語氣：客氣、說明後果、用「您」。新寫 UI 字串照此規範。

### 九、其他

- 「現場助理」正名為「**現場人員**」（field_assistant，commit bf99b4a）。
- field_assistant 進 `/cases` 直接 redirect `/my-cases`（RLS 會讓他看到空列表，很困惑）。
- 簽核簽名可重用（批簽一張簽名共用）。

---

## 2026-07-04 批次 — 登入/操作紀錄、到期提醒、案件大事記、結案閘門

> 業主方向:使用便利、案件追蹤、帳號使用追蹤。migration-2.25。

### 一、登入紀錄 `/reports/logins`（migration-2.25）

- **資料層本來就有**:login_attempts（2.17 速率限制用）每次成功/失敗都寫一筆,本批只加 user_agent + ip 欄位跟管理頁。
- recordAttempt 寫入帶**降級 fallback**:migration 沒跑時新欄位 insert 會失敗 → 自動退回基本欄位 insert,登入永不因紀錄失敗而壞(已在本地對 production 驗證)。
- retention 拆成**失敗 30 天 / 成功 365 天** — 成功紀錄就是登入史,30 天全刪這頁就沒意義。
- ⚠ 順手修了一個舊 bug:retention 清 login_attempts 用了不存在的 `created_at` 欄(實際是 `attempted_at`),**每晚清理其實默默失敗**,cron route 有回傳 error 但沒人看。教訓:cron 內部的 per-step error 要有人消費(此路徑已修正欄名)。
- 連續失敗 ≥3 次的帳號在頁面頂部紅色 banner 列出 — 免費的「有人在猜密碼」警報。

### 二、操作紀錄 `/reports/audit`

- audit_logs(2.19/2.24)一直只寫不讀,只能 SQL 查。此頁是純唯讀檢視,零 schema 改動;SELECT RLS 本來就限 office_staff/owner,直接用一般 client。
- before/after 值以「欄位中文名:舊 → 新」逐欄渲染,role/boolean 轉中文,timestamptz 轉台北時間。

### 三、Dashboard 到期卡 + /staff 最後登入

- `cases.expected_end` 從初版 schema 就存在但沒有任何 UI 用它。新卡:紅 = 已逾期、黃 = 7 天內到期。日期比對用台北時區字串（date 欄位,避免 UTC 差 8 小時邊界）。
- /staff 的最後登入來自 `auth.users.last_sign_in_at`(listUsers 本來就會回),不用 login_attempts。

### 四、案件大事記（/cases/[id]）

- 把日誌簽核（含退回）、追加合約、未簽約項新增/簽約、現場回報、標單匯入、案件建立合併成一條時間軸,cap 50 筆。
- 退回的日誌不在案件頁原本的 logs query 裡(只撈 submitted/approved),所以簽核事件用 `log_approvals` + `daily_logs!inner(case_id)` 直接以 case_id 過濾,不依賴 logs 清單。
- 純呈現元件 `components/case-timeline.tsx`,資料組裝留在 server component。

### 五、結案流程 + 防漏財閘門（cases/[id]/status-actions.ts）

- **`case_status` enum 有 closed 但 UI 從沒做過結案** — 本批補上。
- 結案前 `getCloseChecklistAction` 攤開:未簽約項目（未報價的最危險）、簽核中日誌、草稿、待處理回報。有錢未收時 dialog 轉紅色 destructive、按鈕文字變「我了解，仍要結案」— **軟性警告不硬擋**（與 geofence D1 同哲學）。
- 「有單價即視為已報價」沿用 2.13 慣例。
- 已結案案件自動從 /logs/new、打卡 CasePicker、案件列表預設篩選消失（它們本來就只撈 active）,可重新開啟。

### 六、CI 修復 + lint 基線

- **main 的 CI 其實一直是紅的**（react-hooks v6 的 React Compiler 規則上線後 33 個 error 沒人理,lint step exit 1）。
- 處理:`_work/**` 一次性腳本加入 ignore;`purity` / `set-state-in-effect` / `preserve-manual-memoization` 三條降為 **warn**（purity 對 async Server Component 是誤報;既有 setState-in-effect 是運作中行為,整批重構風險大於收益）;真錯誤（prefer-const、錯位的 eslint-disable、global-error 的 `<a>`）修掉。
- 原則:**新程式碼看到這些 warning 仍應避免**,別讓 warn 數量繼續長。

### 七、測試補強

- 新增 leave（簽核鏈/推進/時數/可簽判定）、username（schema/雙向轉換/round-trip）、tender-parser（四類分類規則/樹狀 parent/千分位/兩種表頭格式）共 30 個單元測試,總數 51 → 81。

---

## 2026-07-08 上線前整備 — 全角色測試、PostgREST 截斷修復、Demo 資料

> 正式上線前夕。用真實空白標單重建 demo 資料時,揭露兩個潛伏 bug。

### 一、⚠ PostgREST 1000 筆靜默截斷（lib/db/fetch-all.ts）

- **Supabase 預設 max-rows = 1000,超過的列被「默默丟掉」,不報錯。**
  POC 期測試資料總量小(全庫 case_work_items 只有 458 列)從未觸發;
  匯入真實「配電盤空白標單1140616」單案就 1236 列,以下全部靜默漏資料:
  案件列表統計、案件詳情工項樹、日誌 picker、審核頁漏填檢查、
  **重複匯入 dedupe(會造成重複插入!)**、Excel 匯出、dashboard、跨案報表。
- 修法:`lib/db/fetch-all.ts` 的 `fetchAllRows()` — range 分頁、50 頁安全上限、
  要求穩定排序(呼叫端一律加 `.order("id")` tiebreak,避免分頁重複/漏列)。
- **規範:任何「撈整個案件或跨案件的 case_work_items / daily_logs」查詢必須走
  fetchAllRows。**新頁面照抄現有 caller 的寫法。
- 教訓:測試資料要用「真實尺寸」的資料 — demo seed 從此改用真實標單匯入。

### 二、manual 工項不計進度

- 所有進度迴圈只認 `item/spec`,`manual`(無標單小案的手動工項)被跳過 →
  純手動案件進度永遠顯示「—」。案件列表 / dashboard / cases-overview /
  跨案 Excel 四處一併修正。unsigned/extra 仍不計進度(它們是錢的追蹤,不是工程量)。

### 三、老闆手機版沒有現場回報入口

- 桌機 nav 與頁面權限一直都允許 owner,只有 `navByRole` 的 owner mobileTabs
  漏了 `/field-reports` — 手機上等於看不到也不能建。補上共 6 tab。
- 教訓:權限開了不等於入口有了;每個角色的 desktopNav / mobileTabs 要成對檢查。

### 四、Demo 資料策略（_work/seed-demo-launch.mjs,gitignored 本機腳本）

- 全清所有 POC 測試資料(帳號保留),用真實空白標單重建 4 案件:
  配電盤(1111 項,含各簽核狀態日誌 + 未簽約 + 滲水回報)、管線(EMT+PVC 兩次
  匯入)、泵浦(**故意空案件** — demo 現場示範匯入)、竹北李宅(manual 工項 +
  追加合約 + 5 天後到期)。
- 日期全部相對「跑腳本當天」— **demo 當天早上重跑一次腳本,所有日期就會
  對齊當天**(冪等,先全清再重建)。
- 座標:金華街用 Nominatim 街道級 geocode(約略),正式使用時 office 用地圖
  picker 校正。
- ⚠ date 欄位字串一律用 `toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" })`,
  不能用 `toISOString().slice(0,10)`(UTC 會往前偏一天)。

### 五、全角色×裝置 手動測試結論(2026-07-08)

- owner 桌機(dashboard/簽核/案件/報表/人員)+ 手機(6 tab、回報可看可建)✓
- site_supervisor 手機(日誌五狀態、新日誌 1234 項 picker + 搜尋、打卡、請假)✓
- office_staff 桌機(dashboard、審核詳情、人員最後登入)✓
- field_assistant 手機(打卡/案場/回報/新增/請假 5 tab)✓
- migration-2.25 已由 Evelyn 套用,/reports/logins 有真實裝置/IP 資料。

---

## 2026-07-08(續)— 線上使用說明書、辦公室補登打卡(migration-2.26)

> 現場 demo 取消,改為線上說明書 + 系統內指引。員工多不熟電腦,設計原則:
> 「每一步都不需要額外學習或記憶」。

### 一、使用說明書 `public/manual.html`

- **放在系統本身**(`/manual.html`,public 靜態檔,免登入)而非發檔案 — 
  入口:header 的「?」圖示(全角色全裝置)、登入頁 footer、/account 頁。
  好處:永遠是最新版、不用傳檔、手機點開即看。
- 結構:10 章(快速開始/功能地圖/現場/主任/辦公室/老闆/共同/小功能索引/FAQ/疑難排解)。
  「功能地圖」= big picture(角色×功能格狀圖,點了跳小節);
  「我想要…」任務式捷徑給不會描述功能名稱的使用者。
- **全文搜尋**:純前端 index(章/小節/FAQ),標題命中 > 內文、小節 > 整章。
- **AI 朗讀**:Web Speech API(`speechSynthesis`,zh-TW、rate 0.95),每節「朗讀」
  按鈕 + 頂欄全域停止。零成本、離線可用、不依賴外部 TTS 服務;
  裝置不支援時 fallback alert。已實測 speaking=true。
- 文字原則:國小程度句子、每步一個動作、「接下來畫面會…」預期說明、
  狀態表(草稿/簽核中/已核定/已退回)用顏色徽章對齊系統 UI。

### 二、辦公室補登打卡(migration-2.26)

- **寫說明書時發現的缺口**:打卡頁/回報頁 UI 寫著「請聯絡辦公室手動補登」,
  但補登功能根本不存在(INSERT policy 限本人、lat/lng NOT NULL、source 無 manual)。
  UI 不可以承諾不存在的路徑 — 教訓:寫文件是最好的功能盤點。
- 設計:RLS 不開放代打(現場打卡=本人,證據性);補登走 server action +
  service-role + requireRole(office/owner) + **note 必填留原因** + source='manual'。
  時間軸標「辦公室補登(無 GPS)」、Excel 多「來源」欄,與現場 GPS 打卡永遠區分。
- migration-2.26:lat/lng 改可空 + source check 加 'manual'。未套用前補登會
  回友善錯誤,不影響其他功能。

### 三、系統內指引

- 登入頁「POC 試用」字樣移除(上線了),改「帳號由辦公室建立 · 忘記密碼請找
  辦公室助理重設」+ 說明書連結。
- 原則重申:能在系統內一句話講完的,不要叫使用者去翻說明書;
  說明書負責「第一次學」與「出狀況查」,NextStepHint 負責「當下這一步」。


## 2026-07-20 — 試跑回饋:回報合併放寬 + 時區修正 + 工項清單收起

### 一、合併現場回報不再限「與日誌同日」(推翻 2026-05-08 的限制)

- 員工經 LINE 回報:開新日誌完全看不到現場回報。追查是 5/8 加的同日過濾
  加上「當天 0 筆時提示也跟著整區消失」的條件 bug — 主任以為回報不見了。
- 先修 bug(其他日期有 pending 時顯示提示),再依 Evelyn 裁示直接放寬:
  **全部 pending 回報都列出**,同日排前面,非本日誌日期的卡片帶琥珀色
  「M/D 的回報」徽章防誤併。原因:主任常要補登別日的回報照片,
  「改日誌日期才看得到」太繞。
- 5/8 的原始顧慮(誤併別日內容)由徽章 + 說明文案承接,不再用隱藏處理。

### 二、日期一律走台北時區(`todayLocalDate()`)

- `toISOString().slice(0,10)` 是 UTC 日期:台灣 00:00–07:59 會拿到前一天
  (client 在台灣裝置踩到,server 在 Vercel UTC 必踩)。
- 新增 `lib/daily-log.ts` 的 `todayLocalDate()`,替換新日誌預設日期、
  複製日誌日期、PDF zip 檔名三處。之後任何「今天」都必須走這個 helper。

### 三、工項 picker「瀏覽全部工項」一律預設收起

- 原本未勾選時預設展開;配電盤標單 1200+ 項,一進頁面整棵樹很難滑。
- 搜尋框常駐頂部、輸入自動展開,已勾選卡片照樣置頂。

### 四、LINE OA 聊天功能開啟(收 bug 回報)

- 聊天與 Webhook 並存(LINE 2023-11 後支援);webhook 對已綁定者的一般
  訊息本來就不回嘴,不衝突。docs/LINE.md 設定指引同步改「聊天:開」。
- 未綁定者傳訊會收到綁定引導罐頭文 → 請員工先綁定再用聊天回報。

## 2026-07-20(續)— 對標 Procore/Fieldwire/PlanGrid 的三個改進

背景:Evelyn 問「這三套有什麼裕民用得到的」,選了三個低成本高價值的做:

### 一、案件頁「照片時間軸」(components/case-photo-timeline.tsx)

- 對標 PlanGrid 照片時間軸:驗收爭議/追加佐證時「5/12 那面牆長怎樣」十秒找到。
- 取代原本案件頁的扁平 PhotoGallery。日期分組(新→舊)+ sticky 日期標頭 +
  月份快跳 chips + 來源篩選(日誌/回報)+ 組標頭連回原文件。
- 資料面:日誌照片 + **未併入日誌的回報照片**(依 storage path 去重,日誌優先,
  回報照片掛「回報」徽章)。案件頁多一個 field_reports photos 查詢(fetchAllRows)。
- 效能:IntersectionObserver 漸進載入(首批 48 張、每批 +96),
  signed URL 維持 1h 一批簽。

### 二、照片標註(components/photo-annotator.tsx)

- 對標三套都有的照片標註。工具刻意只給三種:畫筆/箭頭/圈選,三色(紅黃藍),
  復原/清除。不做文字工具 — caption 欄本來就在照片下方。
- **原始照片永遠保留**(業主要求:好照片以後網站要用):標註輸出另存新檔
  (JPEG、長邊 cap 2048px),photo.original_path 指向原檔;重新標註永遠從
  原圖畫起(標註不可疊加,是重畫)。
- 資料面:LogPhoto/FieldReportPhoto 加選配 original_path(jsonb,免 migration)。
- **cleanup-orphan-photos 的 collectPaths 同步納入 original_path** — 不改這個,
  原圖 72h 後會被當孤兒刪掉(這是本功能最危險的一步,已修)。
- 重新標註時,前一版標註檔若是本次表單上傳的直接刪;跨表單的舊標註檔
  變孤兒由 cron 收。storage 成本:每張標註多一份 ≤2048px JPEG,可忽略。
- 接入點:日誌表單照片區 + 現場回報表單,共用同一個 annotator。

### 三、日誌表單 Section 完成度指示

- 對標 Procore 日誌分區塊 + 完成狀態。Section 標題右側:有數量的區塊顯示
  數字 chip(工項/外包/未簽約/照片),布林區塊顯示綠勾或灰字「未填」。
- 簽名 canvas 在 ref 裡 React 看不到 — 加 onEnd 追蹤 sigDrawn state。
- 原本塞在標題字串裡的 (N) 計數改用統一 chip。

### 四、案件頁區塊快跳導覽(components/section-jump-nav.tsx)

- 痛點:工項樹上千列 + 照片幾百張,看「未簽約」要滑好幾屏。
- sticky 頂欄(工項/出勤/大事記/照片/追加合約/未簽約 + 計數),點了平滑捲到
  該區塊;scrollspy 高亮目前所在(用 scroll+rAF,不用 IntersectionObserver —
  區塊高度差異太大,threshold 難調)。手機橫向捲動不折行。
- 沒做成 tabs 的原因:單頁保留 Ctrl+F 全頁搜尋與「一路往下看完整案況」的
  閱讀方式,tabs 會把跨區塊掃視切碎;快跳列已解決「到達」問題。
- 照片時間軸的 sticky 日期標頭 top 讓出快跳列高度(top-[3.25rem])。

### 五、簽名圖章(owner 先試用,2026-07-20 Phil 提)

- 需求:核定像「蓋章」— 用預簽好的簽名圖檔,PDF 紙本比手寫板正式。
  Phil 拍板他先試用;Evelyn 規劃未來全員都可在「我的帳號」留存預簽簽名。
- 儲存:signatures bucket `{userId}/stamp.png`(upsert 覆蓋),**免 migration**
  (2.10 的 own-folder INSERT/UPDATE/DELETE policy 已涵蓋)。
- 上傳:「我的帳號」新增「簽名圖章」卡(目前只 owner 顯示;放寬 = 改
  photo-actions 的 STAMP_ROLES + account 頁 canUseStamp)。client 端統一轉
  白底 PNG、寬度上限 1200px。
- 簽核:單筆與批簽都有「蓋簽名圖章 / 手寫簽名」切換,有圖章預設蓋章。
  **蓋章 = server 把 stamp.png 複製成 `{userId}/{ts}-stamp.png` 快照**再回
  signed URL — 之後換圖章不影響已核定日誌(簽核不可變,同 attendance 邏輯)。
- PDF 管線零改動:log_approvals.signature_url 拿到的快照與手寫上傳同格式。

## 2026-07-20(三)— 核定關雙簽名(兩位 owner)

- 業主要求:核定那一關要「兩個人簽名才算完成」。Evelyn 裁示第二位用**另開一個
  owner 帳號**、**不限順序**。
- 狀態機:第一簽完成後日誌**仍停在 approve 關**(status 維持 submitted),
  兩簽到齊才 `approved` + 產 PDF。
- **Race**:兩位老闆同時按 → 兩邊都可能讀到「0 人簽」而各自以為是第一位,
  日誌就永遠卡住。解法是 `daily_logs.approve_signatures`(migration-2.29)+
  條件式 UPDATE(compare-and-set):`WHERE approve_signatures = n`,同時只有一個
  請求拿得到 rows;落敗方重讀後發現已有 1 人簽,自己就走完成路徑。
- **不能用 unique index(log_id, stage, approver_id)**:退回重送時同一個人本來就
  會再簽同一關。「本輪」改用 `log_approvals.created_at >= daily_logs.submitted_at`
  判斷;退回 / 強制退回 / 重送都把計數歸零。
- **單一 owner 保險**:系統只有一個老闆帳號時 required 自動退回 1 —
  否則第二位不存在,所有日誌會卡死在核定關。第二個帳號建立後雙簽自動生效。
- 連帶改動:待辦清單 / getPendingCount / 跳下一份都濾掉「我簽過的」;
  簽核詳情頁對已簽者不再顯示簽名面板;批簽結果分「已完成」與「等補簽」;
  LINE 新增 notifyLogAwaitingSecondApproval(排除剛簽的人)與批簽彙總版;
  PDF 核定欄改雙倍寬、欄內兩位並排(舊的單簽日誌照樣正常顯示)。
- 部署順序:**先建第二個 owner 帳號 + 跑 migration-2.29**,再讓老闆開始簽。

## 2026-07-29 — 儀表板警示可「先不理」(migration-2.30)

- 需求:老闆儀表板「需要您出手」的每一項要能各自關掉。
- **做成「先不理 7 天」而不是永久忽略**:這兩種警示(退回未重送、案件停滯)
  代表真的有東西卡住,永久隱藏 = 把問題藏起來,時間到自動再出現。
  案件若是真的暫停施工,正解是把案件狀態改「暫停中」(本來就不列入停滯)。
- per-user(老闆忽略不影響辦公室助理);upsert 同鍵 = 重新計時;
  可一鍵「復原」全部。標題列顯示「另有 N 件先不理中」不讓人忘記。
- target_id 不設 FK(對象跨 daily_logs / cases 兩張表);對象被刪掉時
  警示本來就不會產生,殘留列無害。
- migration 未跑時查詢失敗 → 當作沒有忽略紀錄,儀表板照常顯示全部。

## 2026-07-29(續)— 補上「暫停施工」UI + 修正「尚未開工」誤導

- **paused 狀態一直存在但沒有 UI**:schema、打卡選單(〔暫停〕)、案件總覽報表
  (暫停 badge)、儀表板停滯統計都認得 paused,但**沒有任何地方能把案件設成暫停** —
  等於一個做一半的功能。上一則我建議業主「把案件改暫停中」時才發現。
  補上案件頁「暫停 / 恢復施工」按鈕(office_staff / owner)。
- 暫停 vs 結案:暫停仍可填日誌 / 打卡、隨時恢復,只是不列入「案件停滯」提醒;
  結案會擋掉填寫。等材料 / 業主喊停 / 天候停工用暫停才對。
- **「尚未開工」誤導**:標籤只看 started_at 是否有值,所以「已經填了日誌但沒填
  開工日」的案件也顯示「尚未開工」。改成有日誌時顯示「開工日未填」—
  講的是資料缺漏而不是工程狀態。

## 2026-08-01 — 業主四項回饋:助理全權改日誌、修改標記、點工、核定文案

四項來自裕民老闆的回饋,一批做完。

### 1. 辦公室助理全權修改日誌 → 補上「撤回核定」(migration-2.31)

- 起點是誤會:助理**本來就能**改「簽核中 / 已退回」的日誌全部內容
  (工項、數量、照片、備註),RLS(migration-2.10 `logs_office_write`)與
  `saveLogAction` 的 post_edit 分支都早就開好了。真正缺的是**已核定**那一段。
- **不開放直接編輯已核定日誌**:核定 = 兩位核定人已簽名 + PDF 已產出(可能已
  對外寄出)。直接改會讓「已簽名的那份 PDF」跟系統內容對不上。改走
  **撤回核定 → 回到 audit 關 → 改完重走核定**:
  本輪 approve_signatures 歸零(兩位都要重簽)、pdf_status 打回 pending
  (重新核定時 upsert 覆蓋同一路徑)、log_approvals 留一筆 `[撤回核定] 原因`。
- **migration-2.31 的由來**:migration-2.10 的 INSERT policy 是嚴格 stage×role,
  approve 關只有 owner 能寫 → 助理撤回時那筆軌跡會被 RLS 靜靜擋掉。
  新 policy 只放行「approve 關 + decision='rejected'」給 office_staff / owner,
  核定「通過」的權限沒有外流。**同一個洞也讓助理強制退回卡在核定關的日誌時
  寫不進軌跡**,一併修好。
- 軌跡先寫、狀態後改(同 post_edit):寧可留下「嘗試撤回」的紀錄,
  也不要日誌被撤回卻查不到是誰做的。撤回後舊 PDF 不再開放下載
  (`getPdfDownloadUrlAction` 加 status 檢查),避免流出跟內容對不上的版本。

### 2. 「經助理修改」標籤 + 前後對照(lib/log-diff.ts)

- 標籤掛在日誌列表、日誌詳情頁標題列(可點,跳編輯軌跡)、待簽核清單與簽核詳情頁
  — 老闆簽名前就看得到這份被辦公室動過。
- 對照資料**不需要新欄位**:`daily_log_revisions.snapshot` 從 migration-2.9 起
  就存了「編輯前的完整快照」,以前只是沒拿來用(UI 只列欄位名)。
  串法:revisions 依時間新到舊,第 N 筆的「改後」= 第 N-1 筆的 snapshot,
  最新一筆的「改後」= daily_logs 現值。
- 只做「人看得懂的摘要」不做逐字 diff:數量、人數、工項增刪、照片張數、
  文字原文。原文用小字 + 刪除線(業主:不用很顯眼但要看得到)。
- 工項名稱查表要**併入快照裡的工項 id** — 只查現值的話,「被助理刪掉的工項」
  會查不到名字。

### 3. 點工(day_labor)— 不動 schema

- manpower 是 jsonb,直接加 `day_labor` / `day_labor_accumulated` /
  `day_labor_note`,**不需要 migration**。
- **與出工人次分開累計**(`computeDayLaborByCase` 獨立一條線,不併入
  `today_total`):點工是臨時人力,只請款、不簽合約,兩者混在一起會讓
  合約人力統計失真。PDF 也另立一區「點工(臨時人力,不列入出工人次)」。
- 備註欄必要:辦公室請款要有依據(「這 2 個點工今天做什麼」)。
- 註:舊的 `unsigned_items.category` 有個 '點工' 選項,那是自由填寫的遺留欄位,
  跟這次的結構化欄位無關。

### 4. 核定雙簽文案改中性

- 業主不想在畫面上出現「兩個老闆」。全站雙簽相關文案 `老闆` → `核定人`
  (「等另一位核定人補簽」「核定要兩位核定人都簽名」),含 LINE 通知。
- **保留「還差一簽」的資訊**(業主選的是「只換稱呼」而非「完全不提兩人」):
  簽核者要知道自己簽完為什麼還沒結案。
- 其他地方的角色標籤(STAGE_LABEL「核定(老闆)」、ROLE_LABEL、PDF 簽章欄)
  暫時不動 — 那是角色名稱不是雙簽敘述,要一起換再議。

## 2026-08-02 — 照片 / 簽名不再把 signed URL 存進 DB(migration-2.32)

- **現象**:`daily_logs.photos[].path`、`field_reports.photos[].path`、
  `log_approvals.signature_url` 存的全是帶 token 的完整 signed URL。
  清查 production:424 + 162 張照片、64 筆簽名,**沒有一筆是 storage path**。
- **成因**:上傳 action 回給前端的是 signed URL(前端要當場預覽),
  前端把它原樣放進 `photos[].path` 送回來存。編輯既有日誌時更明顯 —
  edit page 先把 DB 裡的路徑簽成 URL 餵給表單,存檔又寫回去,每存一次換一個 token。
- **為什麼一直沒被發現**:讀取端全都有容錯(`extractStoragePath` /
  `fetchAsDataUrl` 的 regex),所以畫面永遠是對的。代價是:
  jsonb 肥十倍、備份裡存的是幾小時後就失效的 token、
  任何「這兩筆是不是同一張照片」的比對都得先繞過 token
  (log-diff 就因此誤報過「12 張全部被更換」)。
- **修法**:在 **server action** 這層收斂(`normalizePhotoPaths` /
  `signaturePath`),client 愛傳什麼傳什麼,進 DB 一律 `{userId}/{檔名}`。
  沒有動前端的預覽流程 — 前端本來就需要可直接放進 `<img src>` 的 URL。
- **post_edit 的比對也要正規化**:不然 2026-08 以前存成 signed URL 的日誌,
  第一次被編輯就會誤報「照片改過」(其實只是換了寫法)。
- **既有資料**:migration-2.32 清一次。函式刻意不綁 bucket 名
  (早期簽名圖有 daily-photos / signatures 混用),且**轉不出來就回原值** —
  最壞情況是「這筆沒清乾淨」,不會變成壞路徑害照片顯示不出來。
- **daily_log_revisions.snapshot 不動**:那是當時的原始快照,審計紀錄
  就該保留當時存的值;log-diff 比對照片改用「資料夾/檔名」當 key,兩種寫法都對得上。

## 2026-08-03 — Vercel 執行區域 hkg1 → syd1(貼著資料庫)

- **量到的問題**(從台灣):`/logs` 1.3–2.0s、`/dashboard` 1.4–2.3s,
  連沒有任何資料查詢的 `/login` 都要 1.2s;純靜態的 `/manual.html` 只要 0.22s。
- **根因**:Supabase 在**雪梨**(`ap-southeast-2`,由 `db.<ref>.supabase.co`
  的 IPv6 `2406:da1c:…` 比對 AWS ip-ranges 確認),而 Vercel function 在香港。
  每個請求都要跨太平洋:`proxy.ts` 對所有非靜態路徑跑 `updateSession()`
  (一次 Auth 查詢),頁面再疊自己的查詢,每趟 150–250ms。1.3s ≈ 5、6 趟。
- **決定**:function 搬去 `syd1` 跟資料庫同機房。使用者那一趟變遠
  (台灣↔香港 ~40ms → 台灣↔雪梨 ~120ms)但只付一次,跨海查詢是付 5、6 次。
- **不是最佳解,只是現在能一行改完的解**:雪梨對台灣使用者本來就是錯的位置。
  真正的解是 Supabase 搬東京 / 新加坡 + Vercel 設同一區(兩邊都快),
  但那要建新專案、還原備份、搬 Storage、換金鑰,是獨立的維護任務。
- **驗證方式**:`X-Vercel-Id` 回應標頭的第二段就是 function region
  (`hkg1::hkg1::…` → `syd1::syd1::…`),改完直接 curl 就能確認 deploy 有生效 —
  這也順便擋掉 2026-05-17 那種「改 vercel.json 造成 silent deploy failure」。

## 2026-08-03(續)— 標單附加匯入 + 撤銷匯入不再洗資料

業主回報:同案件匯第二份標單會「把原本的資料洗掉」,按撤銷後日誌裡的工項
全變「(已刪除工項)」。追查是**兩個疊在一起的設計缺陷**:

### 根因

1. 匯入只有「合併」一種模式,而合併是為「重匯同一份檔」設計的:
   以 (tender_code, name) 比對,撞名的既有工項會被新檔覆蓋數量單價、
   改掛到新檔的樹底下(parent_id / sort_path 全換),**import_id 也被改成新匯入**。
   兩份不同標單撞名機率很高(分類層「假設工程」之類幾乎必撞)。
2. 撤銷匯入 = `DELETE WHERE import_id = 此次匯入`。因為 1. 的 import_id 改寫,
   原有工項也被算進「此次匯入」→ 一撤銷整批消失;另外分類層被刪時
   parent_id 的 ON DELETE CASCADE 會把「手動修改過」的子項一起帶走,
   跟確認對話框承諾的「會保留」不符。

### 修法

- **新增「附加匯入」模式,案件已有工項時為預設**:全部當新列插入、
  完全不比對,sort_path 第一段整批位移到既有樹最大 root 段之後
  (`lib/import-plan.ts` 的 `offsetSortPath`),新樹排在既有樹後面。
  匯另一份標單(追加、分包)走這條;「合併更新」保留給重匯同一份檔,
  UI 兩張 radio 卡片講清楚各自適用時機。
- **合併更新不再改既有列的 import_id** — 既有工項永遠留在自己原本的
  匯入批次,撤銷新匯入就只會刪到新匯入真正插入的列。
- **撤銷改為「安全刪除集」**(`planUndoImport`,純函式有單元測試):
  一列可刪 ⇔ 屬於此次匯入 && 未手動修改 && 未被任何日誌引用(含草稿)
  && 所有子孫都可刪。手動修改過、日誌引用中、底下還有存活子孫的分類層
  一律保留 — 這樣 CASCADE 永遠不會誤傷要保留的列。刪除分批 100 筆
  (.in() 走 URL,一次塞上千 id 會爆長度)。保留列的 import_id 由
  tender_imports 刪除時的 FK `on delete set null` 自動歸零。
- 撤銷從 redirect 改回傳結果物件,client toast 報「移除 N 筆、保留:
  日誌已引用 X 項、手動修改過 Y 項」— 使用者當下就知道為什麼有東西留著。
- 案件頁「最後匯入」擴成**匯入紀錄清單**(近 5 筆),每筆可個別撤銷 —
  多份標單並存後,「只能撤最後一筆」不夠用。
- 免 migration:全部是應用層行為,schema 不動。
- 教訓:「以 dedupe key 合併」隱含「同一份檔」假設;資料層的批次歸屬
  (import_id)一旦被改寫,依附其上的批次操作(撤銷)就會誤殺。
  批次歸屬欄位應視為不可變。

## 2026-08-04 — 標單比對鍵改成章節路徑 + 進度算法改產值加權

接續 08-03 那批修法。業主回報「退回的日誌裡工項還是沒回來、累計進度也沒回來」,
查下去發現 08-03 修掉的是「撤銷會誤刪」,但**合併匯入的比對鍵本身也是壞的**,
另外進度算法有一個一直沒被發現的歸零 bug。

### 1. dedupe key:(tender_code, name) → 章節路徑 + 同層序號

機電標單每個配電盤底下都有一模一樣的 `-3 | D-FUSE 500V 2A W/BASE`、
`-10 | PVC WIRE&五金另料&壓克力銘牌`。只比對代號+名稱,「藥局盤的 D-FUSE」
會撞上「K1 盤的 D-FUSE」,後面章節那幾列被判成重複 → **跳過不插入**,
標單短少;被撞到的那列還會被 update 成後面那列的位置與數量。
YM-2026-001 就是這樣:標單解析出 339 列,DB 只有 315 列。

`buildMergeKeys`(`lib/import-plan.ts`,純函式有單元測試)改用
「從 root 到自己的 (項次代號|名稱) 路徑 + 同層同鍵出現序號」:
- 父層自己也可能同名(該案有兩個 `"E1L" PANEL`),所以路徑每一層都帶項次代號。
- 序號處理「檔案裡真的有兩列一模一樣的同層工項」(該案 0027.0001 就有兩份),
  沒有序號第二列會永遠被當成第一列的重複而消失。
- ⚠ DB 端與解析端**必須用同一個母體**建鍵:DB 傳整案的列,解析端傳 usable
  (實際會寫進 DB 的節點)。混入使用者勾略過的節點會讓序號錯位 → 重匯變重複插入。

### 2. 進度算法(`lib/case-progress.ts`,三頁共用)

以前案件列表 / 儀表板 / 案件總覽報表各寫一份,連「要不要算草稿」都不一致。
收斂成 `computeCaseProgress` 一份,同時修掉:

- **percent 記在「數量 0」工項上會被歸零**(真 bug)。舊寫法把百分比乘上契約數量
  換成絕對量、算進度時再除回去;「式」計價工項數量是 0,一乘就變 0 —— 主任填
  「這項做完 100%」完全不算數。YM-2026-001 有 11 筆被吃掉(270 項裡 52 項數量為 0)。
  現在 percent 直接就是完成比例,不做這趟往返。
- **主數字改產值加權**(完成產值 ÷ 合約總價),旁邊小字標工項完成率。
  未加權平均把 NT$223,000 的「配線另料」跟 NT$535 的 D-FUSE 各算 1/270,
  小項做完一堆時嚴重高估:該案未加權 23.8%、產值加權只有 3.4%。
  整案沒有任何單價時(例:大湖山莊)退回工項完成率,不會變成「—」。
- **草稿不算、退回要算**。退回多半是補照片改錯字,混凝土不會因為日誌被退回就沒灌;
  把退回當零產值,一份 92 項的日誌被退回時整案進度會瞬間掉到 0 再跳回來。
- `skipped` 勾略過的工項不列入分母;section / extra / unsigned 一樣不進總進度。

### 3. 「進度落後」紅燈:固定門檻 → 比對工期

舊規則「< 30% 且開工 > 60 天」在產值加權下沒有意義(新案產值本來就接近 0,
會整排變紅)。改成 `expectedProgressPct`(線性:已過工期比例)與實際進度相比,
**落後 20 個百分點以上**才算落後。需要 `cases.started_at` + `cases.expected_end`
兩個日期都有填才作動 —— 算不出來就不判斷,不亂報警。
⚠ 2026-08-04 當下 11 個案件的這兩個欄位**全是空的**,所以紅燈實質上不會亮;
要讓它有用,得先把開工日與預定完工日補進去。

### 4. 一次性資料修補(production)

08-03 之前那次壞掉的匯入 + 撤銷,已經在 YM-2026-001 留下爛資料,用 SQL 修:
- 103 筆日誌引用指向已刪工項 → 96 筆改接到重新匯入後的對應工項,
  另 7 筆現有標單樹真的沒有的,照 audit 快照補回原列(沿用原 id)。
- 28 組重複工項(同章節同位置同名兩份,所有欄位一致)合併後刪除。
- 修改前的原值都先寫進 `audit_logs`(retention 1 年)才動,全程包 transaction
  + 自我檢查,不符預期就整筆 rollback。
- 教訓:`daily_logs.work_items` 用 jsonb 存 work_item_id 而沒有 FK,
  工項被刪時不會擋、也不會 cascade,只能靠事後對帳發現。

## 2026-08-04（續）— 簽核意見發站內消息 + 助理不用等退回就能改（migration-2.33）

業主(Phil)在 LINE 上的兩件回饋,同一批做完:

> 「日誌我核過的,但是我有在下面給意見,可是底下的人他們那裡不會跳通知出來,
>  所以他們也不會知道。」
> 「然後辦公室助理要編輯日誌,都只能等我退回才能編輯,沒有辦法主任呈上來就編輯。」

### 1. 通知從「只有 LINE」變成兩條路(app_messages)

- **不是 bug,是設計缺口**:`sendNotification()` 第二步就把「沒綁 LINE / 沒開
  分類開關」的人整批濾掉。而底下的人**都沒綁**,Phil 也確認過
  「我有問過他們也沒有想要的意思」「助理說用電腦比較習慣」—— 所以不是去推綁定,
  是要一條**不需要綁定**的通道。
- **選站內消息而不是 email / 簡訊**:他們每天本來就會登入這個系統填日誌 / 審核,
  紅點就在他們眼前;email 沒人在收、簡訊要錢。站內消息也不吃官方帳號的
  200 則/月額度,所以可以放心逐份發(批簽也逐份發,不必像 LINE 那樣做彙總)。
- **「有意見再有消息就好」是業主拍板的**(Evelyn 問「有意見再有消息,還是有核過
  就有消息?」→ Phil:「我覺得有意見,再有消息就好」「不然你看工地那麼多,
  其實我自己本身也沒有辦法每天都去核這個東西」)。所以:
  通過 + 有意見 / 退回 / 強制退回 / 撤回核定 → 發;**通過但沒留意見 → 不發**。
  這條規則直接決定了消息中心會不會變成沒人看的雜訊區。
- **收件人不只主任**:老闆在核定關留的意見,前面審過的助理也該知道
  (Phil 說的「底下的人」是複數)。`loadLogStakeholders()` = 主任 ＋
  `log_approvals` 裡所有經手人,排除留言者自己。
- **消息只是信封,意見正本永遠在 `log_approvals`**。所以 UPDATE policy 允許
  使用者動自己的 row(標已讀)不構成竄改風險,retention 也敢設 90 天。
  INSERT 沒有 policy — 只有 service-role 寫得進去,使用者無法偽造消息。
- **降級要安靜**:migration-2.33 沒跑時,查詢與寫入都吞掉(`isMissingTable`),
  未讀數回 0、收件匣回空 — 不能讓 header 鈴鐺把整個 layout 弄掛。
- 同一批也把**意見在畫面上的份量**修掉:簽核歷程裡的意見以前是灰色小字
  (寫了跟沒寫一樣),改成銅金框 +「意見」標籤;日誌詳情頁頂部另外掛未讀
  banner,看過即標已讀(`after()` 寫,不擋畫面)。核定通過的 LINE 卡片
  也把意見帶進去。
- 簽核頁的備註欄文案改成「意見（選填）— 填了會發消息通知主任」:
  這欄以前叫「備註」,填了不會發生任何事,難怪 Phil 覺得沒人看。

### 2. 助理「不用等退回就能改」— 缺的是入口不是權限

- 查下去權限**早就開好了**:RLS `logs_office_write`(migration-2.10)+
  `saveLogAction` 的 post_edit 分支,助理對 `submitted` / `rejected` 的日誌
  本來就能全權修改。這在 2026-08-01 那批就確認過一次。
- 真正的問題:助理整天待在 `/approvals`,而那兩頁**只有「通過 / 退回」兩顆按鈕**。
  沒有入口 = 沒有這個功能 —— 使用者的認知是對的,只是原因不是權限。
- 補三個入口:審核詳情頁標題右側、待簽列表每張卡片下緣、
  (原本就有的)日誌詳情頁右上「編輯」。文案一律講清楚「不用退回、改動會留紀錄」。
- 助理在 `audit` 關改 → 停在 audit(自己關卡內修正);在 `approve` 關改 →
  退回 audit 重審。這是既有規則,沒有改。
- 教訓:**「使用者說做不到」不一定等於權限不足**,先看他站的那一頁有沒有那顆按鈕。
  這批兩件事都是同一個形狀 — 能力早就在系統裡,只是使用者站的位置看不到。

### 追加(同日)— 「改了日誌也要通知」+ migration-2.33 已上 production

- 業主追加要求:除了意見,**日誌被改**也要發消息。事件 `log_edited`,兩條路徑都接:
  - `saveLogAction` 的 post_edit(助理 / 老闆 / 主任的送出後編輯)→ 帶
    `changed_fields` 轉成中文欄位名(`FIELD_LABEL` 從 log-diff 匯出),
    body 直接寫「改了:施工工項、照片」。
  - classic 重送(主任改完退回的日誌按送出核定)→ 這條路徑不寫 revision、
    算不出差異,`changedLabels` 傳 `null`,body 寫「已修正並重新送出」。
- **首次送出不發消息**:每天每份日誌都發一則會把真正要看的意見洗掉,
  而「有新日誌待審核」導覽列的紅字已經涵蓋。只有**重送**才發 —
  「你退回的那份改好了」是有話要說。
- 重送的消息多發給**全部辦公室助理**(`createAppMessages` 因此加了 `roles` 參數),
  收件人跟既有的 `notifyLogResubmitted`(LINE)一致 — 差別只在這條不需要綁定。
- **migration-2.33 已直接在 production 執行**(2026-08-04,Evelyn 授權,
  經 Supabase MCP `apply_migration`;ref `giclppjyuguylbqvjozx`,以 11 案件 /
  34 日誌 / 24 帳號確認是正式站)。驗證:RLS enabled、2 條 policy、4 個索引、0 筆資料;
  security advisor 沒有因這張表新增任何警告。執行狀態記在 MIGRATIONS.md 第 37 列
  與 migration-2.33.sql 檔頭 — **不要再當成「還沒跑」**。

## 2026-08-04(再續)— 核定雙簽做成開關 + 19 份單簽日誌回填為已核定(migration-2.34)

業主:「第二個核定人還沒到位,暫時先把要有第二個核定人核定完才結案的功能關掉
(或許在設定頁做一個 switch),然後幫我把目前已核定的那些都當做已核定完成。」

### 1. 為什麼是開關,不是拿掉

雙簽是 2026-07-20 業主自己拍板的內控機制(兩個人簽 = 一個人不能獨自放行對外文件)。
現在關掉是**人力現況**而不是規則改變 — 第二位核定人到職那天要能一鍵恢復。
所以做成 `app_settings` 的一列 + `/staff` 頁的 switch,不改程式、不用重新部署。

- **不用「把第二個 owner 帳號停掉」來達成**:`requiredApproveSignatures()` 是數 owner
  帳號數,靠帳號數推規則太隱晦 — 「為什麼日誌卡住?」的答案不該是「因為某個帳號存在」。
  設定要能被看見、被說明、被還原。
- 順手修掉一個潛在卡死:原本數 owner 帳號**沒有濾 `is_active`**,離職的核定人被停用後
  仍被算成「還有第二個人可以簽」,日誌會永遠等不到那一簽。改成只算啟用中的。
- **降級方向要對**:設定讀不到(migration 沒跑 / 查詢失敗 / 那列被刪)一律 fallback
  成**雙簽**,也就是這個功能上線前的行為。安全預設是「比較嚴」的那一邊。
- 開關寫入走 service-role(app_settings 沒有 INSERT/UPDATE policy),角色用
  `requireManager()` 擋;誰改的記在 `updated_by`,並由既有 `audit_trigger_fn` 留一筆
  audit_logs(這也是為什麼這張 key-value 表要有 `id uuid` — trigger 用 NEW.id 當 record_id)。

### 2. 19 份日誌的回填

當時 production 卡在核定關的 19 份**全部**都已經有 Phil 的一簽(0 份零簽名、
0 份雙簽),日期 7/15–8/3,PDF 一份都還沒產。單一 transaction 內:
原值(整列 jsonb)寫進 `audit_logs` → update 成 `approved` + `current_stage=null`
→ 三道自我檢查(筆數必須是 19、不可有零簽名的被標成已核定、更新後狀態必須正確),
任一不符就整筆 rollback。結果:已核定 13 → 32,核定關待辦 0。

- `approve_signatures` 保持 1 **不動** — 那是事實,不要為了好看去改。
  PDF 的簽核欄本來就是照 `log_approvals` 實際筆數畫,一位就畫一格,不會破版。
- **刻意不發通知**:回填是資料修補,不是誰簽了名。19 份 ×(主任+經手人)的消息與 LINE
  只會洗版,而且日誌狀態在他們清單裡本來就看得到。
- 這 19 份的 PDF 要另外補 → 順手把 `/reports/regen-pdfs` 加上「只補還沒有 PDF 的」模式
  (原本只能整批重產,32 份要等很久,其中 13 份根本不缺)。

### 3. 影響與風險(已跟業主說明)

- 單簽期間任何一位核定人都能獨自完成核定 — **包括 `測試-owner` 這種測試帳號**。
  測試完應該把它停用(停用後啟用中的 owner 只剩一位,即使之後把雙簽打開也會自動退回單簽)。
- 這 19 份日誌的 PDF 只會有一位核定人的簽名。文件本身沒有不實 —— 它忠實呈現
  「當時只有一個人簽」,而回填的理由、時間、原值都在 audit_logs 查得到。
- 之後把雙簽打開,已回填的不受影響(它們已經是 approved);但若那時把某份撤回核定,
  重走核定就會需要兩簽。

## 2026-09-03 — 登入失效在 production 變成「發生錯誤 2301085382」

業主從 LINE 通知點進 `/approvals/[id]`，看到整頁「發生錯誤」+ 一段英文 + 錯誤代碼
2301085382，三秒後按「回首頁」又正常。Vercel log 對照 digest：其實是 `Error: 請先登入`
從 `lib/auth/require-role.ts` 丟出來（7 天內 11 次、7 個人，`/`、`/staff`、
`/field-reports`、`/approvals/[id]` 都有）。兩層問題疊在一起：

### 一、production 把 message 遮掉，error.tsx 只能靠 digest

React 在 production 會把 Server Component 丟出的錯誤訊息換成
「An error occurred in the Server Components render…」，只留 `digest`。
`app/error.tsx` 原本用 `error.message.includes("請先登入")` 分類 —— 本機 dev 看起來對，
上線後永遠落到 generic，使用者看到的是嚇人的英文樣板文。

- 新增 `lib/auth/error-codes.ts`（client 可 import）：`AUTH_REQUIRED` / `FORBIDDEN` /
  `PROFILE_LOAD_FAILED` 三個代碼 + `classifyError()`。**digest 優先，沒有才看 message**。
- `require-role.ts` 丟的 Error 一律 `Object.assign(new Error(msg), { digest })`。
  Next.js 16 看到已有 digest 會原樣保留（`create-error-handler.js`），不會另外算 hash。
- error.tsx 的登入失效改成**「重新登入」＝ 先 `logoutAction` 再導向**，不是連到 `/login`：
  cookie 可能還在（例如有 auth user 但沒 profile），middleware 會把「已登入」的人從
  `/login` 彈回首頁，變成迴圈。

### 二、profiles 查詢「失敗」被當成「查不到」

`loadActor` 原本 `const { data: profile } = …maybeSingle()`，error 直接丟掉；連線或 DB
暫時性錯誤 → `profile` 是 null → 走進「有 auth user 但沒 profile」那條 → 丟「請先登入」。
使用者明明登入著。這也解釋了為什麼三秒後首頁正常。

- 拆出 `loadProfile()`：有 `error` 先原地重試一次，再失敗丟 `PROFILE_LOAD_FAILED`
  （error.tsx 顯示「連線暫時出了問題」+ 重試鈕），並把 user id / error code 寫進 log ——
  以前這條路完全沒 log，只能猜。
- 真的沒 profile 也補一行 `console.error`，下次能直接看到是哪個帳號要人工處理。

### 三、`/approvals/[id]` 自己 `getUser()` + `user!.id`

違反鐵則 9，而且 layout 與 page 平行 render，layout 的 `redirect("/login")` 擋不住 page
先在 `user!.id` 炸掉。改用 `tryGetActor()`（同 request 內與 layout 共用快取），
順便少一次 `profiles` 查詢。

沒有 migration。順帶看到 cron `recheck-stuck-pdfs` 每天報
`daily_log_revisions.created_at does not exist`（retention 用錯欄位，應為 `edited_at`），
另開任務處理。

## 2026-09-08 — 「本日無施工」一鍵送單

業主：沒施工的日子（下雨、放假、等材料）主任也要送日誌，而且**一樣走完整簽核**。
現況是主任手 key「無施工」硬送 — 但表單本來就擋「至少 1 個工項」，實際上送不出去，
production 查了 135 份日誌也找不到固定寫法（零工項的兩份都是助理事後把工項刪掉的）。

### 做法

- **旗標放 `daily_logs.manpower` jsonb**（`no_work: true` + `no_work_reason?: string`），
  沒有 migration。manpower 本來就是「加欄位不用 migration」的擴充點，而「無施工」語意上
  也就是出工 0 人。要篩選時 `manpower->>'no_work'` 一樣查得到。
- **表單**（`/logs/new`、編輯頁共用）：日期／天氣區塊下方多一張「今天沒有施工？」卡，
  按「本日無施工」後 出工 / 一 / 二 / 三 / 四 / 舊資料 整段收起，只剩照片、重要事項、簽名。
  原因是選填（天候不佳 / 例假日 / 等材料 / 業主要求暫停 chips，也可自己打）。
  已勾的工項留在 state（按「取消，今天有施工」會還原），但送出時工項 / 人數 / 外包一律送空。
  localStorage 草稿一併記住旗標。
- **Server**（`saveLogAction`）：`no_work` 時放行零工項；反過來「標了無施工卻還帶工項」
  直接擋（矛盾資料）。其餘流程零改動 — status / stage / 簽名 / 通知 / PDF 觸發都跟平常一樣，
  這正是業主要的「一樣要簽核」。
- **顯示**：列表與待簽核卡片掛「無施工」標籤、詳情頁 / 簽核頁把「未填工項」的空狀態改寫成
  「本日無施工（原因）」、簽核摘要卡的工項數顯示「無施工」、PDF 表頭下多一段「本日無施工」。
  簽核頁的「本案還有 N 個合約內工項本日未填」對照在無施工時**跳過**（不然會把整案列成漏填）。
- **編輯軌跡**（`lib/log-diff.ts`）：助理把無施工改成有工項（或反過來）會列「本日無施工 是→否」
  與原因變化。

### 沒做 / 注意

- 沒有擋「同一天同一案已經有一份有施工的日誌，又送一份無施工」— 跟現況一致（本來就允許
  一天多份，表報編號用 seq 區分），由助理審核時判斷。
- 儀表板「超過 5 天沒新日誌」的紅燈把無施工日誌當成正常日誌計入 — 這是刻意的，
  業主要的就是「沒施工也有紀錄」。
- 待簽核的「無工項」快速篩選仍會把無施工日誌列進去（它們確實零工項），卡片上有標籤可分辨。

## 2026-09-09 — 雙簽拿掉，換成可選的「審閱關」+ 新角色「審閱人」

業主改口兩件事：
1. 核定**維持一位**核定人簽完就產 PDF（第二位核定人始終沒到職，雙簽從 2026-08-04 起就一直關著）。
2. 多一個角色，「在系統上簽核就好，不用進到 PDF 裡」— 性質像顧問，但畫面上不要寫顧問，
   要一個「像是審核什麼的」名字，且不能跟現有關卡撞名。

### 命名

現有關卡：填表（fill）／審核（audit，助理）／核定（approve，核定人）。新的叫**「審閱」**，
角色叫**「審閱人」**（enum `reviewer`）。「審閱」跟「審核」「核定」都不重覆，語意是
「看過、簽個名」，剛好對上「在系統上簽核就好」。曾考慮「會簽」，但尾字是「簽」，跟 PDF 上的
「簽核」容易混。

### 做法

- **stage 沿用 `review`**：這個 enum 值原本是「主任複核」，production 從沒啟用
  （log_approvals 零筆 stage='review'；2026-09-09 查證），直接改給審閱人用，stage enum 不用動。
  role enum 加 `reviewer`（migration-2.35，**要單獨先跑**：新 enum 值不能在同一個
  transaction 裡被 policy 引用）。RLS 與設定在 migration-2.36。
- **位置**：audit 通過後 → review → approve。是**閘門**（審閱人不簽日誌不會往前走），
  否則「簽核」沒意義。
- **可開關 + 自動跳過**：`app_settings.approval.review_stage_enabled`（預設 false）；
  開著但沒有任何啟用中的審閱人 → 自動跳過（`isReviewStageActive()`）。這是雙簽時代
  「只有一位老闆就卡死」的教訓直接搬過來。人員管理頁原本的「核定簽名規則」開關換成「審閱關」。
- **不進 PDF**：`omitReviewStage()` 在 PDF 元件入口就把 review 關的簽名**與意見**都濾掉。
  意見也濾是為了一致 — PDF 對外，審閱人的痕跡一律不出現；系統內的簽核歷程、「我簽過的」照常。
- **雙簽整套刪除**：`lib/approvals/dual-sign.ts`、`approve_signatures` 的讀寫、
  「已簽過的先不顯示」過濾、「通知另一位核定人」、批簽的 awaitingSecond 全部拿掉；
  核定關變成一個條件式 UPDATE（status=approved）。欄位 `approve_signatures` 留在 DB 不刪。
- **role↔stage 對照集中到 `lib/approvals/stages.ts`**：以前 actions / approvals 頁 /
  詳情頁 / layout / pending-signables 各抄一份，這次一併收掉。
- **主任的「待複核」入口拿掉**：那一頁永遠是空的（複核關從沒啟用），手機 tab 換成「請假」
  （主任要簽現場人員的假單，以前手機版沒入口）。
- 審閱人能看的：待審閱、我簽過的、日誌（唯讀）、案件總覽（唯讀）、請假（自己的，直接給
  owner 簽）、消息。不給儀表板／人員／報表。請假階層不把 reviewer 插進去 — 他不簽別人的假。
- LINE：新事件 `log_to_review` / `log_batch_to_review`（分類同「日誌待簽核」）；
  審閱人沒有自己的 Rich Menu 圖，借用助理版。

### 上線順序

程式先 push（沒有 reviewer 帳號、設定不存在 → 行為 = 三關單簽，跟現況一樣），再跑
migration-2.35 → 2.36，然後在人員管理頁建審閱人帳號、打開審閱關。
production 現有三個 owner 帳號（Phil、管理員、洪冠菁）— 哪一位要改成審閱人由 Evelyn 跟 Phil 確認，
改角色在人員管理頁「編輯」即可。

## 2026-09-13 — 審閱關改成「加簽」：跟流程無關

09-09 那版把審閱做成閘門（audit → review → approve，審閱人沒簽核定人收不到）。
Evelyn 跟業主確認後，業主原話：「這個審閱動作跟流程無關，辦公室簽完後隨時可隨意加簽，
然後只出現在系統上，都不用出現在 PDF。」— 所以不是關卡，是**旁支的一筆紀錄**。
migration-2.35 / 2.36 當天已在 production 跑過，改動在那之上。

### 改成什麼

- **不是關卡**：`STAGE_FOR_ROLE.reviewer = null`，三關流程回到 fill → audit → approve，
  `approveStageAction` 不再有動態下一關。審閱關開關（`approval.review_stage_enabled`）、
  人員管理頁的開關 UI、`isReviewStageActive`、LINE 的 `log_to_review` 事件全部拿掉。
- **加簽 = `endorseLogAction`**：條件是 `canEndorseLog`（status=approved，或 submitted 且
  current_stage=approve，即辦公室審核已通過）；只 insert 一筆 stage='review' 的 log_approvals，
  daily_logs 不動。同一輪只能簽一次（以 submitted_at 為界）；有意見才發站內消息。
  已核定的日誌也能補簽 — 業主說「隨時」，而且加簽本來就不影響 PDF。
- **審閱人的 /approvals 是「加簽」清單**（`endorse-list.tsx`）：audit 已過、這一輪還沒簽的
  最近 100 份，最近的在前。**沒有紅色待辦數字** — 簽不簽隨意，不該像待辦一樣催人。
  詳情頁沿用簽核頁（摘要 / 工項 / 照片都要看），`ApprovalActions mode="endorse"`：
  沒有「退回」分頁，按鈕是「加簽」。日誌詳情頁右上也有「加簽」按鈕（這一輪簽過就不顯示）。
- PDF 一樣用 `omitReviewStage()` 濾掉；簽核歷程、「我簽過的」照常顯示「審閱」。
- **migration-2.37**：drop `logs_reviewer_stage_update`（加簽不動 daily_logs）、
  delete `approval.review_stage_enabled`。`app_settings` 現在是空表，留給下一個設定。

### 為什麼不做「核定完就不能補簽」

業主說「隨時」。而且加簽不進 PDF、不改狀態，事後補簽沒有任何副作用；
反過來限制了只會讓審閱人漏簽的那份永遠補不回來。

## 2026-09-26 — 人事／薪資系統規畫 + Phase A（migration-2.40）

業主要一套人事系統：保留打卡，新增排班表登記、正職月薪／日薪人員的薪資計算，
「以上內容請盡可能讓後台可彈性設定，因為此人事／薪資系統有可能還會再給其他餐飲服務業的分公司使用」。
原始需求：一天 8 小時、一週 5 天；超過 ×1.33、勞基法另有 ×1.66，助理以上可手動設；每 3 個月績效獎金，
該季工作天數滿 → 天數 × 200，Q1 在 6/5 發；遲到目前不扣但要有機制。

### 規畫（全案）

三個新模組、只加新表不動舊表：**員工薪制檔案、排班表、薪資計算引擎**。
現有的 `attendance_events`（打卡）、`leave_requests`（請假）、`app_settings`（設定表）都是現成地基。
分 A（薪制／規則）→ B（排班）→ C（工時對帳）→ D（月結／季獎金／薪資單）→ E（遲到扣款啟用、多班別）。
排班先於薪資：遲到判定（實際打卡 vs 排定時間）與季滿勤（排定天數 vs 實到）都靠它當基準線。
薪資永遠當下即算、不預存，只有月結確認那刻落快照 — 改規則、補打卡都不用重算 job。
UI 安插：桌機 nav 多「薪資」；工人手機**不加第六個 tab**，之後班表做成打卡頁的一張唯讀卡。

### Evelyn 五個拍板（2026-09-26）

1. 季滿勤天數 → 後台可設，預設 60 天（13 週 × 5 = 65，扣國定假日；春節那季可覆寫）
2. 季 = 1–3 月、4–6 月…；Q1 隨 5 月薪資在 6/5 發（季末後第 2 個月，發薪日 5 號）
3. 權限分開：規則設定 = 助理以上；薪資金額 / 月結 = 老闆 + 老闆勾選的助理（`profiles.can_manage_payroll`）
4. 假日倍率照勞基法預設（業主不熟，先合理值）
5. 員工要能看自己的薪資單（Phase D 做 `/my-pay`，只看已確認的月結）

### Phase A 做了什麼

- migration-2.40：`profiles.can_manage_payroll`、`has_payroll_access()`、`employee_pay_profiles`
  （append-only，SELECT 本人或有薪資權限者，寫入 service-role）、`holidays`（種 2026 年 17 天）、
  `app_settings` 種 `payroll.*` 六組預設。自我檢查不過整筆 rollback。
- `lib/payroll/`：settings（zod schema + 預設 + `loadPayrollSettings`）、pay-profiles（`payProfileOn`）、
  holidays（`dayTypeFor`）、access（`hasPayrollAccess` / `requirePayrollAccess`）。單元測試 12 個。
- 頁面：`/payroll`（入口 + 薪制總覽）、`/payroll/settings`（六組各自儲存）、`/payroll/holidays`；
  `/staff` 卡片與表格多「薪制」按鈕（PayModal：類型、金額、生效日、歷史），老闆編輯助理時多「可處理薪資」勾選。

### 為什麼這樣做

- **薪資金額另開表**：`profiles` 是全員可讀（主任跨案件是設計），加欄位等於工人看得到全公司薪水。
- **append-only 而不是 UPDATE**：算以前月份要用當時的金額；同生效日重填 = 打錯修正，取 `created_at` 最新。
- **旗標不進 `loadActor`**：migration 沒跑時 select 不存在的欄位會讓全站登入炸掉；另查一次、查不到當沒權限。
- **規則每欄都有 zod 預設**：設定壞掉不能變成另一套規則；缺 key、缺欄位、型別錯都回預設。
- **倍率預設 1.34／1.67 不是 1.33／1.66**：勞基法是加給 1/3、2/3，四捨五入要往上。做成設定，業主要改隨時改。
- **假日只放平日**：國定假日落在週六日時實際放的是補假日；週六日本身由 `rest_day_weekday` / `regular_off_weekday`
  決定，餐飲店休週一也能設。
- **勞健保／勞退／所得稅不做**：另一個規模的功能；月結留手動加減項先手填。

### 還沒做 / 注意

- Phase B–E 見 PROJECT.md「人事／薪資」節。
- 2026 假日是照人事行政總處行事曆填的，助理要對一次；2027 年底前要自己加（頁面可加）。
- `/payroll` 目前 field_assistant / site_supervisor / reviewer 進不去；員工端的薪資單在 Phase D。

## 2026-09-26（續）— 人事／薪資 Phase B：排班（migration-2.41）

Phase A 上線同日接著做。排班是遲到判定與季滿勤的基準線，所以排在薪資計算前面。

### 做了什麼

- `shift_templates`（班別範本）+ `schedule_entries`（某人某天的班）；RLS 範本全員可讀、
  班表本人與 office_staff / owner / site_supervisor 可讀；寫入 service-role。種一筆「日班 08:00–17:00 休 60」。
- `/schedule` 週曆：人員 × 7 天的格子，點格子開編輯（班別下拉、案件、自訂時間、兩頭班最多 4 段、備註、清掉這天）；
  「快速排班」把一個班別填進勾選的人 × 星期幾（**只填還沒排的**）；「複製上週」把上週有排班的人整週覆寫。
  角色 / 公司篩選；表頭帶假日名稱、週末與假日灰底。
- `/schedule/templates`：新增、編輯、停用班別；顯示扣休息後的工時、跨日標記。
- 打卡頁下方「本週班表」卡（`components/week-schedule-card.tsx`）：只查本人這一週，沒排班或表不存在整張不顯示。
- 桌機 nav：助理、老闆多「排班」；主任也多「排班」（唯讀，看工班誰在哪個工地）。手機不加 tab。

### 為什麼

- **一天多筆而不是一筆多段**：餐飲兩頭班（11–14、17–21）是兩段獨立的班，各自可綁不同工作；
  用 partial unique index（同人同天同班別 / 同起始時間）擋重複就好。
- **整天覆寫而不是逐筆 CRUD**：格子點開就是「這天的全部」，存檔 = 那天長什麼樣；少一堆 id 對帳。
  代價是先刪再寫沒包 transaction，validation 都在刪之前做，失敗面很小。
- **快速排班只填空格**：裕民每週要的是「全員週一到週五日班」，但助理已手排的例外（支援別案、請假）不能被蓋掉。
  複製上週則是刻意覆寫 — 語意就是「跟上週一樣」。
- **班別不刪只停用**：舊班表指著它；停用後排班選不到、已排的照舊顯示，薪資回溯也算得出來。
- **主任唯讀能看全部**：跟「主任跨案件」設計一致；他要知道明天誰會到哪個工地。
- **工人不加 tab**：手機底部已 5 個；班表放在他們每天開的打卡頁，一眼看到今天的班。

### 還沒做 / 注意

- 排班目前不擋「同一人同一天排在兩個案件但時間重疊」— 助理自己看。
- 沒有「請假自動從班表拿掉」— 請假單核准後班表照舊，Phase C/D 計算時以請假優先。
- 班表沒有通知（排好不會推 LINE）；業主沒要求，先不做。

## 2026-09-26（再續）— 排休（migration-2.42）+ 桌機導覽列改版

### 排休

Evelyn 問「一般是不是會讓員工至少指定一些需要排休的日子」— 會，台灣餐飲／零售的排班系統幾乎都有，
而且比「員工預排 → 辦公室確認公布」那套輕得多。拍板：**不用核准、裕民也開**。

- `day_off_requests` 一人一天一列。本人寫刪自己的（RLS insert/delete own），排班的人可讀全部。
  沒有狀態、沒有簽核 — 它是給排班者的提醒，真正的決定權在排班的人。
- 跟請假分清楚：排休在班表**排出來之前**；請假是班表已排、事後不能來。所以**已排班的日子不能標排休**
  （提示走請假），排休日排班時再問一次但不擋。
- 規則放 `payroll.day_off`：開關、每月上限（0 = 不限）、截止日（0 = 不限；20 = 每月 20 號後不能再標下個月）、
  至少提前幾天（預設 1）。裕民全不限；餐飲分公司再設。
- 員工端放在打卡頁（迷你月曆，44px 觸控），不加 tab；`dayOffBlockedReason()` 前後端同一套規則。
- 順手補 `schedule_entries` 的 audit trigger（排班是薪資基準線，誰改了要留底）。

沒做：週期性不可上（例如學生固定週二晚上）、排休原因必填、排休通知排班者 — 等餐飲分公司真的用再說。
「員工預排 → 辦公室確認公布」整套（草稿／正式狀態、公布通知、換班申請、法規檢查）記錄在對話裡，
Evelyn 確認**預排不是必要流程**，先不做；法規檢查（班距 11 小時、七休一、週 40 小時）另外開一批。

### 桌機導覽列

助理／老闆桌機 nav 到 12 項（含系統監控），原本 `md:flex` 不換行，粗估 1,390px，1280 的筆電就被右側帳號區擠爆。
改法（`components/desktop-nav.tsx`，純 CSS 斷點）：primary 直接放；人員管理／排班／薪資收成「人事 ▾」；
我簽過的／現場回報／報表／系統監控是 secondary，2xl 直接放、其餘收「更多 ▾」；logo 文字依寬度縮；
姓名區塊 xl 才顯示。主任 9 項同樣處理（日誌／打卡／現場回報／我的案場／請假直接放，其餘 secondary）。
現場人員、審閱人各 5 項不動。手機底部 tab 沒動。

踩到一個 Tailwind v4 的坑：連結 base class 已有 `inline-flex`，再加 `hidden 2xl:inline-flex` 時 `hidden` 輸給
`inline-flex`（兩個 display utility 同層級，看 CSS 產生順序），secondary 在窄螢幕照樣顯示。
改成把 secondary 包一層 `hidden 2xl:flex` 的容器就對了。
實測（本機 dev、老闆帳號）：768 時 nav 與右側區距 32px、1024 距 93px、1280／1536 寬裕，下拉項目正確。

## 2026-09-27 — 人事／薪資 Phase C：工時對帳（無 migration）

### 做了什麼

- `lib/payroll/work-hours.ts`：純函式引擎。`pairEvents`（配對＋異常）、`leaveHoursOn`（請假重疊時數）、
  `computeWorkHours`（每日拆解＋月彙總）。17 個單元測試涵蓋配對、跨日、漏卡、分段倍率、休息日、假日、
  單位捨去、遲到寬限、早退、缺勤、請假、月上限。
- `lib/payroll/work-hours-data.ts`：一次撈齊 profiles／attendance_events（fetchAllRows，多抓隔天半天給跨日下班卡）／
  schedule_entries／shift_templates／holidays／核准的 leave_requests，逐人跑引擎。表不存在回 `missingTables`。
- `/reports/work-hours`：月份＋人員篩選、異常清單在最上面（漏卡連到 `/reports/attendance?user=&from=&to=` 補登）、
  全員彙總表（點列看明細）、單人每日明細、Excel 三張 sheet（彙總／每日明細／異常）。
- `/reports` 與 `/payroll` 入口各加一張卡。

### 為什麼

- **配不起來不猜**：漏卡的那段算 0 工時＋列異常，而不是「假設做到 17:00」。薪資是證據，猜錯比空著更難收拾；
  補登功能本來就有，補完這頁自動重算。
- **相隔 > 18 小時當漏卡**：忘了打下班卡、隔天又只打下班卡的情況很常見，直接配成 24 小時工時會算出天價加班。
- **歸屬上班那天**：餐飲晚班 18:00–02:00 是一個班，不能被午夜切成兩天各自算加班。
- **有排班一律平日**：週六排了班就是正常工作日，不是休息日加班；沒排班的週六出勤才是休息日倍率。
  這是排班要先做的原因（Phase B 在 C 前面）。
- **超出分段沿用最後倍率**：勞基法平日加班最多 4 小時，第 5 小時起法律上不該發生；系統不擋、照最後一段倍率算、
  月上限那條會亮黃。餐飲分公司若有不同分段可在設定加第三段。
- **休息扣法分兩種**：有排班用班別的休息分鐘（兩頭班各扣各的）；沒排班用「單段超過 6 小時扣 60 分」，
  避免週六臨時出勤 4 小時也被扣 1 小時。
- **只算時數不算錢**：對帳頁不需要薪資權限，助理可以先把漏卡、缺勤整理乾淨；金額等月結，那時才乘時薪、才需要授權。

### 還沒做 / 注意

- 引擎不知道「請假的那幾個小時有沒有排班」— 請假只影響缺勤判定與請假時數，不從排班時數裡扣（Phase D 用給薪比例處理）。
- 一天跑兩個工地的兩段各自扣不扣休息：目前沒排班時每段超過 6 小時各扣一次，有排班時只扣班別的休息；
  若裕民實際狀況是「中午休息一次」而兩段都短於 6 小時，就不會扣 — 觀察一個月再調 `auto_break_after_hours`。
- 早退只記錄不扣款（業主沒要求）。

---

## 2026-09-27 — 請假代理人:主任請假時,現場人員代送施工日誌(migration-2.43)

> Phil 反映過:「工地主任請假的時候就沒人可以送工作日誌。」日誌只有主任 / 老闆能填,
> 其他主任各自有工地,不會去補別人的。Evelyn 要求在請假頁「可以指定代理人」,讓現場人員來送。

### 做了什麼

- **請假頁**:工地主任填新請假時多一欄「代理人(選填)」,只列在職的現場人員。
  假單詳情頁有「代理人」區塊,主任本人 / 辦公室助理 / 老闆可以在請假結束前更換或取消。
  被指定、被取消都會通知代理人(站內消息 + LINE)。
- **代理人的入口**:現場人員平常沒有日誌;代理期間「打卡」「回報」頁最上面出現「寫施工日誌」卡,
  導覽列多「代理日誌」(手機多一個「日誌」tab)。`/logs` 對現場人員只列自己的代理日誌。
- **代理日誌**:`supervisor_id` = 代理人(他填表、他簽名、退回由他改),`proxy_for` = 請假的主任。
  列表、簽核頁、LINE、PDF 都顯示「王小明（代理 陳主任）」;PDF 表頭「工地主任」寫請假的主任、註明代理填寫,
  簽章欄寫「填表（代理人）」。請假的主任看得到代理日誌(唯讀),簽核意見 / 退回也會發站內消息給他。
- **順手修的舊 bug**:profiles 的 RLS 只讓主任 / 現場人員讀自己那列,所以主任在請假頁看別人的假單時
  申請人是「—」、簽核進度沒有簽核人名字、退回的日誌看不到誰退的。改用 `loadProfileNames()`(service role、只給名字)。
- **順手修的舊 bug(2)**:刪草稿時,已經併進這份草稿的現場回報會卡在「已併入」(FK 把日誌 id 清成 null,
  狀態沒改),從所有待整合清單消失。`deleteLogAction` 現在刪之前先記下是哪幾筆,刪成功後退回「待整合」。

### 為什麼這樣定

- **只給工地主任的假單、只能選現場人員**:其他主任本來就能替任何案件寫日誌(2026-05 拍板主任跨案件),
  指定主任當代理人沒有任何作用;真正缺的是「在工地的人」能送。現場人員請假、助理請假沒有日誌要代送,不顯示這欄。
- **送出假單就生效,不等核准**:主任的假要辦公室 + 老闆兩關,老闆常常隔天才簽。主任早上請病假、
  代理人傍晚要送當天日誌,等核准就又卡住 — 這正是 Phil 抱怨的狀況。代理日誌照樣要審核 + 核定,
  假單最後被退回也不會讓一份沒人看過的日誌生效。
- **只能填請假期間那幾天(台北日期)**:代理的單位是「哪幾天的日誌」,不是「哪段時間可以操作」。
  所以退回的代理日誌過幾天才改好重送也送得出去;但請假期間以外的日期一律不行。
  入口(卡片、導覽列、新增未簽約)開到請假最後一天 + 3 天,讓代理人隔天早上補最後一天。
- **supervisor_id 放代理人而不是請假的主任**:所有「誰的日誌」「誰能改」「退回通知誰」的程式都看 supervisor_id,
  放代理人等於整套自動成立(RLS 也只多一條 policy);放主任的話每個地方都要改成「主任或代理人」,
  而且主任在休假,退回通知給他也沒人改。請假的主任另外記在 proxy_for,顯示與通知用。
- **代理人不開送出後的 silent 編輯、不能複製日誌、不能下 PDF**:代理人是臨時的,送出後要改讓辦公室退回
  (那條路有退回原因、有紀錄);複製會把主任平常的日誌帶進代理期間以外的判斷,沒必要;PDF 本來就只給管理端。
- **防偽**:代理判斷在資料庫用 SECURITY DEFINER 的 `is_log_proxy()`,而且看申請人「現在」的角色是不是工地主任
  — 不能只信假單上的 applicant_role,不然現場人員自己開一張假單指定同事,就能讓同事寫日誌。
- **順便補上請假單守門(同一支 migration)**:代理權限從假單來,但假單原本只靠 server action 守 —
  申請人可以直接把自己的假單改成 approved、主任可以改任何一張現場人員的假單(他在簽核鏈上)。
  審查時抓到兩種攻擊:主任塞一張「已核准、一整年」的假單讓工人長期代寫且不出現在任何待簽清單;
  主任把工人的假單改成別的主任的名字再指定代理人,冒充「代理 B 主任」。
  → `guard_leave_request_write`:新假單的角色 / 簽核鏈 / 第一關依申請人實際角色核對、只能簽核中、最多 30 天;
  送出後內容不能改;狀態只能照流程走;代理人只有申請人或辦公室 / 老闆能改。
  這也是 SECURITY.md 第二批列著的「申請人可以把自己的假單改成 approved」,而工時對帳(Phase C)
  也讀已核准的假單,一起補掉。
- **併現場回報不開 RLS**:第一版開了「現場人員可以改 pending 的回報」,審查發現 PostgreSQL 的
  UPDATE policy 是所有 USING 各自 OR、所有 WITH CHECK 各自 OR,不是一條一條配對 —
  跟「作者可以改自己的回報」合起來,任何現場人員都能把別人的回報改成自己的再刪掉。
  改成 `saveLogAction` 驗完代理身分、日誌存好之後用 service role 併,只限同一案件、待整合的回報。
- **新建只在代理期間、改退件不限時**:DB 分成 insert / update / delete 三條 policy,新建要 `is_log_proxy(…, true)`
  (今天在請假第一天 ~ 最後一天 + 3 天),修改只看日期;代理人送出後不能自己改(trigger),要改請辦公室退回。
- **LINE 分類多一個「請假代理」、各角色預設開**:其他分類對主任 / 現場人員是白名單(預設關),
  但這個只發給被指定的那一個人、一個月沒幾則,不知道就沒人送日誌。站內消息一定發(現場人員多半沒綁 LINE)。

### 程式在哪

- 規則:`lib/leave-proxy.ts`(純函式、13 個測試)+ DB `is_log_proxy()` / `has_proxy_duty()` — **兩邊要一起改**。
- 讀取:`lib/logs/proxy.ts`(`loadMyDelegations` 包 cache、`findDelegation`、`loadProfileNames`、`labelProxyFillers`)。
- 寫入:`saveLogAction`(代理人只能以代理身分填、驗日期)、`submitLeaveAction` / `updateLeaveProxyAction`、
  `createExtraOrUnsignedAction`(代理人只能建未簽約)、`uploadSignatureAction`(開放現場人員)。
- DB:migration-2.43 五條新 policy + 日誌守門 trigger 納入現場人員 + 請假單守門 trigger(新);
  原有 policy 一條都沒動。還原腳本 `migration-2.43-rollback.sql`。

### 還沒做 / 注意

- 辦公室不能「替主任建假單」再指定代理人(主任連請假都沒送的狀況)— 真的遇到就請主任補送,或請其他主任代寫。
- 同時有好幾段代理(兩位主任、或同一位主任請兩次假)時,新日誌頁用 `?leave=<假單 id>` 切換;
  草稿依假單分開存在手機裡。(第一版用主任 id 選,同一位主任的第二張假單會被第一張蓋掉 — 審查抓到)
- 代理人指定 / 取消的通知不去重(`dedupe: false`):「指定 → 換人 → 再指定」每一則都是真的狀態變化。
- 還原腳本會把代理人設定備份到 `_backup_migration_2_43_proxy_ids` 再清空;功能是否啟用看
  `has_proxy_duty()` 在不在(不看欄位 — 還原後欄位還在)。
- 請假結束 3 天後入口就收掉(不能再開新的代理日誌);但已送出的代理日誌被退回,只要假單還有效,
  代理人照樣能從消息 / 日誌頁點進去改好重送(改退件只看日期,不看今天)。

## 2026-09-27 — 主任 / 現場人員看到的別人名字是空的（profiles RLS，無 migration）

同一天請假頁先修過一處（申請人「—」）；這次把主任 / 現場人員開得到的頁面全掃一輪。

### 問題

`profiles_self_read` 只放「本人 + office_staff / owner / reviewer」。正式站唯讀模擬一位主任：
在職 25 人只讀得到自己 1 列；現場回報 182 筆、簽核紀錄 600 筆、編輯軌跡 71 筆、打卡 14 筆，
embed 出來的名字全是 null（這些表本身都是 read-all，只有名字讀不到）。畫面上：

| 頁面 | 主任看到的 |
|---|---|
| `/schedule`（主任唯讀，看工班誰在哪個工地） | 人員列只剩自己 — 等於沒有這個功能 |
| `/field-reports` 列表 / 詳情 | 回報人整個不見 |
| 日誌表單的「待整合回報」（`lib/logs/case-form-data.ts`，代理人也用） | 每一筆都是「未命名」 |
| `/logs/[id]` 編輯軌跡 | 助理改的，編輯人顯示「已離職 / 未命名」 |
| `/cases/[id]` 大事記、打卡時間軸 | 簽核人空白、回報人變「現場人員」、打卡的人除了自己全是「未命名」 |
| `/reports/attendance` | 名字全是「—」、人員篩選只有自己 |

### 怎麼修

- **不放寬 RLS**：policy 整列放行，profiles 有電話、`can_manage_payroll`，放寬等於全員互看電話。
- 名字用 `loadProfileNames()`（請假頁同一招）；名冊新增 `loadStaffDirectory()`（`lib/staff-directory.ts`）。
  都是 service role、只回 id / 姓名（名冊多角色、公司），在頁面自己的角色檢查之後才叫。
- embed 留著當備援：service client 建不起來時，助理 / 老闆照樣有名字。
- 查名字跟既有查詢併在同一個 `Promise.all`，不多等一趟；案件頁原本就有一趟「打卡人名字」，三種名字併成一趟。

### 沒改 / 注意

- 不用改的：`/reports/unsigned`、`cases-overview`、`work-items`（主任只看自己的日誌）、`/logs` 列表（不顯示填表人）、
  `/messages`（主任 / 現場人員沒有日誌關卡，待簽清單是空的）、PDF / 通知 / LINE（本來就 service role）。
- 以後新頁面只要主任 / 現場人員進得去、又要顯示別人的名字，一律照這個做（PROJECT.md「資料庫」節）。
- 順手看到、這次沒動：出勤報表的「下載 Excel」主任按得到，但 `exportAttendanceXlsx` 只給助理 / 老闆（會直接丟錯）；
  消息頁「等你簽核」不會列出主任要簽的現場人員假單（導覽列的請假 badge 有算）。

## 2026-09-27 — 備份加入登入帳號（加密）＋ storage 設定、PDF 字型

原本的每日備份只有 `public` schema 與三個 bucket。Supabase 整個出事（專案被刪、帳號遺失）時，
26 個登入帳號救不回來，而每張表都用帳號 UUID 關聯；storage 的 bucket 設定與存取規則、PDF 字型也都不在備份裡。

### 做了什麼

- `backup.yml` 新增兩步，**排在資料庫與照片上傳之後**（失敗不會擋掉主備份，但照樣紅燈、寄 🚨 信）：
  - 登入帳號：`pg_dump --data-only` 的 `auth.users` + `auth.identities`（跟 08 月搬東京同一招，已實戰過）
    → gzip → OpenSSL CMS 加密（RSA-OAEP + AES-256）→ `r2:…/auth/`，保留 90 天。
  - storage bootstrap：每晚從正式站照現況產生 bucket 設定 + `storage.objects` 規則的 SQL（冪等、不敏感、不加密）。
- storage 鏡像加上 `fonts`（4 檔 ~50MB，repo 裡沒有這些字型檔）。
- `docs/BACKUP.md` 的還原步驟整段重寫：原本的 `psql < dump` 在新專案一定失敗（沒有帳號、schema 語句衝突）。

### 為什麼這樣定

- **要加密**：帳號備份含密碼雜湊，最短密碼只有 6 碼，外洩就能離線暴力破解；每天一份、放 90 天。
- **用公鑰加密、私鑰不放 GitHub**：workflow 只需要公開的憑證（直接寫在 yml 裡），不用新增任何 GitHub secret；
  runner 上解不開是設計。私鑰在 `D:\Evelyn\_secrets\`，**要另留一份給裕民**，遺失的話只剩「同 UUID 重建帳號 + 全員重設密碼」這條退路。
- **選 OpenSSL CMS 不用 age**：OpenSSL 在 GitHub runner、Git Bash、Mac 都現成，還原時不用另外裝工具。
- **storage 設定每晚從現況產生，不靠 migration 檔**：`fonts` bucket 是手動建的、規則散在好幾支 migration，照檔案重播拼不回現況。

## 2026-11-28 — 人事／薪資改向：以會計每日點名為準 + D1 出勤登記（migration-2.44）

### 為什麼改向

老闆娘 Sunny 11/3 給了實際在用的薪資 Excel（`薪資範例檔.xlsx`）並說明做法，跟 9 月規畫的假設對不上：

- **出勤來源是會計每天點名**（每人每天 1／0.5／0 ＋工地＋加班小時＋備註），不是 GPS 打卡，也不是排班。
  「可是他們沒有排班耶，他們想請假就請假」— 工地人員跟工地的頭說，會計算薪水時才看到。
- 工地人員以**天**計薪，只有加班算小時。辦公室是底薪＋固定項目。
- 薪資是一串**具名加減項**，不是「本薪＋加班＋獎金」三項；勞健保要照級距帶。
- 正式站佐證：打卡只有 7 月的 14 筆、班表 0 筆 — B／C 兩期蓋在「會打卡、會排班」上，裕民實際不會走。

Evelyn 同日拍板：**餐飲分公司暫不考慮**（不再為它保留彈性）；**介面要簡單好懂、排版明確有設計感**；
加班費與週六日**先照他們現行公式做**，列為待確認（公式等於時薪 × 1.26，低於法定 1.34；週六日無加給）。

### D1 做了什麼

- `attendance_days`（migration-2.44）＋ `/payroll/attendance`：每日點名、整月總表、調整名單。
- `/payroll` 首頁改成「每月三步驟」（出勤登記 → 加減項與勞健保 → 月結與薪資單），設定收成一個小清單，
  排班表／打卡工時對帳降成一行「其他工具」。桌機「人事 ▾」第一項改成出勤登記。
- 跟施工日誌整合（Evelyn 要求）：不改日誌表單，先用**已經有的資料**當線索 —
  送出日誌的人、送出現場回報的人、GPS 上班打卡 → 一鍵帶入工地；日誌的本日出工人數對照點名人數。

### 為什麼這樣做

- **「還沒點名」跟「沒來」分開**（沒有列 vs `days = 0`）：她的 Excel 兩者都是 0，但系統要能提醒哪幾天漏點，
  也要能分辨「特休的 0」和「忘了填的空白」。
- **工地存 label ＋可選 case_id**：她的寫法有「20號倉庫」「桃園體檢.桃機辦證」這種不是案件的地方，
  硬要求選案件會逼她亂選；對得到案件的帶 id，之後算各案人工成本用得到。
- **線索只提示、不自動寫入**：出勤是算薪水的依據。主任送了日誌不代表整天都在、也不代表全天；
  自動寫入等於系統替會計做決定，錯了沒人發現。按一下帶入的成本很低。
- **整天一次存、換日期自動先存**：一格一格自動存會讓「放棄修改」沒有意義，也會排一長串 server action；
  一個儲存列＋離開前自動存，行為可預期。
- **名單預設不列核定人**：老闆不領日薪、不該每天出現在點名表；`payroll.roster` 可個別列入／排除（測試帳號也靠它藏）。
- **日誌表單這次不動**：2,600 多行，草稿／退回重送／編輯軌跡都綁在一起，是主任每天的主畫面；
  「上工名單」（D1b）獨立一步做。在那之前，日誌的出工**人數**先拿來跟點名對照。
- **排班／排休／工時對帳不刪**：功能都在、資料表也在，只是從主動線拿掉；Phil 之後真的要導入排班再拉回來。

### 驗證

單元測試 10 個（月合計對得上她 10 月的 17.5 天與 25 小時加班、線索合併、對照人數）。
畫面用假資料在本機實際操作過（點名、半天、沒來自動帶假別、同上次、照日誌帶入、儲存列、整月總表 31 天不橫捲）。
migration-2.44 在正式站乾跑通過（含實際寫入／修改／刪除／擋錯值後 rollback）；同日稍晚 Evelyn 同意後已正式套用並驗證。
未做：用真實帳號在正式站走一遍（沒有登入的 session）。

## 2026-11-28 — 人事／薪資 D2：加減項與勞健保（migration-2.45）

### 做了什麼

- 四張表：`pay_items`（項目目錄）、`employee_pay_items`（每月固定）、`pay_month_items`（當月單筆）、`employee_insurance`（每人勞健保）；
  `payroll.insurance`（費率、級距清單）。頁面 `/payroll/items`，薪資首頁「每月三步驟」的第 2 步接上。
- 規則設定頁多一組「勞健保」（費率、員工負擔比例、勞保上限、眷屬上限、級距清單）。

### 為什麼這樣做

- **勞健保用公式算，不存一張級距對照表**：老闆娘說「照級距表帶」，但級距表其實就是「投保薪資 × 費率 × 負擔比例」的結果。
  拿她 10 月的三個金額回推：1,196 = 投保 29,500；1,349 = 投保 33,300；1,654 = 投保 29,500 加 1 位健保眷屬 — 三個都分毫不差。
  存公式的參數（費率）比存幾十列對照表好維護：每年公告只改兩三個數字。級距清單只是下拉選單的選項。
- **每人三種模式（照級距／直接填／不投保）**：照級距是常態；月中到離職勞保按天、健保整月，這種月份不值得做進公式，
  留「直接填金額」當出口；在工會投保的人選「不在公司投保」。**沒設定跟不投保要分得出來** — 沒設定會漏扣，畫面用黃色標出來。
- **勞健保不放進項目目錄**：它是算出來的，放進目錄會有人手動再加一筆變成扣兩次。action 擋名稱、migration 自我檢查也擋。
- **「每月固定」跟「當月單筆」分兩張表**：辦公室的績效獎金、伙食津貼、技能加給每個月一樣，不該每個月重打；
  運動津貼（兩個月一次、憑發票、金額每次不同）、借支、代墊是單筆。畫面上放在同一張卡，用「每月」標區分 —
  會計要看的是「這個人這個月本薪以外是多少」，不是兩個分頁。
- **金額存正數、方向跟著項目**：她的 Excel 也是這樣（數字都是正的，公式決定加減）。存帶正負號的數字，
  哪天有人在扣項填了負數就會變成加錢，而且沒人看得出來。
- **固定項目不做生效日**（不像薪制是 append-only）：月結（D3）會把當月明細整份快照下來，改固定金額不會回頭動到已結的月份；
  現在就做生效日是多一層沒人需要的複雜度。改動有 audit trigger 留底。
- **帶金額的表員工本人也讀不到**：這裡是會計的草稿（可能填錯、月底才確認）。員工看的是月結確認後的薪資單（D4）。
- **每筆立刻存**（點名頁是整天一起存）：這裡的輸入零星、一次一筆，按了儲存就該存好；也沒有「改到一半換頁」的問題。
- **項目名稱照她的 Excel**，只把「借資」改成「借支」（應是筆誤，薪資單上給員工看）；沒進她總計公式的項目（醫藥費、自提 6%、
  伙食費、交通費、代墊費用）加還是扣是照所在區塊推的，列入待確認，辦公室可以在「項目設定」自己改方向。

### 驗證

單元測試 12 個（三個勞健保金額、四捨五入、勞保上限、眷屬上限、辦公室三位的總計 41,755／34,651／39,613、明細順序）。
全部測試 283 個過、lint 0 錯誤、production build 成功。畫面用假資料在本機看過桌機與手機版面，三個對話框都開過。
migration-2.45 在正式站乾跑通過（自我檢查＋實際寫入／upsert／修改／刪除／擋錯值／用過的項目刪不掉，整筆 rollback），**尚未正式套用**。
未做：用真實帳號在正式站走一遍（沒有登入的 session；也要先套 migration）。

## 2026-11-28 — 開測試站（yumin-admin-test）

### 為什麼

到目前為止只有正式站一個資料庫，本機 `.env.local` 也直接連它 — 在本機測任何會寫入的功能都是寫進裕民的真實資料；
migration 只能「乾跑再 rollback」，沒辦法真的套了用幾天。人事／薪資要放假的薪資、勞健保資料才能測，更不可能放正式站。
Evelyn 先前已跟 Phil 講過、Phil 同意每月多 10 美金。

### 做了什麼

- 在裕民的 Supabase 帳號（YU MIN DB，Pro）底下開第二個專案 `yumin-admin-test`（東京，ref `kpvszdxejuhtvmuifhdd`）。
- 結構：照 `MIGRATIONS.md` 的順序重播 `schema.sql`、`storage.sql`、`migration-2.1` … `2.45`（全部一次過，自我檢查都過），
  再用 `docs/schema-fingerprint.sql` 跟正式站逐類比對 — policy、trigger、索引、constraint、enum、設定 key 完全相同；
  欄位、函式只差已知的三項（見該檔開頭）。`fonts` bucket 不在 migration 裡，另外補建。
- 假資料：九個測試帳號（五種角色）、六個假案件、A–F 六個人的薪制／固定項目／勞健保，以及**照老闆娘 10 月的表灌的出勤**
  （灌完自動核對：17／29＋25h／14／17.5／19／19）→ 月結（D3）可以直接拿來對那六個數字。
- 本機：`.env.development.local` 放測試站的值 → `npm run dev` 預設連測試站；`.env.local`（正式站）不動。
- `components/env-ribbon.tsx`：畫面最上面的色條 — 測試站琥珀色；本機開發卻連著正式站時紅色警告；正式站不顯示。
- `scripts/copy-prod-to-test.mjs`：把正式站的日誌相關資料複製一份到測試站（Evelyn 要求，要測真實狀況）。

### 為什麼這樣做

- **開新專案，不用分支／不用個人免費帳號／不用本機 Docker**：要能長期放著、之後能接預覽站給 Phil 試；
  帳號要在裕民名下（對 Phil 的承諾）；免費專案 7 天沒用會暫停。分支功能按小時計費又綁正式專案，長期當測試站不划算。
- **結構用重播 migration 建，不從正式站 dump**：手上沒有資料庫連線密碼（也不該為了這個去拿）；
  而且重播一次順便驗了「照文件真的建得出來」。重播完用指紋比對補上「跟正式站一樣」的證據 —
  因此抓到一個文件跟正式站不一致的地方（`profiles.role` 預設值），無害但記下來了。
- **用 `.env.development.local` 切換，不是改 `.env.local`**：Next.js 只有 `next dev` 會讀它，而且優先於 `.env.local`。
  正式站的設定檔原封不動，`_work/` 裡那些讀 `.env.local` 的腳本行為不變；本機開發自動走測試站，不用記得切。
- **色條兩種顏色**：光有「測試站」標示不夠 — 真正危險的是「以為在測試站，其實連著正式站」。
  本機開發沒有測試站標記時直接亮紅色，設定檔被改掉、被註解掉都看得出來。
- **測試站的 service role key 留空等 Evelyn 自己貼**：那把金鑰 MCP 拿不到（也不該經過對話）。
  留空的效果是伺服器端動作直接失敗，不會拿正式站的金鑰去打測試站。
- **複製正式資料用本機腳本，不經過 MCP**：資料（姓名、電話、簽名路徑）不進對話；
  腳本對正式站的連線包了一層只讀的 fetch，寫入請求在送出前就被擋，這個保證寫在程式裡而不是靠小心。
- **原本建議不要放真實資料**（多一份要保護的個資），Evelyn 的判斷是測試站只有她自己用、要能測真實狀況 — 照她的。
  折衷：LINE 綁定不複製、測試站不設 LINE 金鑰，怎麼操作都不會通知到真人；文件寫明給別人試用前要先清掉。

### 還沒做

- ~~Evelyn 貼測試站的 service role key → 跑 `copy-prod-to-test.mjs` → 用測試帳號登入走一遍。~~
  ✅ 2026-12-01 完成：資料表全搬（26 個帳號、12 案件、6,857 工項、338 份日誌、1,105 筆簽核…），
  檔案搬 10/17 之後的（字型 4、簽名 281、照片 1,330、PDF 104，共約 1.1 GB，0 失敗）。
  用 `boss` 在本機登入成功（SQL 直接建的帳號可以登入）；`/payroll/items` 在測試站實際存一筆再刪掉都正常；
  `/payroll/attendance` 10 月總表的合計跟老闆娘的表一致。六個假案件改名「（測試）…」避免跟真實案件同名。
- Supabase 後台的 Auth 設定（關公開註冊等）測試站還沒跟正式站對齊 — 要 Evelyn 在後台看一眼。
- ~~測試站還沒有對應的 Vercel 預覽站（只有本機）。~~ ✅ 2026-12-02 接上（Preview 環境 ＋ `test` 分支），見下一節。

## 2026-12-02 — 人事／薪資 D3：月結（migration-2.46）

Evelyn：「接著做 D3 月結」。目標是重現老闆娘 2026-10 的六個數字，並且讓「這個月結完了」有個明確的動作。

### 做了什麼

- `lib/payroll/month-close.ts`（純函式）：`computeSlip` 一個人一張薪資單、`checkBeforeClose` 結算前檢查、`overtimePay` 她的加班公式。
- `/payroll/close`：合計卡（實領總額＋怎麼加出來的）、結算前檢查、每人一列可展開看算式、確認鎖定／重新開啟、Excel。
- migration-2.46：`pay_runs`、`pay_slips`、鎖定守門 trigger、結算／重新開啟兩支 function、`payroll.day_pay`、`audit_logs` 讀取收緊。
- 出勤登記頁、加減項頁接上鎖定狀態。

### 為什麼這樣做

- **鎖定 = 存快照，不是「之後不准改設定」**：調薪、改固定項目、改費率是日常，擋不住也不該擋。
  把鎖定當下算出來的整張薪資單存起來（`pay_slips.detail`），之後看那個月就讀快照、不重算 — 「結完的月份數字不會自己變」才成立。
- **鎖定只擋「屬於那個月」的輸入**（出勤、當月單筆），而且擋在 DB trigger：出勤的寫入不需要薪資權限，
  只在畫面上擋的話，沒有薪資權限的助理改一筆出勤就讓快照跟來源對不上了。每月固定項目與勞健保不擋，因為它們不屬於任何一個月。
- **重新開啟會刪掉快照**（舊值留在操作紀錄）：留著舊快照又顯示即時試算，等於同一個月有兩套數字。D4 做員工薪資單時，重新開啟期間員工看不到那個月 — 這是對的。
- **server 重算＋比對總額**：鎖定存的是 server 當下從資料庫算的，不是 client 傳的；但她按下確認時看的是畫面上的數字，
  兩者不一樣（中間有人改了出勤）就退回，不會鎖到一個她沒看過的數字。
- **結算與重新開啟各包成一支 DB function**：supabase-js 沒有 transaction，「改 pay_runs」跟「換掉 pay_slips」分兩次呼叫會有做一半的狀態。
- **`pay_runs` 不放金額**：點名的助理（沒有薪資權限）要知道「這個月鎖了、為什麼不能改」，所以這張表辦公室都讀得到；金額全在 `pay_slips`。
- **月薪人員整月照底薪**：照她的表（辦公室三位 17.5／19／19 天都領全額底薪，請假另記「請假／遲到」扣項）。
- **月薪人員的加班費**：她的表沒有這個情況。選擇「算出來並標記」而不是「當 0」— 漏發比多一行提醒糟；算法（月薪 ÷ 30 當日薪）列入待確認。
- **日薪逐日查薪制**：月中調薪是真實會發生的事，用月底的日薪乘整個月會多算。
- **加班公式的兩個數字放設定**（`payroll.day_pay`）：這條公式低於勞基法，已列待確認；老闆娘改口時不用動程式，而且只影響還沒鎖的月份。
- **預設月份是上個月**：月結做的是過完的月份；當月只能看試算（還沒過完不能鎖）。
- **順便修 `audit_logs`**：寫 `pay_slips` 的 audit trigger 時發現薪資類表的修改紀錄所有助理都讀得到（`/reports/audit` 直接列出修改前後的金額）。
  正式站上 2.45 還沒套、薪制表又是只增不改，實際上還沒有金額外洩過；跟 2.46 一起補上。

### 驗證

- 單元測試 19 個（六個數字、月中調薪、半天、月薪加班、負數、結算前檢查、快照讀回、Excel 欄位與合計）。全站 302 個測試通過。
- 測試站 DB：鎖定後出勤／單筆的增改刪被擋、別的月份不受影響、重複鎖定被擋、重新開啟後可改、刪帳號 cascade 放行（測完回滾）。
- 測試站畫面（`boss`）：10 月試算 265,087 元、六人數字全對；鎖定 → 顯示快照與鎖定人；出勤頁整頁唯讀、加減項頁當月單筆鎖住而每月固定可改；
  Excel 下載成功；重新開啟 → 回到試算。測完把 10 月還原成沒結算過。
- 沒驗的：手機寬度的版面（這頁是桌機用，表格可橫向捲）；有薪資權限的助理帳號（`acct`）沒登入走過，只用了核定人。

### 還沒做

- migration-2.45、2.46 套正式站（等 Evelyn 明講；兩支一起）。
- D4：員工看自己的薪資單（要加一條「本人＋已鎖定」的 policy）、季獎金。

## 2026-12-02 — Vercel 測試站：用 Preview 環境，不開新專案

Evelyn：「能幫我做 github > vercel 的測試站嗎？」

- **做法**：現有 `yumin-admin` Vercel 專案的 Preview 環境指到測試站資料庫，`test` 分支當測試站分支。細節在 [`TEST-ENV.md`](TEST-ENV.md)。
- **為什麼不開第二個 Vercel 專案**：同一個 repo 兩個專案要各自維護環境變數與 cron 設定（`vercel.json` 的 cron 兩邊都會跑），
  而 Preview 本來就是為這個設計的 — 排程只在 Production 跑、非 production 網域預設要登入 Vercel 才看得到。
- **過程中發現**：專案的環境變數全部同時勾了 Production 和 Preview（Vercel 新增變數的預設），
  也就是之前每一個分支的預覽網址都連著**正式站**資料庫與 LINE。已把資料庫、LINE、排程金鑰七個變數改成只給 Production，
  另外新增 Preview 專用的測試站網址、anon key、`NEXT_PUBLIC_ENV_LABEL`。`SUPABASE_SERVICE_ROLE_KEY`（Preview）由 Evelyn 自己貼 — 金鑰不經過對話。
- Vercel 的連線（MCP）一次只能登入一個帳號；這次 Evelyn 把它從個人帳號改登入成 `yumindb` 才看得到這個專案。
- 流程因此改成：新功能先推 `test` → 測試網址看過 → 合進 `main`。

## 2026-12-06 — 測試站上線前的防護（照 12-02 獨立審查的順序）

12-02 另開一個 session 獨立審查「一個 Vercel 專案、兩個環境」的做法，結論是方向正確、不用拆成兩個專案，
但對外開放測試網址之前要先補幾件事。Evelyn 12-06：「照這個順序做」。這一批做了其中三件：

- **建置檢查**（`lib/env-guard.ts`）：Vercel 環境與 Supabase 專案對不上就建置失敗。
  理由：12-02 才發現所有環境變數曾經同時勾了 Production 與 Preview；之後還要新增 Preview 的 service role key，
  而 Vercel 新增變數預設全環境都勾 — 勾錯的後果是正式站下一次部署全員登不進去，或測試站悄悄寫進正式資料庫。
  檢查寫在程式裡，設定勾錯會變成「建置失敗」而不是「上線後才發現」。
  色條同時改成看實際連到哪個資料庫，不再只看 `NEXT_PUBLIC_ENV_LABEL`。
- **只建 `main`／`test`**（`vercel.json` 的 `ignoreCommand`）：其他分支不建置，省額度、也少一批帶金鑰的預覽網址。
  選 `ignoreCommand` 而不是在 Vercel 後台設：跟著程式碼走、看得到、改動有紀錄。
- **測試站的真實帳號上鎖**（`scripts/lock-test-accounts.mjs`）：26 個從正式站複製來的帳號各換成沒人知道的隨機密碼；
  九個假帳號維持共用測試密碼（17 字、四類字元）。選「換密碼」不選「停用」：停用的帳號會從人員選單、名單裡消失，
  測試畫面就不像真的了。複製腳本同步改成新複製的帳號一律隨機密碼。
  驗證：`boss`／`acct` 用測試密碼可登入；`admin`／`owner`／`wenyen`／`office` 用同一組密碼被拒。

審查還糾正了兩件 12-02 文件寫錯的事：舊的預覽部署其實已經不在（不用刪）；測試站沒有電話資料（電話欄 0 筆）。

還沒做（依序）：Evelyn 貼 Preview 的 service role key → 重新部署 `test` 並確認登入 → 幫 `test` 分支加短網址 →
Evelyn 確認後關閉 Vercel 登入保護（到這一步 Phil 才能直接打開測試站）。
簽名檔要不要換成樣本圖、兩個 Supabase 專案的「開放註冊／Leaked password protection」等 Evelyn 決定。

## 2026-12-07 — 員工用正式站的密碼登入測試站

Evelyn：Phil 和員工都要能在測試站測試（她不是公司內部的人，要靠他們試完回報）；真實員工用原本的密碼，早期的測試帳號不用放進來，
她自己留各角色一兩個測試帳號（現有九個假帳號已涵蓋五種角色）。

- **做法：登入當下向正式站確認，不搬密碼。** 密碼雜湊只能從正式站資料庫直接讀，讀出來就會經過對話紀錄與工具輸出，不做。
  改成測試站登入失敗時，拿同一組帳密問正式站的登入服務；正式站說對，就把測試站該帳號的密碼設成同一組（之後不再問）。
  只在「連著測試站資料庫＋有設 `LOGIN_FALLBACK_*`」時啟用；`lib/env-guard.ts` 不准 Production 帶這兩個變數，Preview 帶的話必須指向正式站。
- **哪些帳號能進來 = 測試站上啟用中的帳號。** 不另外維護名單：九個早期測試帳號在測試站停用（`profiles.is_active`），停用的不會向正式站確認。
  `xuan`（辦公室助理、沒有任何簽核紀錄）不確定是不是真實員工，先留著，等 Evelyn 確認。
- **猜密碼的限制**沿用測試站自己的登入鎖定（同帳號同來源 15 分鐘 3 次）— 向正式站確認是在鎖定檢查之後才做，
  所以測試站不會變成繞過正式站鎖定的後門。
- **已知代價**：測試站資料庫會存有員工正式站密碼的雜湊，測試站被攻破等於正式站密碼有離線破解的風險。
  這是「兩邊同一組密碼」必然的結果，已告知 Evelyn；因此測試站的 service role key 與資料庫存取要比照正式站保護。
- 驗證：規則有單元測試（14 個）；實際「用正式站密碼登入測試站」只能由有正式站密碼的人測，等 Evelyn 用 `admin` 試。

## 2026-12-07 — 測試站的使用足跡與問題回報（migration-2.47）

Evelyn 不在裕民公司裡。Phil 和員工開始在測試站試用後，她需要事後看得到：誰試了什麼、最後停在什麼狀態、卡在哪裡。
既有的監控（2026-09）只有彙總 — 哪些操作常用、哪些慢、哪些錯 — 看不出「某個人」的經過，也看不到「系統照規則擋下來」的情況。

- **被擋住的訊息另開一張表（`blocked_messages`），不放 `error_logs`。** 「目前密碼不正確」「請先選案場」不是程式錯誤，
  量又比真正的錯誤多得多；放一起會把 `/system/errors` 淹掉，也會弄壞那一頁「同一種錯誤歸一組」的統計。
- **不改 100 多個 `toast.error`。** 一個 client component 訂閱 sonner 的 `useSonner()`，error / warning 類的提示都會經過它。
  以後新寫的 toast 自動算在內，沒有「忘了加回報」這回事。
- **操作回「沒成功」在瀏覽器端的傳輸層看。** server action 的回傳 `{ ok: false, error }` 有 370 個回傳點、沒有共用 helper；
  伺服器端也沒有一個地方看得到 action 的回傳值。所以包一層 `window.fetch`，只看帶 `next-action` header 的請求，
  複製一份回應、解析 React Flight 文字找回傳值。代價：依賴 Next 的內部格式 — 所以解析寫成「看不懂就當沒事」，
  格式變了頂多是少記，不會壞頁面；`softFailureFromFlight` 有用實際回應寫的測試（開發模式同一個 id 會出現兩列，第一列是除錯資訊，踩過）。
  Next 升版後要重新在測試站按一次錯的密碼確認還抓得到。
- **同一件事只記一筆。** 操作回沒成功、接著畫面跳出同一句話 → 合併（`kind = action`、`shown = true`）。
  只有 `shown = false` 的表示「沒成功但使用者什麼都沒看到」，是最該修的那種。
- **request id 貼到回應 header。** 原本只貼在往內的請求上；瀏覽器要帶得回來，才能把訊息掛在足跡上「那一次操作」底下。
  id 是隨機 UUID、只對得到那個人自己的紀錄，露給瀏覽器沒有風險。
- **時間以伺服器為準。** 瀏覽器只回報「這則是幾毫秒前的事」，伺服器用 proxy 收到請求的時間往回推。
  （一開始用「開始處理的時間」推，本機第一次編譯會晚 30 秒，訊息被排到後面的步驟之後 — 改掉了。）
  同理，足跡上每一步顯示的是開始時間（`request_logs.occurred_at` 是回應送完才寫的，要扣掉耗時），不然先後會亂。
- **足跡以「一天」為單位看，造訪用 30 分鐘沒動靜切開。** 單人單日的量小，直接分頁撈回來在程式裡排；
  跨人的統計才進 SQL function（PostgREST 一次 1000 筆）。30 分鐘是常見的 session 定義，寫成常數（`VISIT_GAP_MS`）。
- **回報按鈕放右緣的直式標籤。** 右下角有「新日誌」浮動按鈕、底部有手機導覽列與表單的送出列，放那裡一定會擋到。
  右緣中段只會跟列表最右邊的小圖示重疊一點，捲一下就讓開；可點範圍 44px。
  按鈕**只在測試站出現**，判斷用資料庫網址（跟色條同一個函式），不靠另外的開關 — 少一個會設錯的東西。
- **隱私界線**：只記系統顯示出來的文字與使用者自己送出的回報；表單輸入、截圖、滑鼠軌跡一概不記，不接任何第三方分析或錄影服務。
  色條上寫明會記錄。足跡 90 天、回報 1 年後自動清掉（`lib/retention.ts`）。
- **`ROLE_LABEL.owner` 從「老闆」改成「核定人」**（監控頁用的角色名稱），跟其他畫面一致。

已知限制：
- 寫在欄位旁邊的紅字（不是 toast）抓不到；使用者直接關掉頁面也看不出原因，只看得到「停在哪一頁」。
- 同一個帳號兩台裝置同時用，步驟會交錯在同一次造訪裡（每一步有標裝置，但沒有分開）。
- 系統管理者自己看監控頁也會出現在足跡裡。
- 正式站還沒套 2.47：在那之前正式站不記被擋住的訊息，使用足跡頁顯示「資料表還沒建立」。

驗證（本機連測試站資料庫，帳號 `boss`）：故意打錯目前密碼 → 記成一筆「操作沒成功＋有跳提示」，帶 request id 與操作名稱；
回報視窗空白送出 → 記到提示，時間與點擊相差不到 0.1 秒；送出一則回報 → 出現在清單，改狀態、跳到足跡並標出那一則都正常；
手機寬度（375）下標籤不擋底部導覽列與「新日誌」按鈕。

## 2026-12-07 — 人員管理：不能透過 /staff 拿到比自己大的權限

背景：模組化地基做權限盤點時發現「辦公室助理可以在 `/staff` 把任何人改成核定人，或直接新增核定人帳號」。
修的時候再看一次 `staff/actions.ts`，同一類的路不只一條 — 助理還可以**重設核定人的密碼**（然後用那組密碼登入成核定人）、
停用核定人的帳號、重設「可處理薪資」助理的密碼（然後登入看薪資金額）。只擋改角色等於沒擋。Evelyn 指示修。

規則（`lib/staff/manage-rules.ts`，純函式，畫面與 server action 共用；`staff-manage-rules.test.ts`）：

| 操作 | 之前 | 現在 |
|---|---|---|
| 新增核定人帳號、把人（含自己）改成核定人 | 助理、核定人 | 只有核定人 |
| 把核定人改成別的角色 | 助理、核定人 | 只有核定人 |
| 重設核定人的密碼 | 助理、核定人 | 只有核定人 |
| 停用／啟用核定人的帳號 | 助理、核定人 | 只有核定人 |
| 重設「可處理薪資」助理的密碼 | 助理、核定人 | 核定人，或同樣有薪資權限的助理（本人改自己的不受限） |
| 其餘（新增／編輯／停用其他角色、改核定人的姓名電話、LINE 通知設定） | 助理、核定人 | 不變 |

- **助理改別人角色時，「可處理薪資」一併收回**。以前旗標會留在欄位裡，之後角色改回助理，薪資權限就自己回來，沒有人重新勾過。
  核定人編輯時本來就會明確送出這個欄位，行為不變。
- 畫面：助理看核定人那一列沒有「改密碼」「停用」；角色選單裡「核定人」那一格是灰的，下面有一句說明。
  這只是不讓人按了才被擋，防線在 server action（直接打 action 一樣被擋）。
- **沒有動的**：助理仍然可以把有薪資權限的助理改成別的角色或停用（那是降權，不是提權）；
  核定人之間可以互相改。DB 層沒有加 trigger —
  角色與停用本來就只有 service role 寫得到（migration-2.38），唯一的入口是這幾個 action。
- 不需要 migration。

驗證：`tsc`、`eslint`、`vitest`（規則 9 項）。另外對本機開發站（連測試站資料庫）用假帳號**直接呼叫 server action**（不經過畫面）：
`officed`（助理、沒有薪資權限）七種提權操作全部被擋並回對應的中文訊息、兩種該放行的照常成功；
把 `acct` 改成主任再改回助理後旗標沒有自己回來，再由 `boss` 勾回去；事後確認沒有多出帳號、`boss`／`acct` 的密碼與狀態都沒變。
畫面：`boss` 35 列都有「改密碼」；`acct` 31 列（少 4 位核定人）；`officed` 30 列（再少 `acct`）。
沒驗到的：沒有在瀏覽器裡實際點一次（按鈕有沒有出現是看伺服器送出的頁面內容判斷的）。

## 2026-12-07 — 測試網址對外開放（關閉 Vercel Authentication）

Evelyn 用 Phil 的帳號（`owner`）加正式站密碼在測試站登入成功後，指示「關掉登入保護」。`xuan` 確認是真實員工，保留。

- 關之前先換掉九個假帳號的共用密碼：做使用足跡功能的 session 回報舊密碼曾被印進它的工具輸出。新增 `scripts/rotate-test-password.mjs`
  （產生新密碼 → 設到假帳號 → 寫回 `.env.development.local`，不顯示）。驗證：新密碼可登入、舊密碼被拒。
- Vercel 專案設定：`ssoProtection` 關閉；`gitForkProtection` 明確設為 true（先前從 API 讀不到它的狀態）。
- 驗證：未登入 Vercel 的情況下 `https://yumin-admin-test.vercel.app/login` 回 200 並顯示測試站色條；未登入系統開 `/dashboard` 會被導回登入頁；
  正式站登入頁照常、沒有色條。
- 沒做：簽名檔沒有換成樣本圖（Evelyn 要測真實狀況；PDF 裡本來也有簽名）；兩個 Supabase 專案的開放註冊／Leaked password protection 還沒在後台確認。

## 2026-12-07 — 模組化地基（Phase M）：功能清單、權限模型、導覽列、共用連結（migration-2.48）

背景：系統會一直加功能，而且遲早要讓某些功能「只開給某幾個人」（現在唯一的例子是「可處理薪資」那個勾選框）。
2027-01 要做介面改版（首頁卡片、新的導覽排法、申請開通）。這一輪先把看不到的地基打好：
**畫面與每個人能做的事完全不變**，之後的改版與新功能就不用再去翻每一頁的 `switch (role)`。

做了四件事（怎麼用見 PROJECT.md「功能清單、權限、站內連結」節），另有一份只提案不實作的 `docs/PAGE-SHELL.md`。

決策與理由：

- **功能清單是 TypeScript 檔，不是資料表。** 功能有哪些是程式的一部分（有頁面才有功能），放資料庫只會多一個要同步的東西。
  資料庫要用的只有「哪個角色預設有哪個權限」，所以 migration 裡的 `role_perm_defaults` 由清單產生，
  測試逐列比對 migration 檔與程式（`perms.test.ts`）、另一個測試比對測試站資料庫裡實際的內容（`perms-db.test.ts`）。
  不做「啟動時自動同步」— 那等於每次部署都在改資料庫權限，出事很難追。
- **權限 = 角色預設 ∪ 個人開通 − 個人關閉，關閉優先。** 角色還是主體（裕民五種角色很清楚），個人設定是例外。
  不做「角色可以自訂」「權限群組」：現在只有一個例外，蓋那麼大的東西沒有對象。
- **`has_perm(uid, key)` 與程式是同一條規則的兩份實作**，靠測試保證一致，而不是讓程式每次去呼叫資料庫函式：
  導覽列每次換頁都要整組權限，一次查詢拿回個人設定再跟程式裡的角色預設合起來，比呼叫十幾次函式便宜。
  代價是每次換頁多一個主鍵查詢（跟既有的幾個查詢同時跑）。
- **登入者只能問自己的權限。** `has_perm` 是 SECURITY DEFINER，不擋的話任何人都能用它探別人有什麼權限。
  service role（伺服器端）不受限。
- **「可處理薪資」用 trigger 同步，不搬資料、不拿掉欄位。** `/staff` 的勾選框、`updateStaffAction`、
  2.48 還沒套的正式站，全部照舊讀寫 `profiles.can_manage_payroll`；套了 2.48 之後 trigger 把欄位變成一列開通紀錄，
  `has_payroll_access()` 改問 `has_perm`。migration 的自我檢查逐一比對每個帳號新舊結果，不同就整筆退回。
  這樣正式站套 migration 的那一刻，沒有任何人的權限會變。
- **系統監控不進資料庫權限。** `mod.system` 只認環境變數名單；`user_perm_overrides` 裡就算有人寫了也不算。
  理由：那是開發者的後門，不該能從資料庫（或之後的權限畫面）開出來。
- **只有三層都接好的權限才能個人設定（`wired`）。** 清單上每個功能都有 `mod.*` 權限，但頁面、server action、RLS
  現在還是直接看角色。如果讓人把「報表」開給某位主任，他會看到選單、點進去被擋。所以現在 `setPermOverride()`
  只接受 `payroll.money`；其他功能要開放個人設定，先把那個功能的三層改成問權限。
- **導覽列的排法還是一個角色一份。** 現在五種角色的順序、名稱（待核定／待審核／加簽）、分組都不一樣，
  硬要從清單「算」出來，等於把同一份寫死的東西藏進演算法。清單與權限負責「這一格指向哪一頁、這個人看不看得到」，
  排法留給 2027-01 改版整個換掉。
- **用舊程式產生基準檔再改寫。** 先把導覽列原封不動搬到 `lib/nav.ts`、用它產生 48 種組合的輸出存檔（第一個 commit），
  再改成由清單產生（第二個 commit），基準檔沒有變。
- **站內連結用腳本整批替換，並加一個守門測試。** 52 個檔、122 處，全部是「整個樣板字串剛好等於某條連結」的對等替換；
  之後有人再手拼同一種連結，`links.test.ts` 會指出檔案與行數。只有一處在用的連結沒有收（列在 PROJECT.md）。
- **共用外框這一輪不動。** 理由寫在 `docs/PAGE-SHELL.md`：每一項都會動到幾十個頁面檔，而使用者得不到任何好處；等改版一起做。

清單照實登記、**沒有收緊**的現況（要不要收是下面的待決定事項）：

- 打網址進得去、但選單沒有入口的：審閱人可以開 `/reports` 與 `/field-reports`；助理／審閱人／核定人可以開 `/attendance`（打卡頁）；
  現場人員可以開 `/logs`（代理期間才有入口，平常進去是空的）。
- 沒有薪資權限的助理打得開 `/payroll/items`、`/payroll/close`，看到的是「要核定人授權」的說明，沒有金額。

過程中發現、**沒有動**的問題（會改變行為，要 Evelyn／Phil 決定）：

> **第 1、2 點當天已修**（Evelyn 指示）— 見同日「人員管理：不能透過 /staff 拿到比自己大的權限」一節；
> 修的時候發現同一類的路還有重設核定人密碼、停用核定人，一起擋了。下面保留當時的紀錄。

1. **辦公室助理可以在 `/staff` 把任何人的角色改成核定人，或直接新增一個核定人帳號。**
   所以「助理不能給任何人薪資或更高的權限」目前只在新的權限模型裡成立（`setPermOverride` 擋得住），
   從「改角色」這條路繞得過去。建議：角色欄位只有核定人能改成／改離核定人；或新增／改角色一律只有核定人能做。
2. 助理把一位被勾了「可處理薪資」的助理改成別的角色時，勾選還留在欄位裡（那個人當下沒有權限，因為規則要求角色是助理）；
   之後角色改回助理，權限會自己回來，沒有人重新勾過。2.48 的 trigger 照原樣保留了這個行為。建議：改角色時一律清掉。
3. 個人權限表的修改紀錄只記「改」與「刪」，新增靠那一列自己的 `granted_by`／`created_at`。夠不夠等有權限編輯畫面時再看。

待決定（給 Evelyn／Phil）：

- **每個功能預設開給哪些角色** — 現在的清單是照現況抄的，改版前要逐項確認（特別是上面那幾個「進得去但沒入口」的）。
- **誰可以開通權限** — 現在只有核定人能開、只能開薪資金額給助理。之後要不要讓助理開通「非金額、非系統」的功能？
- **要不要做核定人專用的權限編輯畫面**（放在 `/staff` 某個人的編輯視窗裡，一列一個功能、三段切換：照角色／開通／關閉）。
  地基已經有 `setPermOverride()` 與規則，畫面大約一天；但在各功能改成 `wired` 之前，能切的只有薪資金額一項，
  等於現在那個勾選框。建議等第一個要個人開通的新功能出現時一起做。
- **上面第 1 點（助理可以把人改成核定人）要不要現在就收。**
- **共用外框**的三個問題（`docs/PAGE-SHELL.md` 最後一段）。

驗證：
- `npx tsc --noEmit`、`npm run lint`（0 錯誤）、`npm run test`、`npm run build`。
- migration-2.48 套在測試站（`kpvszdxejuhtvmuifhdd`）；先在一個會整筆退回的 transaction 裡跑過一次，模擬各角色：
  薪資表與薪資類操作紀錄只有核定人與被勾選的助理讀得到、直接寫權限表／改自己的旗標／讀角色預設都被擋、
  勾選與改角色時 trigger 同步正確、關閉優先、停用帳號一律沒有。**正式站沒有套**（等 Evelyn 同意）。
- `perms-db.test.ts`：九個假帳號實際登入測試站資料庫，11 項都過。
- `live-access.test.ts`：九個假帳號實際登入本機開發站（連測試站資料庫；另把一個假助理帳號暫時加進系統管理者名單）：
  導覽列（桌機＋手機）與基準相同；清單裡 40 幾個固定網址每個角色進得去／進不去都跟現況一致；
  薪資金額只有 `boss`、`acct` 看得到；`/system` 只有名單上的帳號進得去。連結替換之後重跑一次，結果相同。
- 沒驗到的：真實的系統管理者帳號（`admin`）沒有密碼可以登入，用暫時加進名單的假帳號代替；
  `/staff` 勾選框的實際點擊沒有在畫面上操作（它寫的欄位與 trigger 的同步在 transaction 裡驗過）；
  帶 id 的頁面（某份日誌、某個案件）沒有逐一用每個角色打開，只驗了清單裡的固定網址；LINE 推播的按鈕網址靠單元測試。

## 2026-12-08 — 「全部功能」卡片頁（模組化第一個看得到的東西，只在測試站）

背景：12-07 的模組化地基刻意不改任何畫面。Evelyn 看了之後問「為什麼看不到一個一個分開的工具」—
她期待的是一頁功能卡片。那原本排在 2027-01 的介面改版裡；這次把第一塊提前做出來，讓她在測試站先看到、先判斷方向。
怎麼用見 PROJECT.md「功能清單、權限、站內連結」節。

決策與理由：

- **新開一頁 `/home`，不改任何角色登入後的首頁。** 現在每個角色一登入就到自己最常用的那一頁（主任 → 日誌、助理 → 儀表板），
  這是試用期磨出來的；卡片頁要不要變成首頁，等 Evelyn／Phil 看過再決定。Logo 的連結（回到我的首頁）也沒動。
- **`/home` 不登記成清單裡的一個功能。** 登記了就會多一個 `mod.home` 權限、`role_perm_defaults` 要補一支 migration，
  而「每個人都有的目錄頁」不需要權限。做法：清單多兩個常數（網址、名稱），「每一頁都在清單裡」的測試把它跟「/」一起排除。
  **這次沒有 migration。**
- **卡片上只放點得進去的連結。** 清單的 `mod.*` 權限目前只決定選單，頁面還是各自看角色；所以卡片的判斷是
  「有權限**而且**角色過得了頁面現在的檢查」。資料庫裡手動塞了還沒接好的功能權限，卡片維持上鎖 —
  比導覽列嚴一點（導覽列會多出那一格），寧可少一張卡片也不要點進去被擋。
- **沒有的功能顯示鎖頭，但不公開的功能不顯示。** 系統監控（只有系統管理者）與預計時程（選單上本來就沒有）對沒有的人完全不出現，
  不透露有這些頁。其餘沒開通的照清單列出來 — 例如助理看得到「我的案場」「打卡」上鎖，因為清單上這兩個是現場的功能。
  **這樣好不好是 Evelyn 要決定的**（也可以改成只列「將來可能開給這個角色」的）。
- **不做申請開通。** 要先把各功能的頁面／操作／資料庫規則改成問權限（`wired`）才有東西可以開。卡片元件留了按鈕的位置。
- **待辦數字用 layout 已經算好的，不另外查。** 加了一個很小的 context（`NavCountsProvider`）把三個數字傳給頁面。
  好處是卡片上的數字跟導覽列永遠一樣、這一頁不多任何查詢；代價是站內換頁時數字跟導覽列一樣不會自己更新（本來就這樣）。
- **入口：桌機導覽列最前面一格，手機放頂部列的圖示鈕。** 手機底部核定人已經 6 格、現場人員代理期間也是 6 格，
  第七格的字會小到看不清楚；改 Logo 的連結會改掉大家已經習慣的「回到我的首頁」。所以手機用頂部列跟鈴鐺同一排的九宮格圖示。
- **桌機導覽列在 1280 以下各項間距縮 4px。** 實際量過：平板直立（768）原本只剩 15px 空間，多一個圖示（34px）就會壓到右邊的鈴鐺；
  間距從 16 → 12（768～1023）、20 → 16（1024～1279）之後比原本還多一點空間。1280 以上不變，並且放得下「全部功能」四個字；
  1280 以下只放圖示（滑鼠停上去有名稱）。
- **標題用宋體、分區標題用黑體小字加一條細線、銅金只用在標題上方那一小段。** 這是 Evelyn 第一眼要判斷的畫面，
  照品牌規則做得安靜一點：白底卡片、細邊框、沒有陰影，滑過去只有邊框變深、圖示反白。字體與顏色的取捨最後由她定。
- **導覽列基準檔重產。** 新舊逐一比對：五個角色的 40 種組合，桌機導覽列最前面各多一格「全部功能」，其餘項目、順序、名稱、
  紅色數字、手機底部完全一樣；不認得的角色那 8 種組合沒有變。

驗證：見 PROJECT.md「驗證方式」的兩個檢查；這次 `live-access.test.ts` 多了第 4 項（卡片頁）。

### 2026-12-09 調整（Evelyn 看過測試站之後）

她的三點：卡片大小會跟著內容變、看起來不整齊；圓角想大一些；選到的時候要有效果，裕民用金色邊框。

- **每張卡片固定一樣大。** 原本卡片高度跟著說明長短與小連結數量走（報表、薪資特別高）。現在標題列、說明、最下面一排都是固定高度。
  代價是小連結只剩一排的位置：**最多列兩個**，其餘寫「＋N」，從功能的主頁進去（原本最多列四、五個）。
  兩個位置優先給「要個人開通才有的頁」（目前是薪資金額的加減項、月結）— 那是這個人跟同角色其他人不一樣的地方，
  有薪資權限的助理跟沒有的助理，卡片上還是一眼看得出差別。
- **小連結上的字去掉重複的功能名稱**（「報表」卡片裡的「工項累計報表」→「工項累計」），不然兩個放不進一排、會被截成「…」。
  只在卡片上縮，清單與選單上的頁面名稱沒有改。
- **圓角 16px，只用在這一頁的卡片。** 全站規則還是 `rounded-md`；首頁的卡片是「一格一格可以按的東西」，圓一點比較像按鈕。
  其他頁面要不要跟著改，等 2027-01 介面改版一起看。
- **選到的效果：亮紅銅邊框（看起來 2px）＋往上浮 2px ＋一點暖色的影子，圖示變深銅底反白、箭頭變深銅往右。**
  品牌規則是「不用浮動陰影」；這裡的影子只在選到的那一張出現、很淡，是 Evelyn 指定要的效果。
  未開通的卡片沒有這個效果（不能點）。
- **圖示用紅銅，不用深藍**（Evelyn：只有深藍太單調）。平常淺紅銅底（`copper-soft`）＋深銅圖示（`accent`）；標題與內文維持深藍／藍黑。
  同一天品牌色定版成「C3 亮紅銅」、全站改用共用色名，這張卡片跟著用色名：
  **邊框用亮紅銅 `copper`**（要夠亮才像她說的金色邊框），**圖示與箭頭用深銅 `accent`**（要看得清楚）。
  色名的說明原本寫亮紅銅「只放深藍上」；Evelyn 同一天放寬成**「亮紅銅可以當線條與邊框，淺底上不當字」**，
  `globals.css`、`lib/brand-colors.ts`、PROJECT.md 配色節、`frontend-designer` 四處已照這句改。
  「亮紅銅每頁最多一處」那條她也一併拿掉（PROJECT.md 配色節、`frontend-designer`）。
- **圖示、箭頭、標題上方的短線也改成亮紅銅**（同一天稍後）。Evelyn 在配色的 session 看著這一頁的截圖說
  「淺色上面的符號和線條是不是也要用紅銅，不然還是有一點暗淡」，由那個 session 轉告過來：**淺底上的線條、圖示、符號用亮紅銅，深銅只給字。**
  上面寫的「圖示與箭頭用深銅」因此作廢；選到時圖示是亮紅銅底＋白色。
  要留意的是亮紅銅圖示在淺紅銅底上對比約 2.5:1（一般建議圖示 3:1 以上）— 圖示旁邊都有深藍的功能名稱，不是只靠圖示辨認。
- 每張卡片右下角多一個箭頭（沒有小連結的卡片最下面一排才不會空著）。

---

## 2026-12-10 — 導覽列改版：電腦兩層分區、手機 4 格＋「全部」、請假歸人事（只在測試站）

背景：財務系統要接進來之前，Evelyn 先看導覽列 —「現在的很亂，沒有邏輯」。原本每個角色各有一份排法
（`NAV_LAYOUTS`），同一頁在不同角色的位置、收不收進「更多 ▾」「人事 ▾」都不一樣；財務再加十幾頁進來一定放不下。
畫了三個電腦版（A 一排＋下拉、B 左側欄、C 兩層）與兩個手機版給她挑，她選：**電腦 C、手機甲、請假歸人事。**
現在的規則見 PROJECT.md「功能清單、權限、站內連結」節的「導覽列」。

決策與理由：

- **全公司一套排法，角色只決定「看得到哪些」。** 區的順序（現場 → 工務 → 人事 →〔財務〕→ 系統）與每一區裡的頁序固定，
  不管誰登入，同一頁永遠在同一個位置；沒有權限的頁不出現、整區沒有頁就整區不出現。這樣教同事、寫說明書、之後加功能都只有一份。
- **電腦兩層（C）。** 深藍那一排只放區，白色第二排放「現在這一區」的頁。好處：不用下拉、每一頁都看得到名字、
  再多一區（財務）只是上面多兩個字。代價：畫面往下多約 48px；頁面在第二排要點兩次（先區、再頁）— 所以點區直接到那一區的第一頁。
- **六頁以內不分層。** 審閱人（5 頁）、現場人員（4 頁，代理期間 5 頁）只有一排，區與區之間用細線隔開 — 為了四五頁多一層反而囉嗦。
- **手機底部 4 格＋「全部」（甲）。** 原本核定人 6 格、現場人員代理期間 6 格，字已經很小。現在每個角色放最常用的四格，
  其餘從「全部」（＝ `/home` 全部功能頁）進去；頂部列的九宮格圖示在手機拿掉（底部已經有），電腦／平板留在右邊鈴鐺旁。
  拿掉的底部格子：核定人的「回報」「人員」、助理的「人員」、**現場人員的「新增」**。
- **現場人員的「新增」那一格改成回報頁右下角的「新回報」按鈕。** 那一格是唯一「不是一頁、是一個動作」的格子；
  現在所有能新增回報的人在手機都看到同一顆浮動按鈕（原本現場人員沒有，因為底部已經有）。代價是現場人員拍照回報多點一下
  （底部「回報」→「新回報」）。案場頁每個案場旁的「新增回報」捷徑沒有動。歡迎卡與說明書的文字已跟著改。
- **請假歸人事。** 清單上的 `zone` 從「個人」改成「人事」，導覽列與「全部功能」頁一起變。
  工地主任因此有「人事」這一區（請假、排班）；手機上請假本來就在底部，不受影響。**沒有動權限，不需要 migration。**
- **導覽列上的名稱沿用現有的短名稱**（日誌、案件總覽、待核定／待審核／加簽、我的回報、代理日誌），沒有照示意圖改名 —
  改名會牽動說明書、教學影片與同事的習慣，等 2027-01 介面改版一起看。
- **「系統」區只有系統管理者有**（系統監控）。之後個人開通的功能會出現在它所屬的那一區，不再「接在最後」。
- **現在在哪一頁用網址最長的開頭判斷**（`lib/nav-locate.ts`），不在每一頁寫「我屬於哪一區」。
  導覽列上沒有的頁（例如 `/roadmap`、個人設定、消息）就沒有第二排。
- **沒做的：** 薪資、報表頁面裡各自的分頁列（等於第三層）還是各頁自己的樣子；財務那一區等財務接進來才有。

導覽列基準檔重產。新舊逐一比對的結果：每個角色在電腦上看得到的頁跟以前**完全一樣**，只有現場人員少了「新增回報」
（改成上面說的按鈕）；變的是位置與分組。手機底部的差異就是上面列的那幾格。

驗證：vitest 全過；本機開發站用假帳號實際看過核定人／工地主任（兩層）、審閱人／現場人員（一排）、
768／1024／1280 三種寬度不重疊、手機底部與回報頁的按鈕；`live-access.test.ts` 九個假帳號比對導覽列與每個網址。
---

## 2026-12-13 — 財務系統第 1 步：Phil 的財務系統原樣接進來（只在測試站，migration-2.49）

背景：Phil 自己用 Claude 做了一套財務系統（廠商請款與計價單、付款與支票、零用金與代墊、業主請款與收款、發票與營業稅、月報表），
純前端、資料存在他自己那邊，2026-12-07 交了一包給 Evelyn。評估後有兩條路：**原樣接**（畫面不動，只換存資料的那一層）或
**改寫**成裕民系統的頁面。Evelyn 2026-12-13：「那就先依你建議原樣接。」理由：他的邏輯還在變（一週內改了好幾版），現在改寫等於追著跑；
原樣接幾天就能讓資料進裕民的資料庫、有登入、有權限、有備份的路，之後再一頁一頁換畫面。

現在的做法見 [`FINANCE.md`](FINANCE.md)。這裡只記「為什麼」：

- **他的檔案不進 repo。** repo 是公開的，他的 `app.js` 裡寫死了真實案場名稱、三家公司的統編與聯絡資訊。
  放測試站的 private bucket、依版本分資料夾，由驗過登入與權限的路由送出。我們自己寫的轉接層沒有資料，進 repo。
- **用 iframe，不把他的程式併進我們的頁面。** 他的 CSS 是全域的（`body`、`table`、`button` 直接下樣式），併進來會打壞全站；
  iframe 讓他的程式只在 `/finance` 載入、互不影響，之後一頁一頁抽出來也容易。代價是多一層捲軸、手機上很擠 — 等畫面改版處理。
- **資料照他的形狀存（一個文件一列 jsonb），不拆成正式的表。** 這一步的目標是先搬進來；哪些要變成正式的表（廠商、合約、請款）是第 2 步
  跟案件對接時才知道的事，現在拆一定拆錯。
- **一定要有版本檢查。** 他的程式大量「整包讀出來、改一列、整包寫回去」。單人用沒事，搬到多人共用之後不擋的話會互相蓋掉而沒有人知道 —
  財務資料不能這樣。做法是每個文件一個版本號、寫入時比對、不符就整筆不寫並把最新內容還給瀏覽器（`finance_write()`）。
  沒有用 Supabase Realtime：多一條連線、多一組要管的 policy；財務的即時性 20 秒輪詢就夠。
- **版本號用全表共用的流水號＋寫入排隊。** 這樣「這一筆的版本」同時是「全表的變更順序」，瀏覽器只要記一個數字就能問「之後有什麼變了」。
  排隊（advisory lock）是因為流水號在交易裡取，不排的話號碼小的可能比較晚完成，中間來問的人會漏掉它。寫入量很小，排隊沒有感覺。
- **資料表完全不開 RLS policy，只走伺服器。** 權限判斷只有一個地方（`financeGate()`），不會出現「程式擋了但資料庫沒擋」或反過來。
  代價是每次讀寫都經過我們的伺服器；量很小，可以接受。
- **不掛 audit_logs。** 那張表所有辦公室助理都讀得到，掛了等於把財務資料攤給沒開通的人；帳冊類一包很大，每改一列留一整包也佔空間。
  要不要留修改歷程、留多久、誰看得到，上正式站前再決定（需要的話另開一張只有財務權限讀得到的表）。
- **`mod.finance` 一開始就做成三層都看權限（`wired`）。** 新功能沒有舊的角色檢查要顧，直接照模組化地基的目標做：
  頁面與每一支 API 只問 `hasPerm`，所以個人開通／關閉真的有效。預設只有核定人；可以由核定人開給辦公室助理（跟薪資金額同一條規則）。
  開通的畫面還沒做。
- **附件不經過我們的伺服器。** 他的上限是 20MB，Vercel 單次請求約 4.5MB。上傳用伺服器簽的一次性網址直接傳到 Storage，
  下載用 5 分鐘有效的網址。
- **瀏覽器快取要每次回來驗。** 實測到：程式檔如果讓瀏覽器留一天，同一台電腦換一個沒有權限的人登入，瀏覽器會直接把上一個人的檔案給他。
  改成 `no-cache`＋ETag（先驗權限才回 304）；附件的轉址不快取。辦公室共用電腦是常態，這個不能省。
- **功能清單多了 `wired`／`grant` 可以寫在功能本身**（以前只有功能底下的操作可以），「全部功能」頁多一條規則：
  要個人開通、但不可能開給這個角色的功能，連上鎖的卡片都不顯示。
- **環境開關擋在「算權限」那一個點。** `test` 分支會整包合進 `main`（2026-12-13 模組化與導覽列就是這樣上正式站的），
  財務的程式遲早會跟著過去，但正式站沒有資料表也沒有他的程式檔。所以沒連測試站資料庫的環境，`mod.finance` 在 `getPerms()` 算完之後直接拿掉 —
  導覽列、卡片、頁面、API 都只看這個權限，一處擋住全部。正式站要開時設 `FINANCE_ENABLED=1`。
- **導覽列多一區「財務」**，排在人事後面。基準檔重產：只有核定人的八種組合多了這一區，其他四十種一個字沒變。

資料：測試站灌的是模擬資料（`scripts/finance-mock-data.mjs`，119 份，十七個集合都有，一看就知道是假的），匯入腳本可重跑，
之後真實匯出走同一支。**案號格式這一步沒有動**（他的主檔頁有一套新的編號規格，跟裕民現在的案號怎麼對，是第 2 步的事）。

驗證（2026-12-13，本機開發站連測試站，假帳號）：核定人打開 `/finance`，十三個分頁都有資料、沒有錯誤；新增一筆請款（含附件）→ 重新整理還在、
附件開得起來 → 現場工務確認（修改）→ 刪除，資料庫跟著變；匯出 PDF（計價單、公司月報表）與 CSV 有檔；沒開通的助理看到「找不到這個頁面」、
所有 API 404、同一個瀏覽器的快取也拿不到；暫時開通給助理後進得去、收回後又進不去；拿舊版本寫入被擋（409）並收到最新內容。
轉接層有 23 個測試。**沒驗的**：拍照辨識（沒接）、手機上完整操作一輪、超過 4.5MB 的大附件、兩個真人同時操作。

**待決定**（上正式站之前）：要不要留修改歷程；除了核定人還要開給誰、要不要做開通的畫面；真實資料什麼時候、怎麼匯出（含附件）；
跟 Phil 講好之後改版不要動 `storage.js` 那一層的介面。


## 2026-12-13 — AI 問答第一版（/ask，只在測試站，migration-2.51）

Evelyn：「做直接可以 AI 問這個資料庫問題」。照 AI 助理設計草稿的 A1（唯讀問答）先做一版放測試站。

決策與理由：

- **只開給核定人與系統管理者。** 第一版先讓 Phil 試；助理、主任之後看 Phil 用得怎樣再開（改 `lib/modules.ts` 的 `roles` ＋新 migration）。
- **AI 用提問者本人的身分查資料。** 不用 service role 查 — 這樣 RLS 照常生效，AI 不可能說出這個人本來就看不到的東西；
  白名單（表＋欄位）是第二道。薪資、簽名、照片、GPS、請假原因、電話一律不給 AI。
- **自己寫工具迴圈（Messages API），不用代管的 agent 服務。** 只需要三個查詢工具、每題幾秒到幾十秒，跑在 Vercel 的 route handler 就夠；
  資料不離開「我們的伺服器 → Anthropic API」這條路，也不多一個要管的服務。
- **模型用 Claude Opus 5.5、effort medium。** 問題多半是「查幾張表再整理」，medium 夠；之後看 👍👎 與花費再調。
- **花費三道守門**：系統內每月預算（預設 US$30，超過暫停）、Anthropic Console 的花費上限、每人同時一題＋每串 8 題。
  每題的 tokens 與估算花費都記在 `ask_turns`，之後可以算平均一題多少錢。
- **紀錄永不刪除。** 誰問了什麼、AI 查了什麼，是之後判斷「AI 有沒有亂講」與要不要開給更多人的依據。
- **migration 只補不刪。** 2.48 的慣例是整份重寫角色預設；但財務分支（2.49）已在測試站寫了自己的列，整份重寫會把它刪掉。
  這次只新增權限，所以改成只補；種子段落照舊是整份清單，測試照常比對。合併財務分支時，最新那一支的種子要含雙方的列。

驗證：單元測試（白名單、欄位寫法、輸入驗證、分組統計、Markdown 連結過濾、預算週期、花費估算）、tsc、lint、build；
測試站套完 2.51 查過。**還沒有用真的金鑰問過**（本機沒有金鑰）— 要等 Evelyn 設好 `ANTHROPIC_API_KEY` 後在測試站實際問。

### 同日追加：附標單開新案（Evelyn：「問資料的功能可以傳標單自動建新案」）

- **解析不給 AI 做**：標單結構固定，現有 parser 已經處理得好（開新案頁天天在用）；整份丟給 AI 要幾萬 token、又可能讀錯數量。
  所以瀏覽器解析、AI 只看摘要（幾百到幾千字），負責的是「人」的部分：判斷案名、查有沒有重複的舊案、跟使用者對話補欄位。
- **AI 只放確認卡，不直接建**：這是 AI 第一次碰到「寫入」，照設計稿的原則 — 寫入一律要人按確認。
  確認卡呼叫的是既有的 `createCaseAction`，權限、編號、匯入全部沿用，沒有另開一條建案的路。承接公司 AI 不猜、留給人選。
- **不另開 migration、不改權限**：誰能開案還是看 `createCaseAction` 的 `requireRole(office_staff, owner)`；
  `/ask` 本身仍只開給核定人＋系統管理者。

## 2026-12-21 — 表單草稿依帳號分開存

日誌與現場回報的草稿存在瀏覽器（localStorage），原本的鍵沒帶帳號。共用手機或平板時，後面登入的人會看到前一個人沒送出的草稿，按送出就用自己的名字送掉。

- **鍵一定帶帳號**：`lib/form-draft.ts`（`accountDraftKey` / `readAccountDraft`），之後新的表單草稿也走這支。
- **登出不清草稿**：同一個人再登入要接得回來；分帳號之後別人看不到。
- **更新前的舊草稿由更新後第一個打開表單的人接手一次**：舊草稿看不出是誰寫的，直接丟掉會讓寫到一半的人白寫。

## 2026-12-21 — 版次紀錄

Evelyn：「幫我把網站加上版次紀錄」。

- **放在每一頁最下面，點開是視窗**：頂部列在手機與小筆電已經沒有空位；用視窗而不是獨立頁面，填表填到一半點開來看也不會離開那一頁。
- **版號 `vA.年.月日`，推上正式站的那一次才加一版**：這裡一推 `main` 就部署，沒有打包這一步，所以用「上正式站」當作出版。每個 commit 一版會太雜。
- **測試站多一段「測試站試用中」**：正式站還沒有的東西沒有版號，只在連著測試站資料庫時出現；上正式站時再搬進版次。
- **依角色篩選**：員工的紀錄裡不出現沒開放給他的功能（AI 問答、財務、薪資後台）。篩選在伺服器做，內容打開視窗時才拿，不增加每一頁的下載量。
- **2026-12-21 以前的版次是照上線日期補記的**，當時沒有版號。

## 2026-12-21 — 記住的簽名、離線佇列依帳號分開存

Evelyn：「這兩個也改成分帳號」。跟同一天的草稿是同一個問題：存在瀏覽器裡、沒帶帳號，共用手機時會用到前一個人的。

- **記住的簽名**（`lib/remembered-signature.ts`）：鍵帶帳號。舊的那一份看不出是誰的簽名，**直接刪、不讓人接手**（跟草稿不同：簽名用錯人比重簽一次嚴重，本來也只留 60 分鐘）。
- **離線打卡、離線現場回報**：每一筆記 `account_id`，只列、只補送自己的（`lib/offline-account.ts`，兩個佇列共用）。
- **其他帳號的只說有幾筆**：以前誰登入都會補送，現在要本人登入這台裝置才會送，不提示的話沒人知道東西卡在這裡。
- **更新前存下、沒記是誰的不自動送**，由本人按「是我的，補送」：自動送就是原本的問題，丟掉又會漏打卡。
- **補送時把帳號帶去伺服器核對**：A 的頁面還開著、另一個分頁換 B 登入時，伺服器會拒絕，那筆留在佇列等 A。

## 2026-12-21 — 版次紀錄分「測試站」「正式站」兩個分頁

Evelyn：「核定人也要可以看到後端的更新」「測試站的版次紀錄另外有個分頁，一樣照日期排上，不然 Phil 看了不知道我每天在做什麼」。

- **測試站照日期、正式站照版次**：原本的「測試站試用中」是一整段沒有日期的清單，看不出哪一天做了什麼，改掉（`TRIAL` → `TEST_DAYS`）。
- **上了正式站的不從測試站分頁拿掉**，補標「已上正式站」：拿掉的話，那一天就變成沒做事。
- **核定人看得到每一段**，其他角色照舊只看跟自己有關的；畫面上看不出來的改動寫成「後端：…」，只有核定人看得到。
- **「測試站」分頁只在測試站出現**：正式站的程式只有推 `main` 時才會更新，放在那裡會一直是舊的。

## 2026-12-21 — 投標估價第 1 步：接進來＋查詢用資料庫

Phil 12/18 交來他自己做的投標估價系統（單機網頁，資料在瀏覽器裡）。Evelyn 12/20：「先幫我把資料庫架構做好」「程式的部分，我們自己改就好，Phil 做的只是做為他們流程的依據」「之後連介面都會整合到裕民裡」。

- **正本＋查詢庫兩層，不是直接拆成表格讓他的程式讀寫**：他的程式一次存一整包，硬對到十張表的話，他（或我們）每改一個欄位就會壞。
  正本照存，查詢庫從正本拆、隨時能重拆。畫面換成裕民自己的時候，再把查詢庫升格成正本。
- **單向**：查詢庫不寫回正本。兩邊都能改就要處理誰贏，現在沒有需要。
- **金額取「已送出的版本」，不重算**：加成、公式項目、議價尾差都是他程式裡的規則，另外算一次一定會有對不上的時候。代價是還沒匯出的報價查不到。
- **拆表放在回應之後**：一案可能上千項，存檔的人不用等。重要變動馬上拆，其他一分鐘最多一次，避免打字時一直重寫幾千列。
- **圖說、規範不上雲**：一案的 CAD／PDF 動輒幾百 MB，存在 NAS 的案件資料夾，系統只記檔名與路徑。
- **後存的人被擋，不自動合併投標案**：兩個人改同一案的單價，自動合併出來的報價沒有人看過。共用設定才自動合併。
- **我們會改他的程式**（跟財務系統的「一個字都不改」不同）：原樣留在交接包 repo 的 `main`，我們的改動在 `yumin` 分支。
- **環境開關跟財務同一套**：程式進了 `main` 也不會在正式站多一個空的入口。

## 2026-12-21 — 財務系統介面整合：分頁上移、裕民配色

Evelyn 看了測試站：他的畫面在我們的頁面裡是一整塊深色，分頁又在裡面多一排。「分頁放到上面來，配色都用裕民配色」。

- **送出時才加，不改他的檔案**：「一個字都不改」的約定還在。他的畫面全用 CSS 變數上色，換變數就整套換掉，不用碰任何一條他的規則。
- **固定淺色**：他的深色模式跟著電腦設定走，裕民系統沒有深色模式，嵌在裡面會變成白頁中間一塊黑。
- **分頁是「照著他的畫」不是另外寫一份清單**：他加了分頁、改了名稱，上面那一排自己會跟著變；點的時候按的是他原本的連結。
- **只有一頁的分區，第二排不再重複那一頁**：「財務｜財務系統｜請款輸入…」多一格沒有用的字。
- **選到哪一頁寫進網址**：以前重新整理就回到第一頁。
- **順手修掉全站的一條多餘捲軸**（`app/(app)/layout.tsx`）：外框寫的是「至少一個螢幕高」，上面再加測試站的色條，
  每一頁都比螢幕高 25px。平常看不太出來，財務頁要剛好填滿螢幕時就變成兩條捲軸。改成「填滿剩下的高度」，正式站的紅色色條同樣受益。
- **投標估價還沒照做**：它的程式我們會改，直接改畫面比較乾淨，等那邊排到再做。

## 2026-12-21 — 財務系統接上站內資料：案件、員工、出勤

Evelyn：「財務系統裡面如果有可以接到原本站裡的資料就接，像是員工名單」「案場也應該是案件總覽裡面的那些案件」。

- **不抄一份進財務的資料庫**：讀的時候併、寫的時候拿掉。抄進去的話，改名、離職、補點名都要另外同步，一定會有對不上的一天。
- **站內是正本**：名冊上的人在財務這邊移不掉、辦公室／現場也改不了。Phil 自己在畫面上寫的就是「之後這份名單由人事系統提供」。
- **出勤以天為單位合併，不是整個月二選一**：月中才開始點名的月份，前半個月匯入的資料不能丟；同一天兩邊都算又會重複。
- **案場清單是在送出 app.js 時換掉開頭兩行**：那份清單寫死在他的程式裡，沒有別的地方可以放。他的檔案本身沒改；
  換版時那兩行不見了就退回他原本的清單，上傳腳本會提醒。
- **不帶薪資金額**：他的月工作表有每人日薪，站內的在薪資那邊，要薪資權限；財務的權限是另一個。
- **廠商沒接**：站內沒有廠商主檔。等投標估價的廠商資料整理成主檔再說。

## 2026-12-21 — 案件頁顯示付給廠商的錢（財務 → 工務）

Evelyn 看著 Phil 的「請款交付明細表」問：「這個明細表是不是可以和我們現有的內容接起來？」→ 先做案件頁那一塊。

- **在我們這邊重算，不去問他的程式**：他的合計是在瀏覽器裡算的，沒有地方可以問。把算法抄成純函式，
  用他原本的函式對過（模擬資料全部一樣）。代價是他改算法時我們要跟著改 — 寫在 FINANCE.md，對法也留著。
- **用名稱對案件，而且要一模一樣**：他的計價單沒有案件編號。寧可對不到顯示空白並列出對不到的名稱，也不猜。
- **只給有財務權限的人**：案件頁主任、現場人員都看得到，付給廠商多少錢不是他們該看的。讀取那一支自己驗權限。
- **「累計實付」拆成已付款／待付款**：他的數字包含還沒付的，放在案件頁容易被當成已經付出去。
- **同一天 Evelyn 放寬「他的畫面一個字都不改」**：「他的畫面都可以改，只要功能沒有不見，能比較好操作、好理解的話就可以調整。」
  這次還沒用到（案件頁是我們自己的畫面）。之後簽核順序接站內帳號與消息會用到；他的檔案不進公開 repo 這一條沒變。
- 還沒接的：廠商、工程名稱、合約總價 ← 投標估價選定的廠商（要先有得標開案）；簽核順序 ← 站內帳號與消息。

## 2026-12-21 — 管理員後台

Evelyn 要一個管理員介面，把人員、權限、設定、紀錄收在一起，並且「可以直接看到大家在網站上都在做什麼」；看得到的人是「核定人和我」。

- **集中入口，不搬頁面**：帳號管理、薪資規則、操作紀錄都留在原本的網址，後台只連過去。搬了，助理每天在用的頁就找不到了。
- **個人開關只給三個權限**：其他功能的頁面、操作、資料庫規則還是直接看角色，給了開關也不會真的生效。之後哪個功能改成問權限，開關自己會出現。
- **不能改自己的、不是核定人不能改**：系統管理者看得到全部但不能開通，權限是誰給的才說得清楚。
- **網站動態給核定人與系統管理者**（Evelyn 同日決定；一開始只給系統管理者）。使用足跡、錯誤紀錄仍然只有系統管理者。
- **不另外建一張「動態」表**：四張紀錄表本來就有，再存一份會有兩個版本。補的是缺的兩塊：伺服器代寫時是誰、那次操作動到哪一筆。
- **對不起來就分開列**：用時間湊「應該是同一件事」會把 A 做的事掛到 B 頭上。
- **以前的紀錄不回頭補名字**：當時沒記，補就是猜。

## 2026-12-21 — 人事、財務改用左側選單

Evelyn 先要人事分組，看了三層橫排之後：「畫面這樣不是很簡潔」「這三層，視覺上不是很明確，請提供新的設計」。
畫了三案（左側選單、資料夾分頁、下拉選單），她選左側選單，財務一起改。

- **上面一排是分區，左邊是這一區的頁**：兩個方向各管一層，不用再比較三排橫的誰包含誰。頁少的分區（現場、工務、系統）照舊是第二排。
- **每月薪資那三步不再畫箭頭**：直的排下來本身就是順序。
- **手機不放左欄，也不放可以左右滑的分頁**：財務 13 頁滑不完，也看不出後面還有。點標題上面那一行，整份選單一次看完。
  原本右邊寫「換頁」，她說太遠、看不出可以點 → 箭頭直接貼在字後面。
- **財務的分組寫在我們這邊**：他的檔案不改。之後他加的新頁沒列到會進「其他」，不會消失。

## 2026-12-21 — 出勤登記的案場改成選單

原本要打字，Evelyn 想要像單機試改版那樣可以點。先做成每個案場一顆標籤，實際看 18 個案場太多，她決定改選單、一天選一個，
要選多個等 Phil 有需要再做。

- **資料還是可以存多個**（`sites` 陣列沒動）：以前填過兩個、或日誌顯示那天跑了兩個地方的，照樣保留、顯示在一起，改選別的才會換掉。
- **還沒點名就選案場 = 有來，先記全天**：跟「照日誌帶入」同一個規則，少按一下。
- **可能的排最上面**：日誌、回報、打卡有線索的 → 上次去的 → 今天有日誌的案場，後面註明原因；其餘照案件清單。

## 2026-12-23 — 全員打卡第一批（只在測試站，migration-2.55）

裕民要 1/1 起全員用系統打卡。這一批只做打卡這條線：首頁大圖示、打卡畫面、下班先回報、離線時間、固定地點、帶進出勤登記、我的資料。
收據、材料簽收單、公告、辦公室與核定人的首頁在第二批。

- **首頁從 `/home` 長出來，不另開一頁**：只有現場人員、工地主任換成大圖示。還沒做的功能不放圖示，但格數單雙都排得好看。
- **到下一個工地只打一張卡**：要求先打下班再打上班，跑三個地方就要按六次，中間忘一次整天就亂。前一段直接算到換工地的時間。
- **`created_at` 改成按下去的時間，另外加 `received_at`**：反過來（另加一欄放按下去的時間）要改每一支報表與計算，漏一支薪水就錯。
- **7 天**：現場手機可能放假前沒網路、收假後才開。再久就沒人記得，也容易被拿來補造，交給辦公室補登。
- **卡不能被回報擋住**：回報先存進手機、打卡、再送回報，分三步。寫回報花的時間不算進下班時間。
- **抓不到位置可以打、不准定位不能打**：地下室、鐵皮屋裡抓不到是常態；不准定位是手機設定，改一次就好，放行等於沒有定位這件事。
- **固定地點存名字不只存編號**：改名或停用之後，舊紀錄看得懂。
- **出勤登記先帶好，但不自動存**：這張表是算薪水的依據，要有人看過。所以帶入的資料跟改過的分開放，換日期的自動存檔碰不到它。
- **那天沒人打卡就不比對**：剛上線時大部分日子沒有打卡，全部標成對不起來等於沒標。
- **手機底部拿掉「全部」與「請假」**：首頁就看得到全部；假單待簽的數字移到「首頁」那一格。

### 同一天補的規則（Evelyn 代答，Phil 之後可能再改）

- **跑幾個地方就回報幾次**：原本只有下班問，跑三個工地只會有最後一個的回報。現在離開每一個工地都先問，一樣可以先不回報，卡照打。
- **主任寫了那天那一案的日誌就算回報**：不要同一件事寫兩次。草稿不算 — 還沒送出，辦公室看不到。
- **回報的時間用寫的當下**：離線寫的回報隔天才送到時，算在寫的那一天，不然會被當成那天沒回報。
- **打卡地點給助理也能設，放在「人事」**：助理進不了「系統 → 設定」。只停用不刪除，因為舊紀錄存的是編號加當時的名字。
- **一次建多人不收核定人與審閱人**：這兩種人少、權限大，一個一個建比較不會出錯。
- **初始密碼由瀏覽器產生、系統不存**：伺服器產生的話，回應沒收到就沒人知道密碼。每個人不同，不用一組大家共用的。
- **同名先當成同一個人**：重複建一個人，出勤和薪水會分成兩份，比少建一個難收拾；真的只是同名再勾「照樣建」。

## 2026-12-31 — 2027 薪資新制（只在測試站，migration-2.57）

- **以 Phil 傳回的人事試改版為準**（Evelyn 拍板）：跟現有系統不一致的照他的；他自己前後不同的，照日期最新的那一條。
- **舊月份不重算**：新制用「從哪個月開始」切，2026 年的月結與已鎖定的快照完全不動。原本的六個驗證數字仍是測試。
- **月薪加班預設換補休**，要不要開放「給加班費」由後台開關決定、預設關閉（Evelyn）。補休要員工同意，這一點還要請勞資顧問看過。
- **施工日誌只算送出那一個工地的回報**：一天去幾個工地就要有幾份（Evelyn）。
- **重新開啟改成只有核定人、必填原因**：原本有薪資權限的人都能重開。
- **沒有出勤紀錄的日子要看過才能鎖**：漏登會直接少付薪水，只放黃色提醒容易被略過。
- **舊的「季績效獎金」設定卡拿掉**：那組設定（`payroll.bonus`）從來沒有程式在用，跟新制並排會讓人改錯地方；schema 留著。
- 還沒做：不在工地範圍內擋打卡、加班單與請假的直屬主管簽核、系統權限 1–4 真的擋功能。

## 2026-12-31 — 權限：一個角色＋每項功能的開關（只在測試站，migration-2.59）

- **一個人只有一個角色，沒有第二套級別。** 12-31 稍早上線的「系統權限 1–4」（2.58）拿掉了：同一個人又有角色又有級別，沒有人說得清楚聽哪一個。
  `employees.tier` 欄位留著不用，不另外寫 migration 刪。
- **角色只是預設值，每項功能都能對個人單獨打開或關掉。** 之前只有薪資金額、財務、投標估價三項可以；其他的「關掉」只會讓選單消失，打網址照樣進得去。
  所以這次把每一頁、每一支 server action、資料庫的寫入規則全部改成問權限，再把開關打開。順序不能反。
- **寫日誌、簽核、帳號管理、我的案場只能關、不能另外開給別的角色。** 簽名欄要對得上身分，日誌的守門 trigger 也是照角色寫的；要給就改角色。
- **讀取沒有全部收緊。** 案件、工項、日誌、現場回報、打卡紀錄登入者都讀得到，因為別的頁面要顯示案名、工項與累計；收緊會讓開著的功能壞掉。
  帶金額或個人資料的（薪資、員工名冊、出勤登記、操作紀錄）有擋。
- **辦公室助理預設有「打卡」**，核定人與審閱人預設沒有，可以另外開。
- **測試站的「切換身分」是真的登入成另一個帳號**，不是「假裝成某個角色」的顯示模式：後者要在每個權限檢查加例外，看到的也不保證跟那個人一樣。
  代價是要用 service role 產生一次性登入憑證，所以限定測試站資料庫＋九個測試帳號互換，兩個條件在 server action 都再檢查一次。

## 2026-12-31 — 照業主修正版補的規則（只在測試站，migration-2.60）

- **收工才回報，一個工地一個工地問。** 12-23 的做法是每離開一個工地就先回報，實際上人在趕路、手上沒空。
  改成換工地不問，下班時把去過的工地依序問完；第一個連下班卡一起送，後面關掉也不影響卡，沒寫的留在「今天的紀錄」可以補。
- **下班卡一天只能打一次。** 午休打下班、換工地打下班，會讓工時斷成好幾段。打了當天就收起按鈕；真的又回來上班由辦公室補登。
  第一次上班後不到 7 小時就按下班會再問一次，因為按錯的代價變高了。早上下班的夜班不算當天的下班。
- **回報以說明為主。** 只有照片看不出誰做了什麼。更新前就存在手機裡、只有照片的回報照收（退回去使用者也補不了），但不算合格。
- **打卡換算只是建議值，仍然要會計按儲存。** 時數不上不下的先往上算、標出來請人確認。
- **曠職、整天假又有打卡都只提醒，不自動處理。** 這兩件事後果大，要有人看過。
- **停用的加減項不再算進薪水；代墊款不能當加減項。** 停用後還默默加錢很難發現；代墊走請款，兩邊都登會重複付。
- **薪資規則只有伺服器讀得到（2.60）。** 畫面本來就沒顯示，但設定表是登入者都能讀。程式要先上線再套，反過來會安靜地改用預設值。
- **班表連續排不超過 6 天是擋、不是提醒。** 休息日來上班照樣可以打卡，擋的只有事先排班。
- 還沒做：報到與到職核定、津貼與預支、離職、進修、年度薪資總表、本人申請補打卡。（加班單、補休餘額、預支與津貼、離職、請假 2027-01-01 補上，見後面幾節。）

## 2027-01-01 — 加班單與補休（只在測試站，migration-2.61）

- **沒有人可以簽的那一關直接跳過，核定人任何一關都能核定。** 直屬主管、協理要先在人員管理登記，還沒登記時單子不能卡死；
  跳過的關不列在結果裡，免得看起來像漏簽。
- **「誰能簽」簽的當下才查，不在送單時寫死。** 換主管、換協理馬上算數，不用改舊單。
- **出勤登記才是算薪水的依據，加班單只提供建議時數。** 會計看過按儲存才算；時數對不上時列出來、一鍵改。
- **補休餘額不存、每次算。** 出勤被改、假單被取消、結清被刪掉，餘額自己就對，不會有兩份數字對不起來。
- **過期的補休自動改發加班費**（2027-01-01 改；原本做成提醒＋按鈕）。業主定的規則是自動：打開月結、加減項、補休餘額時先跑一次，正式站每晚的排程也跑，寫進第一個還沒鎖定的月份。有補休假單在簽核中的人等簽完再算；離職的人在離職結清時處理。沒到期、想提早結清的，按鈕還在。
- **月薪加班換補休、辦公室沒加班單不算加班是業主的規則。** 前者在薪資規則有開關，可以改成逐日選；後者出勤登記可以照實際時數改。

## 2027-01-01 — 預支薪水與津貼（只在測試站，migration-2.62）

- **金額、門檻、年資都不寫在程式裡。** repo 是公開的，預設值全部是 0 與「不開放」，實際數字只在資料庫的 `payroll.requests`，由看得到薪資金額的人在薪資規則改。
- **員工看不到門檻。** 申請畫面只說「要寫還款計畫」或「目前不符合申請資格」，不說差多少；伺服器回給畫面的資料裡也沒有那些數字。簽核的人看得到計算過程。
- **三關固定是會計 → 協理 → 核定人，工地主任的帳號一律不參與**，登記了職務也一樣；後端擋，不是只藏按鈕。沒有人可簽的那一關跳過，全部沒人就直接到核定人。
- **扣款是一筆一筆排進當月加減項，而且綁著申請單。** 會計在加減項不能直接改金額，要回申請單改，才不會兩邊對不起來；已鎖定的月份不動。
- **資格照送出那天算，簽的時候再算一次。** 簽核中被別人領走、離職、規則改了都會擋下來；已經核准的不受後來的規則影響。
- **證明檔放在私有的 `hr-files`，只給本人、輪到簽的人、處理薪水的人看**，連結 5 分鐘失效。
- **產假、長病假要不要算進現場人員的出勤天數沒有寫死**：現在看「近一年出勤天數」，會計可以在人員管理直接填。照實際出勤算會不會碰到性別平等工作法，要請勞資顧問看過。
- **離職時預支怎麼結清**，跟離職流程一起做。

## 2027-01-01 — 離職與曠職（只在測試站，migration-2.63）

- **離職不用人核准。** 勞工提出就生效，所以三關是「簽收」：沒簽完也照最後上班日離職。預告期不足只標出來給辦公室看，不擋送出。
- **員工畫面不寫要幾天前提出、也不寫金額。** 業主定的規則；辦公室的單子上看得到要幾天、少幾天。
- **過了最後上班日自動結清，不等人按。** 漏按會多發薪水、帳號也還能用。結清的每一筆都在加減項看得到，撤銷會原樣拿掉。
- **未清物要本人書面同意才能從薪水扣**，要先填同意日期；記成扣項之後，金額不能再從離職單改。
- **曠職到了天數只提醒，要有人按才列為離職。** 這一步對人的影響很大，一定要先通知本人、選怎麼通知的。
  沒到天數時，原因清單不會出現「曠職」，只能選本人表示不做了或其他。
- **通知本人的文字由系統先寫好，但由人自己傳。** 系統不代發，傳之前可以改。
- **撤銷不會把退回的申請救回來**，要本人重送；已鎖定的月份也不動，要改先請核定人重新開啟。
- **工地主任看不到、收不到通知，後端擋。** 主任自己的離職申請照樣在「我的資料」。
- **標成離職、停用帳號收到會計以上**：之前任何辦公室助理都能做，離職會牽動薪水與帳號，要同一批人負責。
- 待確認：曠職終止契約的文字與做法請勞資顧問看過；日薪人員沒休完的特休要不要折現。

## 2027-01-01 — 請假規則、特休餘額、留職停薪（只在測試站，migration-2.64／2.65）

- **簽核不再照帳號角色，改成跟加班單同一套**：直屬主管 → 協理 → 核定人。辦公室助理沒有登記成協理或直屬主管，就不會再輪到簽假單。
- **先點假別再出現欄位。** 每一種假要填的不一樣（證明、親屬、留停原因），全部攤開會變成一張很長的表。
- **不知道算哪一種就選「其他」寫下來，會計判定。** 生理假、家庭照顧假、產檢假、陪產假、公假也走這條，員工不用先懂規定；
  缺點是這幾種在清單上看不到，員工可能不知道有，待確認要不要直接列出來。
- **上限與給薪比例員工看不到，超過時只說「超過可以請的天數」**；簽的人看得到。這兩組設定收成看得到薪資金額的人才能看能改，
  之前任何辦公室助理都能改給薪比例。
- **主任不再讀得到別人的假別與事由。** 事由常常是健康或家裡的事；別的頁面（今天誰沒來）只顯示「今天請假」。
- **核准後只寫整天的假進出勤登記。** 半天、幾小時的假要看他實際幾點來，交給會計點名，月結前列出來。已經記過的那天不改天數。
- **扣薪要會計按一下才算。** 系統只算到法令最多可以扣多少；要不要扣、扣多少是會計的事。沒記的月結前會提醒。
- **留職停薪期間停底薪、不能打卡。** 提前回來要先登記復職日，薪水從那天開始算；勞健保續保或退保要人去辦，畫面只提醒。
- **交接中的人還是可以請假**（預支與津貼不行），剩下的特休本來就可以在最後上班日以前休掉。
- 待確認：產假、留停算不算出勤天數（影響獎金、津貼資格），請勞資顧問看過；日薪人員的特休。

## 2027-01-01 — 證照、進修與員工守則（只在測試站，migration-2.66）

- **上傳後要會計確認才算歸檔。** 照片看不清楚、日期填錯很常見，退回要寫原因，本人改完再傳。
- **法定安衛與一般在職訓練不約定服務年數**，登記時就分開選；專業進修、公司有付錢的才要簽約定書、才有繳回。
- **繳回照月份比例算**，從取得證照那天起算；還沒取得就離職是全額。公司的原因離職不用繳，由會計在離職單勾。
- **結清時先全部從最後的薪水扣，會計可以改扣少一點**，其餘記著哪天還清。自動扣是約定書寫明同意的；要不要另外書面同意，待勞資顧問確認。
- **名單只給會計、協理、核定人，協理看不到體格檢查報告**；工地主任看不到別人的。健康資料只給處理的人。
- **守則放在資料庫、不放在程式裡**：內容公司自己會改，而且 repo 是公開的。發布一次就是新的一版，舊版與舊簽名留著。
- **簽名在全文最後面**，看到最後才簽得到；沒簽只提醒、不擋打卡，免得一改守則全公司上不了班。
- 選單：審閱人多一頁之後，電腦版攤成一排會跟右邊的圖示重疊，`FLAT_MAX` 改回 6，現場人員與審閱人也變兩層。
- 待確認：服務年限條款（合理補償、年限長短）與守則裡不得討論薪資、兼職限制這幾條，請勞資顧問看過。

## 2027-01-01 — 日薪職等、年度總表、投保公司、遲到扣薪（只在測試站，migration-2.67）

- **核定的職等只是職稱，薪水另外調。** 兩件事常常不同步（先升等、下個月才調薪），所以畫面把「核定的職等」跟「日薪對應的職等」並排，差幾等標出來就好，不互相連動。
- **會計、協理登記之後自動開「薪資總表與職等」，不用再開一次權限。** 開關照舊可以個人關掉；工地主任不開，就算登記了也一樣。做在 DB trigger，因為登記的入口不只一個。
- **總表沒鎖定的月份最多試算 3 個。** 每個月都要把整個月的出勤重算一遍，12 個月一起算會太慢；早就該鎖的月份標「還沒結算」，比給一個慢慢變的數字清楚。
- **公司看「那個月月底保在哪一家」**，不看名冊現在填哪一家：薪水由投保的那一家付，年中換公司的人在兩家的總表各有一列。換公司只能從每月 1 日開始，不拆月。
- **遲到扣薪要會計按一下**，跟請假扣薪同一個原則；業主定的規則是「一個月 3 次、每次 5 分鐘內不扣」。扣的是沒有工作的那幾分鐘，所以照分鐘單價算、不加罰；全勤與績效獎金的取消由會計處理。
- **調薪通知自動送給本人**，管理的人另外有一段可以複製的文字（傳群組或私訊用）。LINE 只寫「有一則通知」，不帶金額。
- 待確認：調薪通知寫「請不要跟別人討論」、遲到取消整筆全勤獎金，這兩項請勞資顧問看過；總表的欄位給會計師事務所看過再定。

## 2027-01-01 — 出工核對、補打卡、改出勤留原因（只在測試站，migration-2.68）

- **打卡不直接變成出勤，中間要有人按確認。** 卡只證明人到過，有沒有做事、算全天還是半天，由看得到現場的人判斷；會計月底只處理例外。
- **會計可以跳過主管直接登記**，但改主管確認過的、或跟打卡不一樣的，要寫原因。不擋住會計，是因為主管忘了按的時候薪水還是要發。
- **漏打卡從「請辦公室補登」改成本人申請、主管核准。** 辦公室不在現場，本來就要回頭問主管；舊的補登留著給手機壞掉這種情況。
- **上下班卡只有一張時，出勤登記不再先帶成全天**：帶好的東西很容易一起被存進去，等於沒有人看過。
- **回報沒人看過就算合格，主管按不合格才退。** 反過來做的話，主管每天要多按一輪，一忙就全部卡住。出勤跟回報分開：回報不合格，出勤照記。
- **自己不能確認自己，核定人也一樣。** 主任那天的出勤由另一位主任、或登記的直屬主管確認。
- **領班不用另外開權限**：登記成別人的直屬主管就看得到出工核對，取消登記就收回。核定人單獨關掉的不會被打開。
- **下包廠商的材料可以寫「沒有」**：業主要求一定要有數量，但有些廠商那天只出工、沒有進料，硬要填數字會變成亂填。
- **國定假日沒排班就不給假日工資**，只在「那一週有排班」時成立；沒有在用班表的時候照舊給，免得因為沒排班表整批少發。
- 待確認：國定假日沒排班不給錢、只認核准過的加班，這兩項請勞資顧問看過。

## 2027-01-01 — 線上報到、員工基本資料、急救資料（只在測試站，migration-2.69）

- **核定之後才開帳號，人來了才算到職。** 帳號先開好，新人到職當天就能用；年資、薪水從「確認到職」那天算，不是開帳號那天。到職前打卡會擋，免得沒來的人有出勤。
- **報到連結不用登入，但要手機末 4 碼。** 新人還沒有帳號，只能用連結；光有連結的人看不到任何東西，錯 5 次就鎖住。次數記在資料庫那一列，不是記在瀏覽器。
- **身分證、帳戶、健康資料加密，其他的不加密。** 名冊、通知、搜尋都要用到姓名電話，全部加密會什麼都做不了；真的外洩會出事的三類加密。
- **金鑰放資料庫的 Vault、不放環境變數**：正式站與測試站各自一把，不會拿錯；也不用有人經手貼金鑰。代價是每日備份裡沒有金鑰，要另外保存。
- **看完整號碼、看急救資料都留紀錄**，不是只擋權限。看得到的人有正當理由看，要防的是沒事去看。
- **協理看不到健康資料**：審核錄取跟核薪不需要知道，知道了反而有歧視的疑慮。工地主任只在「急救資料」看得到，那一頁沒有薪水與身分證。
- **改薪水帳戶要打原本的電話確認**：冒名改帳戶是最常見的詐騙，打新填的電話等於問騙子。
- **沒來報到就全部刪掉**，只留姓名：業主定的規則，也符合個資只在需要時保留的原則。
- **文件全文不進 repo**：repo 是公開的，而且內容公司自己會改。
- 待確認：勞動契約、職務說明書、個資同意書的文字要請勞資顧問看過才能給真的新人簽；證件照片在備份裡沒有加密，要不要再加一層。

## 2027-01-01 — 日薪人員自己排班、雙方同意才改班（只在測試站，migration-2.70）

- **本人排、主管確認，兩邊都按過才算數。** 沒排班的日子沒有日薪也不用請假，等於是工作條件，所以要留得下「誰同意過什麼」。
- **確認後改一天，由另一方同意。** 員工提的主管同意，公司提的本人同意；同意之前一律照原本的班表，不會有人單方面改。
- **辦公室的排班表也要守這個規則。** 確認過的月份只能改班別與案件，不然改班的紀錄就沒有意義。
- **等主管確認時本人不能改。** 主管看到的和最後確認的要是同一份；要改就請主管退回。
- **先帶好週一到週六**，員工通常只要點掉幾天；國定假日預設不排，真的要上班由本人勾同意。
- **國定假日放假不能當成那一週休息的那天**：法定的休息跟國定假日是兩件事，只排國定假日休的那一週會擋下來。
- **「那天有沒有排班」收成一個函式**，出工核對、月結、請假、加班單都問它，免得四個地方各有一套。
- 待確認：國定假日不在自己排的班表裡就沒有假日工資（業主 12/27 的決定），預設又是不排，等於日薪人員多半領不到，請勞資顧問看過。

## 2027-01-01 — 逐條核對業主的規則之後補上的（只在測試站，沒有新的 migration）

- **「該來沒來」從提醒變成要處理。** 原本只在出工核對提醒，月底沒有人接手，績效獎金照發。現在曠職分頁第一天就列出來，
  會計要選「曠職」或「有正當理由」；沒選之前獎金先不發，寧可補發，不要發了再追回。
- **月結的漏登清單把三種狀況併在一起**：沒紀錄、有打卡沒確認、備註寫請核對。它們的後果一樣（少算或多算薪水），分開提醒反而容易被略過。
- **加班單核准得晚，只自動加、不自動減**。加是照單子、沒有爭議；減會動到別人已經看過的數字，留給人判斷。
- **範圍外打卡做成開關、預設關**：工地座標還沒有全部校正過，一開始就擋會讓在現場的人打不了卡。座標確定之後再打開。
- **會計、協理看得到每個人的薪資單**：業主要他們核對每個月的薪水，只看總額沒辦法核對；加減項與鎖定還是要「可處理薪資」。
- 沒做：證照檔案存到公司 NAS（還沒有連線權限）；留職停薪期間年資怎麼算（看留停原因，待勞資顧問確認）。
