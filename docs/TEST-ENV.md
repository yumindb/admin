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
| 誰在用 | https://yumin-admin.vercel.app | 本機開發（`npm run dev`） |

兩個專案**完全分開**：各自的資料庫、登入帳號、照片與 PDF 儲存空間。測試站壞掉、清空、重建，都碰不到正式站。

## 本機怎麼連

Next.js 讀設定檔的優先順序：`.env.development.local`（只有 `next dev` 讀）＞ `.env.local`。

- `.env.local` — **正式站**的三個值（網址、anon key、service role key）。`next build`、`_work/` 裡的腳本讀這個。
- `.env.development.local` — **測試站**的同名三個值，加上 `NEXT_PUBLIC_ENV_LABEL=測試站`。
  所以 `npm run dev` 預設連測試站。

兩個檔都被 `.gitignore` 排除，不會進 repo。

**畫面最上面的色條**（`components/env-ribbon.tsx`）告訴你現在連哪裡：

- 琥珀色「測試站 — 跟正式站完全分開，可以放心試」→ 連的是測試站。
- **紅色「注意：本機正連著正式站資料庫」** → 本機開發卻沒有 `NEXT_PUBLIC_ENV_LABEL`，代表 `.env.development.local`
  沒設好或被改掉了。看到紅色就停手，不要測任何會寫入的功能。
- 正式站網址上什麼都不顯示。

要暫時用本機連正式站（例如重現只有正式資料才有的問題）：把 `.env.development.local` 裡測試站那四行註解掉、重啟 `npm run dev`，
確認色條變紅；用完改回來。

## 測試帳號

所有帳號共用一組密碼，寫在本機 `.env.development.local` 的 `TEST_ACCOUNT_PASSWORD`（不放 repo — repo 是公開的）。
從正式站複製過來的帳號（見下面「正式站的日誌」）也是這組密碼，帳號名稱跟正式站一樣。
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

A–F 對應老闆娘 `薪資範例檔.xlsx` 的六欄；**2026 年 10 月的出勤、加減項、勞健保照她的表灌好了**，
月結（D3）做出來要能重現 39,996／79,468／29,604／41,755／34,651／39,613。
另有六個假案件（名稱前面有「（測試）」：許公館、嘉義長照、大園、月涵堂、天母、南港商辦大樓），沒有標單；
要測日誌用從正式站複製過來的真實案件（2026-12-01 複製過一次，檔案是 10/17 之後的）。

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
- 正式站的帳號複製過來後密碼一律是測試站共用密碼 — 正式站的密碼帶不走，也不該帶。
- 沒加 `--storage` 時只有資料、沒有檔案：日誌看得到，但照片、簽名圖、PDF 會是破圖／下載不到。
- **測試站因此有真實的姓名、電話、簽名**（沒有薪資 — 正式站還沒有薪資資料）。所以：測試站的金鑰一樣不能外流、
  不要把測試站帳號給別人用；哪天要給別人試用，先把這些資料清掉。
- LINE 綁定（`line_bindings`）故意不複製，測試站也沒設 LINE 金鑰 → 在測試站怎麼操作都不會發通知給真人。

## 用 Supabase MCP 時

兩個專案在同一個帳號底下，MCP 兩個都碰得到。**每次呼叫都要看 `project_id`**：
`kpvszdxejuhtvmuifhdd` = 測試站（可以直接寫入）；`sgeuznnfasrgxlsqzxpc` = 正式站（寫入前照規矩先問 Evelyn）。

## 重建測試站

測試站弄亂了可以整個重來：到 Supabase 後台把 `yumin-admin-test` 的資料清掉（或刪掉專案重開一個），
照 `MIGRATIONS.md` 的順序跑 `schema.sql`、`storage.sql`、`migration-2.1` … 最新一支，再灌假資料。
（`seed-accounts.sql` 是 POC 時期的舊檔，不要用。）
