# 測試站（yumin-admin-test）

2026-11-28 建立。人事／薪資開始做之後，需要一個可以放假資料、可以真的套 migration 試幾天的地方，
不能再拿正式站邊做邊試。Phil 已同意每月多 10 美金（Supabase Pro 底下多一個專案的費用）。

| | 正式站 | 測試站 |
|---|---|---|
| Supabase 專案 | `yumin-admin-tokyo` | `yumin-admin-test` |
| project ref | `sgeuznnfasrgxlsqzxpc` | `kpvszdxejuhtvmuifhdd` |
| 區域 | 東京 | 東京 |
| 帳號（組織） | YU MIN DB | YU MIN DB（同一個） |
| 資料 | 裕民的真實資料 | 九個假帳號＋假的薪資資料，加上一份**從正式站複製過來的施工日誌**；可以隨便改、隨便刪 |
| 誰在用 | https://yumin-admin.vercel.app（`main` 分支） | 本機開發（`npm run dev`）＋ Vercel 測試網址（`test` 分支，見下面） |

兩個專案**完全分開**：各自的資料庫、登入帳號、照片與 PDF 儲存空間。測試站壞掉、清空、重建，都碰不到正式站。

## 本機怎麼連

Next.js 讀設定檔的優先順序：`.env.development.local`（只有 `next dev` 讀）＞ `.env.local`。

- `.env.local` — **正式站**的三個值（網址、anon key、service role key）。`next build`、`_work/` 裡的腳本讀這個。
- `.env.development.local` — **測試站**的同名三個值，加上 `NEXT_PUBLIC_ENV_LABEL=測試站`。
  所以 `npm run dev` 預設連測試站。

兩個檔都被 `.gitignore` 排除，不會進 repo。

**畫面最上面的色條**（`components/env-ribbon.tsx`）告訴你現在連哪裡。2026-12-06 起它看的是**實際連到哪個資料庫**
（網址裡的 project ref），不是只看有沒有設標籤：

- 琥珀色「測試站 — 跟正式站完全分開，可以放心試」→ 連的是測試站資料庫。
- **紅色「注意：這裡正連著正式站資料庫」** → 不是正式站網址（本機開發、或設錯的預覽網址）卻連著正式站資料庫。
  看到紅色就停手，不要測任何會寫入的功能。
- 正式站網址上什麼都不顯示。

**建置時的防呆**（`lib/env-guard.ts`，由 `next.config.ts` 呼叫）：在 Vercel 上建置時，Production 必須連正式站資料庫、
Preview 必須連測試站資料庫（網址與兩把金鑰都核對，金鑰只解出它屬於哪個專案、不輸出內容）；Production 不能帶測試站標籤，
Preview 不能帶 LINE 與排程金鑰。對不上就**建置失敗**，勾錯環境變數的版本上不了線。本機與 CI 不檢查。

要暫時用本機連正式站（例如重現只有正式資料才有的問題）：把 `.env.development.local` 裡測試站那四行註解掉、重啟 `npm run dev`，
確認色條變紅；用完改回來。

## Vercel 上的測試網址（2026-12-02）

不另外開 Vercel 專案，用現有 `yumin-admin` 專案的 **Preview 環境**：

- 推到 `test` 分支 → Vercel 自動部署到 **`https://yumin-admin-test.vercel.app`**（2026-12-06 加的短網址，在 Vercel 的 Domains 裡指定給 `test` 分支；
  原本的 `https://yumin-admin-git-test-yumindbs-projects.vercel.app` 也還能用）。固定網址，跟著 `test` 分支最新的 commit。
  `main` 照舊是正式站。排程（cron）只在 Production 跑，測試網址不會觸發。
- **環境變數分兩套**（Vercel → Settings → Environment Variables）：
  - 只勾 Production：正式站的 `NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY`、
    `LINE_CHANNEL_*`、`CRON_SECRET`。
  - 只勾 Preview：測試站的 `NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY`、`NEXT_PUBLIC_ENV_LABEL=測試站`。
    沒有 LINE 的變數 → 測試網址不會發通知給真人。
  - ⚠ 2026-12-02 以前所有變數是 Production＋Preview 都勾，**任何分支的預覽網址其實都連著正式站資料庫**。
    新增變數時 Vercel 預設三個環境全勾，記得改。
