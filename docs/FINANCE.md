# 財務系統（第 1 步：原樣接）

> 2026-12-13 起，**只在測試站**（`test` 分支＋測試站資料庫 `kpvszdxejuhtvmuifhdd`）。
> 正式站沒有資料表、沒有程式檔、也沒有這段程式（還沒進 `main`）。
> 為什麼這樣做在 [`decisions.md`](decisions.md) 2026-12-13「財務系統第 1 步」。

## 這一步做了什麼、沒做什麼

Phil 自己做了一套財務系統（純前端：`index.html`、`style.css`、`app.js`、`lib/*`，資料原本存在瀏覽器或 Claude 的雲端文件庫）。
第 1 步是把它**原樣**搬進裕民系統：

- 他的畫面與程式**一個字都不改**。只換掉最底下存資料的那一層（他的 `storage.js`）。
- 資料存進裕民的資料庫（測試站），附件存進裕民的 Storage，用裕民的帳號登入、用裕民的權限管誰能進來。
- 入口是 `/finance`：我們的頁面外框裡嵌一個 iframe，裡面是他的畫面。
- **2026-12-21 介面整合**：他的分頁搬到網站導覽列的第二排、顏色換成裕民配色 — 都是**送出去的時候**加的，
  他存在 bucket 裡的檔案還是原樣。見下面「外觀」一節。

**沒做（之後的步驟）**：畫面換成裕民的設計、跟案件／廠商／出勤對接、案號格式統一、真實資料匯入、拍照辨識（OCR）。

## 東西放在哪裡