- **測試網址是公開的，不用登入 Vercel**（2026-12-07，Evelyn 指示關閉 Vercel Authentication — Phil 和員工沒有 Vercel 帳號，
  要能直接打開測試站）。現在擋在前面的只有系統自己的帳號密碼＋登入鎖定，跟正式站相同。
  同時變成公開的還有：`test` 分支每一版自己的網址、正式站每一筆部署自己的網址（登入與正式站相同）。
  開放前做完的事：建置檢查、只建 `main`／`test`、複製來的帳號換成隨機密碼、早期測試帳號停用、假帳號共用密碼換新、
  Git Fork Protection 明確設為開。**要再關起來**：Vercel → Settings → Deployment Protection → Vercel Authentication 打開（Standard Protection）。
- **只建 `main` 和 `test` 兩個分支**（`vercel.json` 的 `ignoreCommand`，2026-12-06）：其他分支推上去 Vercel 會直接略過，
  不佔建置額度，也不會多出一個帶著測試站金鑰的預覽網址。repo 是公開的 — 別人從 fork 發的 PR 靠 Vercel 的 Git Fork Protection 擋
  （Settings → Git），`ignoreCommand` 另外擋掉 repo 擁有者不是 `yumindb` 的建置。
- 改了 Preview 的環境變數要**重新部署**才生效（再推一個 commit 到 `test`，或在 Vercel 上對那筆部署按 Redeploy）。
- 流程：新功能先推 `test` → 在測試網址試 → 沒問題再合進 `main`（migration 也是先測試站、再正式站）。

## 測試帳號

下面九個假帳號共用一組密碼，寫在本機 `.env.development.local` 的 `TEST_ACCOUNT_PASSWORD`（不放 repo — repo 是公開的）。
要換密碼一律跑腳本，**只改那個檔案沒有用**（真正的密碼在測試站資料庫）；兩種跑法都會設到九個假帳號上，並同步各個 worktree 裡的副本，密碼不會顯示在畫面上：
- `node scripts/rotate-test-password.mjs` — 產生一組新的隨機密碼（密碼外流時用這個）。
- `node scripts/rotate-test-password.mjs --from-file` — 用自己取的密碼：先在**主資料夾**的 `.env.development.local` 寫好、存檔再跑。至少 8 個字、要有英文和數字。

（2026-12-07 換過一次：舊密碼曾被印進一個開發 session 的工具輸出，測試網址公開前先換掉。）
**真實員工用他們在正式站的帳號密碼登入測試站**（2026-12-07，Evelyn：員工要一起測試，不想讓他們多記一組密碼）：
密碼搬不過來，所以測試站在登入失敗時會向正式站的登入服務確認一次，對了就把測試站這個帳號的密碼設成同一組
（`lib/auth/prod-password-fallback.ts`；Vercel Preview 的 `LOGIN_FALLBACK_SUPABASE_URL`／`_ANON_KEY`）。
之後那個人在正式站改了密碼，測試站仍是舊的那一組，直到他用新密碼在測試站登入一次。
- 複製過來的帳號平常是一組沒有人知道的隨機密碼（`node scripts/lock-test-accounts.mjs`），所以沒有正式站密碼的人進不來。
- **早期的測試帳號在測試站已停用**（`office`、`supervisor`、`supervisor2`、`simlin`、`simwang`、`field`、`field2`、`peiwork`、`test`），
  停用的帳號不會向正式站確認、也登不進來；資料還在。重新複製正式站資料後 profiles 會被對齊回來，要再停用一次。
- ⚠ 代價：測試站的資料庫因此存有員工正式站密碼的雜湊。**測試站的金鑰要跟正式站一樣小心**；
  對正式站的影響只有「那個人多一次登入紀錄」，不讀寫任何資料表。本機開發（localhost）沒有設這兩個變數，不會向正式站確認。
登入帳號（＝ `@yumin.local` 前面那段）：

| 帳號 | 姓名 | 角色 | 薪資資料 |
|---|---|---|---|
| `boss` | 測試老闆 | 核定人 | — |
| `acct` | 測試會計 | 辦公室助理（**可處理薪資**） | — |
| `reviewer` | 測試審閱 | 審閱人 | — |
| `supa` | 測試主任A | 工地主任 | 日薪 2,450，投保 29,500＋1 眷屬 |
| `supb` | 測試主任B | 工地主任 | 日薪 2,450，投保 29,500 |
| `fieldc` | 測試現場C | 現場人員 | 日薪 2,200，投保 29,500 |
| `officed` | 測試助理D | 辦公室助理 | 月薪 31,000＋固定項目，投保 29,500 |
| `officee` | 測試助理E | 辦公室助理 | 月薪 30,500＋固定項目，投保 33,300 |
| `officef` | 測試助理F | 辦公室助理 | 月薪 31,000＋固定項目，投保 29,500＋1 眷屬 |

**切換身分**（2026-12-31）：用這九個帳號之一登入時，畫面最上面有「切換身分」選單，選了就直接換成那個帳號，不用登出、不用再打密碼。
是真的登入成那個人，看到、能做的事完全一樣；操作紀錄也記在那個帳號底下。名單寫死在 `lib/test-accounts.ts`，起點和終點都要在名單上、
而且要連著測試站資料庫才有 — 員工用自己的帳號登入看不到這個選單，也切不進任何員工的帳號；正式站沒有這個功能。

A–F 對應老闆娘 `薪資範例檔.xlsx` 的六欄；**2026 年 10 月的出勤、加減項、勞健保照她的表灌好了**，
月結（D3）做出來要能重現 39,996／79,468／29,604／41,755／34,651／39,613。
另有六個假案件（名稱前面有「（測試）」：許公館、嘉義長照、大園、月涵堂、天母、南港商辦大樓），沒有標單；
要測日誌用從正式站複製過來的真實案件（2026-12-01 複製過一次，檔案是 10/17 之後的）。

## 測試的人做了什麼、卡在哪裡（2026-12-07）

測試站會記下每個人的使用過程，讓 Evelyn 事後看得到「誰試了什麼、試到哪裡、卡在哪裡」。畫面最上面的黃色色條有寫明
「操作過程會記錄下來，用來改善系統」。

**記什麼**
- 開了哪一頁、按了哪個操作、花多久（本來就有的 `request_logs`）。
- 程式錯誤（本來就有的 `error_logs`）。
- **被擋住的訊息**：畫面跳出的錯誤／警告提示，以及操作送出後回來是「沒成功」的訊息（`blocked_messages`）。
- **他們自己送的問題回報**：畫面右邊黃色的「回報問題」標籤（只有測試站有）→ 選 卡住了／看不懂／資料不對／想建議，寫一段話送出
  （`feedback_reports`）。自動附上當時在哪一頁、什麼角色、什麼裝置、畫面大小。

**不記什麼**：表單裡填的內容、畫面截圖、滑鼠怎麼動；也不送給任何外部的分析服務。資料只在測試站自己的資料庫裡，
足跡保留 90 天、回報保留 1 年。

**在哪裡看**（要用系統管理者帳號登入，其他人打網址是 404）
- 「更多 ▾ → 系統監控 → **使用足跡**」（`/system/timeline`）：這段期間誰用過、最後停在哪、被擋住幾次；
  下面是最常擋住人的訊息。點名字看那個人一步一步做了什麼、每次來停在哪一頁。
- 「系統監控 → **問題回報**」（`/system/feedback`）：回報清單，可標 新／已看／已處理；「看他當時的使用足跡」跳到他送回報那一刻。

**誰是系統管理者**：Vercel 環境變數 `SYSTEM_ADMIN_USERNAMES`（逗號分隔的登入帳號）。測試站看的是 **Preview** 環境的那一個值
（2026-12-02 審查時這個變數是 Production／Preview 共用同一個值，也就是 `admin` = Evelyn — 所以 Evelyn 用 `admin` 登入測試站就看得到；
之後有人改過 Preview 的值就以 Vercel 上的為準）。名單裡沒有的帳號看不到這兩頁。本機是 `.env.development.local` 的同名變數（目前 `admin,test`；`test` 在測試站已停用，
所以本機要看這兩頁，得把一個登得進去的測試帳號暫時加進名單，看完拿掉）。