| 東西 | 位置 | 進不進 repo |
|---|---|---|
| Phil 的程式檔 | 測試站 private bucket `finance-app/<版本>/`（目前 `phil-2026-12-17/`；`phil-2026-12-07/` 留著可以改回去） | **不進**（repo 是公開的；他的 `app.js` 裡寫死了真實案場名稱、公司統編、聯絡人） |
| Phil 的原始交接包 | Evelyn 本機 `D:\Evelyn\yumin\裕民現有資料\財務系統_交接包\`（自己是一個 git repo，標籤 = 版本） | 不進；**不要改裡面的檔** |
| 轉接層（取代他的 `storage.js`） | `public/finance-adapter.js` | 進（我們寫的，裡面沒有資料） |
| 伺服器端 | `lib/finance/`、`app/api/finance/*`、`app/(app)/finance/page.tsx` | 進 |
| 資料 | `finance_docs`（一列 = 他的一個文件）、`finance_assets`＋bucket `finance-assets`（附件） | — |
| 模擬資料產生器、匯入、上傳腳本 | `scripts/finance-*.mjs` | 進（模擬資料全是假的） |

## 怎麼接的

```
/finance（我們的頁面：驗登入 + mod.finance，沒有就 404）
  └─ <iframe src="/api/finance/app/<版本>/index">          ← 他的 index.html，從 bucket 送出，驗過權限
        ├─ style.css、app.js、lib/*                        ← 同上（/api/finance/app/<版本>/…）
        └─ storage.js → 307 → /finance-adapter.js          ← 換成我們的轉接層
              ├─ 讀／寫資料   → /api/finance/docs
              ├─ 附件         → /api/finance/assets（登記、確認、刪除）＋ 直接上傳到 Storage
              ├─ 開附件       → /api/finance/file/<id>（驗權限 → 轉到 5 分鐘有效的網址）
              └─ 使用者姓名   → /api/finance/profiles
```

- **每一支 `/api/finance/*` 都先過 `financeGate()`**：沒登入 401、沒有 `mod.finance` 一律 404（不洩漏「有這個功能」）。
  寫入的路由另外檢查同源（`isSameOrigin`）。資料表與 bucket 都沒有任何 RLS policy，只有伺服器（service role）碰得到。
- 網址都在 `/api/` 底下，所以不進使用足跡（`request_logs`）— 轉接層每 20 秒同步一次，記了會灌爆。
- `next.config.ts`：全站 `X-Frame-Options: DENY`，只有 `/api/finance/app/*` 放寬成 `SAMEORIGIN`（只能被本站的頁面嵌入）。
- 他的程式檔只在 `/finance` 那個 iframe 裡載入，其他頁面完全不受影響。
- **快取**：入口 `no-store`；其他程式檔 `private, no-cache`＋ETag（瀏覽器可以留著，但每次用之前都要回來問，先驗權限才回 304）；
  附件的轉址 `no-store`。2026-12-13 實測過：如果讓瀏覽器直接用快取，同一台電腦換一個沒權限的人登入，拿得到上一個人留下的檔案。

## 外觀：配色與分頁（2026-12-21）

Evelyn：「分頁放到上面來，配色都用裕民配色」。他的檔案不能改，所以兩件事都在外面做：

- **配色**（`lib/finance/theme.ts`）：他的 `style.css` 整份用 CSS 變數上色（`--bg`、`--accent`、`--ok`… 共 16 個）。
  入口路由（`/api/finance/app/<版本>/index`）送出 `index.html` 時，在 `</head>` 前面插一段 `<style id="ym-theme">`，
  把這些變數換成裕民的色值，並把 `<html>` 標成 `data-theme="light"` — 他的深色模式只在沒有這個標記時才啟動，
  所以電腦設成深色也不會變黑。色值來自 `lib/brand-colors.ts`，有測試逐一比對是不是裕民的顏色。
  匯出的 PDF 也會跟著用裕民的顏色（他是把畫面轉成 PDF）。
- **分頁**：iframe 的網址帶 `?embed=1` 時，`<html>` 多一個 `ym-embed` class，樣式把他的 `<nav id="nav">` 與大標題藏起來。
  `app/(app)/finance/finance-frame.tsx` 讀他那排分頁（哪幾個、哪個亮著），登記到 `components/page-tabs.tsx`，
  由導覽列第二排（`ZoneSubNav`）畫出來；點的時候是去按他原本那個連結，所以切換的邏輯還是他的。
  手機沒有第二排，分頁畫在頁面標題下面，可以左右滑。
- **網址**：選到的分頁寫在我們的網址後面（`/finance#report`），重新整理、貼給別人都會回到同一頁。
- **高度與對齊**：iframe 滿版、高度剛好到頁尾，裡面的左右邊界用 `--ym-pad-l`／`--ym-pad-r` 對齊頁面標題。
- 不帶 `?embed=1` 直接開入口網址：顏色一樣是裕民的，但他自己的分頁還在（除錯時好用）。
- **換版時**：`scripts/finance-upload-app.mjs` 會多檢查外觀 — 他有沒有多出還沒換掉的顏色變數、有沒有寫死的顏色、
  分頁列還讀不讀得到。有的話會列出來（只提醒，不擋上傳），照著補 `lib/finance/theme.ts`。
- 沒動的：「案場」選單與「已同步 N 筆」那一行留在他的畫面裡；表單、表格的排法也是他原本的。

## 轉接層對上他原本的 `storage.js`

他的程式透過 `window.claude.use(名稱)` 拿五種東西，再加一個全域函式 `BU(id)`：

| 他用的介面 | 我們怎麼接 | 狀態 |
|---|---|---|
| `use("db")`：`doc(path)`／`collection(name)` 的 `get`、`set`、`update`、`delete`、`onSnapshot`，`collection().doc()` 自動產生 id | 開頁時一次讀全部進記憶體；寫入送 `/api/finance/docs`（帶版本號）；存成功才更新記憶體並通知畫面；失敗丟 `{ code }`，他的畫面會顯示「儲存失敗（…），請再試一次」 | ✅ |
| 快照的 `metadata.fromCache` | 一律 `false`（他的程式看到 `false` 才把畫面標成「讀完了」） | ✅ |
| `use("assets")`：`upload(blob)`、`delete(id)`、`list()` | 上傳：登記 → 瀏覽器直接傳到 Storage → 確認（附件最大 20MB，Vercel 單次請求只收 4.5MB，所以不經過我們的伺服器）。只收 png／jpeg／gif／webp／pdf。`list()` 他沒用到，回空的 | ✅ |
| `BU(id)`（同步，塞進 `<img src>`） | 回 `/api/finance/file/<id>` | ✅ |
| `use("downloads")`：`save(name, blob)` | 瀏覽器直接下載 | ✅ |
| `use("user")`：`id()`、`profiles(ids)` | 裕民登入的那個人；姓名來自 `profiles.full_name` | ✅ |
| `use("sample")`（拍照辨識單據） | **沒接**，回 `null` — 他的程式遇到 `null` 會跳過辨識，照片照樣存成附件，欄位自己填 | ❌ 之後再說 |
| `fetch("data/ar.json")` | 沒有這個檔。2026-12-07、12-17 版都沒有任何按鈕會走到這一行 | — |

對不對得上有測試釘住：`lib/__tests__/finance-adapter.test.ts` 把轉接層丟進假的瀏覽器環境，後面接一個規則跟資料庫函式一樣的假伺服器。

### 兩個人同時改同一筆

他的程式有很多「整包讀出來、改一列、整包寫回去」的資料（舊帳冊、主檔清單、發票期別、每月工作表）。
原本各用各的瀏覽器沒有問題，搬到多人共用之後，沒有保護的話會互相蓋掉而沒有人知道。所以：

- 每個文件有版本號。寫入時帶著「我看到的是第幾版」，資料庫函式 `finance_write()` 比對，不一樣就**什麼都不改**。
- 被擋下來的人：畫面自動換成最新的內容，並看到「儲存失敗（別人剛改過這筆資料，畫面已經更新成最新的），請再試一次」。
- 例外兩種不算衝突：`update` 改的欄位跟別人改的不一樣 → 在最新的內容上重做，兩邊的修改都留著；
  其實已經存進去、只是回應沒收到 → 再按一次當作成功。
- 別人的變動怎麼到我的畫面：每 20 秒、以及切回這個分頁／恢復連線時，問一次「第 N 版之後有什麼變了」。

**還沒做的**：表單打開的期間不會鎖住。兩個人同時打開同一筆，後存的人會被擋、要重填（不會默默蓋掉，但要重做一次）。

## 權限

- 權限 key `mod.finance`，登記在 `lib/modules.ts`（分區「財務」）。**核定人預設有**；其他人要個人開通，目前只開放「核定人 → 辦公室助理」。
- 這個權限是 `wired`（頁面、每一支 API 都只看它，不看角色），所以個人開通／關閉真的有效。
- **還沒有開通的畫面**。現在只能由程式呼叫 `setPermOverride()`（`lib/perms/admin.ts`）。要不要做、誰可以開給誰，是待決定的事。
- 沒有權限的人：導覽列沒有「財務」、打 `/finance` 看到「找不到這個頁面」、所有 `/api/finance/*` 回 404。
  「全部功能」頁上，辦公室助理看得到上鎖的「財務系統」卡片（因為可以開給他）；主任、現場人員、審閱人完全看不到。
- Evelyn 的 `admin` 帳號不是核定人，預設看不到。測試站請用核定人的假帳號。
- **環境開關**（`lib/finance/enabled.ts`）：只有連著測試站資料庫的環境才開。其他環境（正式站）`mod.finance` 一律當作沒有 —
  導覽列、卡片、頁面、API 全部跟著不見，連核定人也看不到。所以這段程式就算跟著別的東西被合進 `main`，正式站也不會多出一個點進去是空的「財務」入口。
  正式站要開：Vercel 的 Production 環境變數加 `FINANCE_ENABLED=1`（先做完最後一節的事）。

## 常用操作（都只碰測試站，腳本會擋其他環境）

```bash
# Phil 給了新版：先在交接包那邊 commit 並打標籤（例 phil-2027-01-15），再
node scripts/finance-upload-app.mjs --from "<交接包資料夾>" --tag phil-2027-01-15 --check   # 只檢查他用到的介面我們接了沒
node scripts/finance-upload-app.mjs --from "<交接包資料夾>" --tag phil-2027-01-15           # 上傳到 finance-app/phil-2027-01-15/
# 然後把 lib/finance/config.ts 的 FINANCE_APP_VERSION 改成新標籤、部署。舊版的資料夾留著，改回去就是退版。

# 灌模擬資料（可以重跑；只寫有變的）
node scripts/finance-import.mjs --mock --site-from "<交接包>/2_原始碼/app.js"
node scripts/finance-import.mjs --mock --site-from "<…>" --prune     # 連「資料庫有、模擬資料沒有」的也刪掉 = 還原成乾淨的模擬資料
node scripts/finance-import.mjs <匯出檔.json> --dry-run               # 之後真實資料也走這一支：{ "集合/文件id": {…}, … }
```

- `--site-from` 是為了讓「請款輸入」一打開就有資料：他的程式開頁時預設選一個寫死的案場，腳本從他的檔案裡讀出那個名稱（不寫進 repo），多產三筆掛在那個案場下。
- 模擬資料（`scripts/finance-mock-data.mjs`）每次產生的內容一模一樣，廠商、人名、案場、金額都是一看就知道的假資料（「測試水電行甲（假資料）」）。**不要放真實廠商、金額、員工姓名進去。**
- migration 是 `docs/migration-2.49.sql`（**正式站不要跑**）。

## 已知限制與要注意的

- **沒有修改歷程**。`finance_docs` 只留每個文件「現在的內容」（刪除的留最後一版）。故意沒掛 `audit_logs`：那張表所有辦公室助理都讀得到，
  掛了等於把財務資料攤給沒開通的人；帳冊類的文件一包很大，每改一列留一整包也很佔空間。上正式站前要決定要不要留、留多久、誰看得到。
- **附件不會自動清**。他的程式刪掉一筆請款時不會刪它的附件；我們的「刪除附件」也只是標記。之後要有清理排程。
- **附件每次打開都重新下載**（轉址不快取，見上面的「快取」）。量大了再想辦法。
- **手機**：他的畫面是照電腦做的，手機上開得起來、能操作，但表格很擠。2026-12-21 起分頁可以左右滑、畫面高度跟著螢幕，
  表單與表格本身還是他原本的排法，等畫面改版一起處理。
- 他的 `app.js` 裡寫死的真實資料（案場清單、三家公司的統編與聯絡資訊）會送到有權限的人的瀏覽器 — 這是他原本的設計，原樣接就會這樣。
- 單一文件上限 1MB（伺服器）／1.5MB（資料庫）。帳冊類如果一包長到這麼大，要請 Phil 拆。
- 每日備份（`backup.yml`）備的是正式站；測試站的財務資料沒有備份（都是模擬資料）。**上正式站時要確認 `finance_docs`、`finance_assets` 與兩個 bucket 有進備份。**
- 讀取量：開一次頁讀全部文件一次，之後每個開著的分頁每 20 秒一個很小的請求。幾個人用沒有感覺；如果以後很多人整天開著，再改成有變動才推。

## 上正式站之前要決定／要做的

1. 要不要留修改歷程（見上）。
2. 誰可以用：除了核定人，還要開給誰？要不要做開通的畫面？
3. 真實資料：請 Phil 從他現在用的地方匯出（含附件），格式對上 `finance-import.mjs`。附件的匯入還沒寫。
4. 正式站套 migration-2.49、把程式檔上傳到正式站的 `finance-app` bucket（`finance-upload-app.mjs` 目前只准測試站，要加一個明確的正式站開關），
   最後才在 Vercel 的 Production 環境變數加 `FINANCE_ENABLED=1`。
5. 備份涵蓋財務資料表與 bucket；附件清理排程。
6. 跟 Phil 講好：之後他改版，`storage.js` 這一層的介面盡量不要動；要動先講（`--check` 會抓到新用的介面）。