**本機要不要記**：`next dev` 預設不寫（見 PROJECT.md「系統監控」節）；要測這套功能時在 `.env.development.local` 暫時加 `MONITOR_IN_DEV=1`。

資料表在 `migration-2.47.sql`：**測試站已套，正式站還沒**（要 Evelyn 看過同意後再套）。

## 兩邊怎麼保持一致

**結構（資料表、權限、函式）靠 migration 檔同步，資料不同步。**

1. 新的 `docs/migration-2.X.sql` **先套測試站**，在本機實際用過。
2. 沒問題再套正式站（照舊：先乾跑、Evelyn 明確同意、套完唯讀驗證）。
3. 兩邊都套完，跑一次 [`schema-fingerprint.sql`](schema-fingerprint.sql)（唯讀）比對 — 每一類的筆數與雜湊都相同 = 結構一致。
   測試站比正式站多一支還沒上線的 migration 時，把那支新增的表填進檔案裡 `pending` 那一行再比。

[`MIGRATIONS.md`](MIGRATIONS.md) 的狀態欄記的是**正式站**；測試站一律是「全部都套了」。

**資料**：
- 正式 → 測試：**不會自動同步，要的時候手動跑一次**（見下面「正式站的日誌」）。
- 測試 → 正式：**永遠不做**。

**不會自動同步的東西**（改了正式站要記得測試站也改，反之亦然）：
- Supabase 後台的設定：Auth（公開註冊開關、密碼規則、網址白名單）、Storage 上限。
- `app_settings` 的值（薪資規則、費率）— 各站各自一份，方便在測試站亂調。
- LINE：測試站沒有設 LINE 金鑰，通知一律安全略過，不會發給真人。

## 正式站的日誌（複製一份過來測真實狀況）

Evelyn 2026-11-28：測試站基本上只有她自己用，要能測真實狀況 → 放一份正式站的施工日誌資料。

```
node scripts/copy-prod-to-test.mjs               # 資料表:帳號、案件、標單工項、日誌、簽核、編輯軌跡、現場回報、打卡、設定
node scripts/copy-prod-to-test.mjs --storage     # 另外複製最近 45 天的照片 / 簽名 / PDF,加上 PDF 字型
node scripts/copy-prod-to-test.mjs --storage=all # 全部(約 3 GB)
node scripts/copy-prod-to-test.mjs --dry         # 只看會複製多少
```

- **對正式站只讀**：腳本把正式站的連線包了一層，任何不是「讀」的請求直接丟錯、送不出去；來源／目的地的 project ref 寫死，對不上就不跑。
- 可以重複跑（想更新成最新的日誌就再跑一次）：已經有的列與檔案跳過，不會蓋掉測試站上改過的東西；
  `app_settings` 與 `holidays` 例外，會跟正式站對齊。
- 正式站的帳號複製過來後是一組沒有人知道的隨機密碼（正式站的密碼帶不走，也不該帶）— 見上面「測試帳號」。
- 沒加 `--storage` 時只有資料、沒有檔案：日誌看得到，但照片、簽名圖、PDF 會是破圖／下載不到。
- **測試站因此有真實的姓名與手寫簽名**（2026-12-02 查過：電話欄是空的，0 筆；沒有薪資 — 正式站還沒有薪資資料）。所以：測試站的金鑰一樣不能外流、
  不要把測試站帳號給別人用；哪天要給別人試用，先把這些資料清掉。
- LINE 綁定（`line_bindings`）故意不複製，測試站也沒設 LINE 金鑰 → 在測試站怎麼操作都不會發通知給真人。

## 用 Supabase MCP 時

兩個專案在同一個帳號底下，MCP 兩個都碰得到。**每次呼叫都要看 `project_id`**：
`kpvszdxejuhtvmuifhdd` = 測試站（可以直接寫入）；`sgeuznnfasrgxlsqzxpc` = 正式站（寫入前照規矩先問 Evelyn）。

## 重建測試站

測試站弄亂了可以整個重來：到 Supabase 後台把 `yumin-admin-test` 的資料清掉（或刪掉專案重開一個），
照 `MIGRATIONS.md` 的順序跑 `schema.sql`、`storage.sql`、`migration-2.1` … 最新一支，再灌假資料。
（`seed-accounts.sql` 是 POC 時期的舊檔，不要用。）
