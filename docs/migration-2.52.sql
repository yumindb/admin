-- ==========================================================================
-- Migration 2.52 — 投標估價系統（1 號）第 1 步：正本＋查詢用資料庫
-- ==========================================================================
-- 用途:
--   Phil 的投標估價系統(單機版,資料原本存在瀏覽器 IndexedDB)接進裕民系統。分兩層:
--
--   【正本】他的程式存什麼就存什麼(一包 JSON):
--     1. bid_raw        — store('cases' 投標案 / 'kv' 共用設定、價格表、以前的報價資料)+ key + jsonb
--     2. bid_write()    — 唯一的寫入口,帶版本檢查(兩個人同時改同一案,後存的人被擋下來)
--     3. bid_snapshot() — 開頁時讀全部
--     4. bid_blobs      — 上傳的檔案(標單 Excel、合約)登記簿;檔案本身在 bucket bid-files
--
--   【查詢用資料庫】從正本拆出來的整齊表格(唯讀、可以整個刪掉重拆),給查詢、AI、之後串案件用:
--     bid_cases / bid_lines / bid_packages / bid_vendor_quotes / bid_vendor_prices
--     bid_price_groups / bid_price_items / bid_files
--     5. bid_replace_case()   — 一案的拆表結果整批換掉(同一個交易,查的人不會看到拆到一半)
--     6. bid_replace_prices() — 價格表整批換掉
--
--   另外:bid-app(程式檔)、bid-files(標單、合約)兩個 private bucket;角色預設補 owner / mod.bid。
--
-- 設計:
--   - **正本只有 bid_raw 一份。** 查詢庫是副本:拆表程式(lib/bid/extract.ts,純函式)把正本轉成列,
--     bid_replace_*() 整批換掉。不做反方向(拿查詢庫當正本、兩邊對應):他的程式改版就會壞。
--     之後畫面整合進裕民時,再把查詢庫升格成正本(到時另一支 migration)。
--   - 「有沒有拆過最新的」:bid_raw.extracted_version = 拆表當時的 version。不相等 = 有變動還沒拆。
--     伺服器在存檔後(有重要變動時馬上、平常最多一分鐘一次)與開頁時補拆;查詢的程式先補拆再查。
--   - 版本號是全表共用的流水號(同財務 2.49 的理由:號碼順序 = 完成順序,寫入排隊)。
--   - 刪除投標案只標 deleted,內容留著(誤刪救得回來)。查詢庫那一案整個拿掉。
--   - 金額不在資料庫重算:報價單價、議價後單價取他「已送出的版本」快照(c.vers[].snap),
--     成本單價 = 材料＋工資(他的規則)。加成、公式項目、議價分攤都是他程式裡的規則,在這裡再算一次一定會對不上。
--   - 所有表都開 RLS、**沒有任何 policy**、收回 anon / authenticated:只有伺服器(service role)碰得到。
--     誰能用由程式的 mod.bid 權限決定(/api/bid/* 每一支都先驗)。函式也只給 service_role。
--   - 沒有掛 audit_trigger_fn():一案一包好幾 MB、存得很頻繁,每次留一整包太佔空間;而且操作紀錄
--     辦公室助理都看得到。要不要留修改歷程是上正式站前要決定的事(見 docs/BID.md)。
--   - 圖說、規範不進雲端(存在案件資料夾 = NAS),bid_files 只記檔名與路徑。
--
-- 跑法:Supabase SQL Editor 貼上執行,或 MCP apply_migration。冪等。需先跑 2.48(role_perm_defaults)。
--
-- 執行狀態:測試站(ref kpvszdxejuhtvmuifhdd)見 docs/MIGRATIONS.md;**正式站不要跑**
--   (投標估價目前只在測試站,上正式站要 Evelyn 明確同意)。
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. bid_raw:正本
-- --------------------------------------------------------------------------
create sequence if not exists public.bid_raw_version_seq;
revoke all on sequence public.bid_raw_version_seq from public, anon, authenticated;

create table if not exists public.bid_raw (
  -- 'cases' = 一個投標案;'kv' = settings(共用設定)、price(材料價格表)、hist(以前的報價資料)
  store       text not null check (store in ('cases', 'kv')),
  -- cases:投標編號(例 BID-11512-001);kv:settings / price / hist
  key         text not null check (key ~ '^[^/[:space:][:cntrl:]]{1,120}$'),
  data        jsonb not null,
  version     bigint not null,
  deleted     boolean not null default false,
  -- 查詢庫拆到哪一版(null = 還沒拆過);不等於 version = 有變動還沒拆
  extracted_version bigint,
  extracted_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(id) on delete set null,
  primary key (store, key)
);

create unique index if not exists bid_raw_version_key on public.bid_raw (version);

alter table public.bid_raw enable row level security;
revoke all on public.bid_raw from anon, authenticated;

comment on table public.bid_raw is
  '投標估價系統的正本:Phil 的程式存的原始 JSON(投標案、共用設定、價格表、以前的報價)。只有伺服器碰得到。見 docs/BID.md';

-- --------------------------------------------------------------------------
-- 2. bid_write():唯一的寫入口
--    p_base:呼叫的人手上那一份的版本號(不存在 = 0)。對不上就什麼都不改,回 ok=false 與現在的版本。
--    p_force:不檢查版本(價格表、以前的報價資料這種「整份重讀」的,後寫的贏)。
--    回傳不帶 data(一案好幾 MB,不要來回傳);被擋下來時瀏覽器自己再讀一次。
-- --------------------------------------------------------------------------
create or replace function public.bid_write(
  p_store  text,
  p_key    text,
  p_data   jsonb,
  p_base   bigint,
  p_delete boolean,
  p_actor  uuid,
  p_force  boolean default false
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  cur  public.bid_raw%rowtype;
  base bigint := coalesce(p_base, 0);
  v    bigint;
begin
  if not coalesce(p_delete, false) then
    if p_data is null then
      raise exception '投標估價的資料不能是空的' using errcode = '22023';
    end if;
    if octet_length(p_data::text) > 40000000 then
      raise exception '投標估價的資料太大(上限約 40MB)' using errcode = '22023';
    end if;
  end if;

  perform pg_advisory_xact_lock(pg_catalog.hashtext('public.bid_raw'));

  select * into cur from public.bid_raw r
   where r.store = p_store and r.key = p_key
     for update;

  if not found then
    if coalesce(p_delete, false) then
      return jsonb_build_object('ok', true, 'version', 0, 'deleted', true);
    end if;
    if base <> 0 and not coalesce(p_force, false) then
      return jsonb_build_object('ok', false, 'version', 0, 'deleted', true);
    end if;
    v := nextval('public.bid_raw_version_seq');
    insert into public.bid_raw (store, key, data, version, deleted, updated_by)
    values (p_store, p_key, p_data, v, false, p_actor);
    return jsonb_build_object('ok', true, 'version', v, 'deleted', false);
  end if;

  if not coalesce(p_force, false) then
    if (cur.deleted and base <> 0) or (not cur.deleted and base <> cur.version) then
      return jsonb_build_object('ok', false, 'version', cur.version, 'deleted', cur.deleted,
                                'updated_at', cur.updated_at, 'updated_by', cur.updated_by);
    end if;
  end if;

  v := nextval('public.bid_raw_version_seq');
  if coalesce(p_delete, false) then
    if cur.deleted then
      return jsonb_build_object('ok', true, 'version', cur.version, 'deleted', true);
    end if;
    update public.bid_raw r
       set deleted = true, version = v, updated_at = now(), updated_by = p_actor
     where r.store = p_store and r.key = p_key;
    return jsonb_build_object('ok', true, 'version', v, 'deleted', true);
  end if;

  update public.bid_raw r
     set data = p_data, deleted = false, version = v, updated_at = now(), updated_by = p_actor
   where r.store = p_store and r.key = p_key;
  return jsonb_build_object('ok', true, 'version', v, 'deleted', false);
end;
$$;

revoke all on function public.bid_write(text, text, jsonb, bigint, boolean, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.bid_write(text, text, jsonb, bigint, boolean, uuid, boolean)
  to service_role;

-- --------------------------------------------------------------------------
-- 3. bid_snapshot():讀全部(不含已刪除的)
--    回 [{ s: store, k: key, v: version, d: data }]
-- --------------------------------------------------------------------------
create or replace function public.bid_snapshot()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('s', r.store, 'k', r.key, 'v', r.version, 'd', r.data)
                            order by r.store, r.key), '[]'::jsonb)
    from public.bid_raw r
   where not r.deleted;
$$;

revoke all on function public.bid_snapshot() from public, anon, authenticated;
grant execute on function public.bid_snapshot() to service_role;

-- --------------------------------------------------------------------------
-- 4. bid_blobs:上傳的檔案登記簿(標單 Excel、合約)
--    圖說、規範不在這裡:那些存在案件資料夾(NAS),見 bid_files。
-- --------------------------------------------------------------------------
create table if not exists public.bid_blobs (
  -- 他的程式記在資料裡的檔案 id(b + 時間 + 亂數)
  id            text primary key check (id ~ '^b[a-z0-9]{6,40}$'),
  storage_path  text not null unique,
  file_name     text,
  content_type  text,
  size_bytes    bigint check (size_bytes >= 0),
  uploaded_by   uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  -- 瀏覽器傳完、伺服器確認檔案真的在之後才填;沒填的開不到
  committed_at  timestamptz,
  -- 他的程式移除這個檔(換標單、換合約)時只標記,檔案先留著
  deleted_at    timestamptz
);

alter table public.bid_blobs enable row level security;
revoke all on public.bid_blobs from anon, authenticated;

-- --------------------------------------------------------------------------
-- 5. 查詢用資料庫(從正本拆出來;欄位說明見 docs/BID.md)
-- --------------------------------------------------------------------------

-- 投標案:一個投標案一列
create table if not exists public.bid_cases (
  bid_id            text primary key,          -- 投標編號 BID-11512-001
  name              text,                      -- 工程名稱
  owner_name        text,                      -- 業主
  company           text,                      -- 用哪家公司投(他輸入的公司名)
  due               text,                      -- 截止日(他輸入的原字)
  status            text,                      -- 投標中／已得標／未得標
  locked            boolean not null default false,  -- 已定案(簽約標單)
  case_no           text,                      -- 得標後的案號 115G012
  case_type         text,                      -- 工程類別代碼(G…)
  case_id           uuid references public.cases(id) on delete set null,  -- 對到裕民的案件(案號 = cases.code)
  created_text      text,                      -- 他記的建立時間(原字)
  boq_file_name     text,                      -- 業主標單原檔名
  sheet_count       integer,
  item_count        integer,                   -- 項目數(不含標題、小計)
  costed_count      integer,                   -- 有成本的項目數
  package_count     integer,
  quote_label       text,                      -- 最後一次送出的報價版本(報價 v3)
  quote_at          text,
  quote_total       numeric,
  nego_label        text,                      -- 最後一次議價版本
  nego_at           text,
  nego_total        numeric,
  nego_disc         numeric,                   -- 議價折數
  contract_no       text,
  contract_date     text,
  contract_amount_ex numeric,                  -- 合約總價(未稅)
  contract_amount_in numeric,                  -- 合約總價(含稅)
  duration_days     numeric,
  prepay_pct        numeric,
  progress_pct      numeric,
  retention_pct     numeric,
  warranty_months   numeric,
  diff_reason       text,                      -- 合約金額與議價合計不同的原因
  diff_by           text,                      -- 核准人
  contract_file_name text,
  raw_version       bigint not null,           -- 從正本哪一版拆的
  extracted_at      timestamptz not null default now()
);

-- 標單項目:標單一列(含工作表標題、分節標題、小計、彙總列)
create table if not exists public.bid_lines (
  bid_id          text not null references public.bid_cases(bid_id) on delete cascade,
  idx             integer not null,            -- 他的列編號(標單重新上傳會重排)
  sheet           text,                        -- 工作表名稱
  src_row         integer,                     -- 原檔第幾列(0 起算;工作表標題 = -1)
  level           smallint not null,           -- 0 項目 / 1 標題 / 2 小計 / 3 彙總列
  depth           smallint,                    -- 標題的層級
  item_no         text,                        -- 項次(原字,例「一」「1」「1.1」)
  section         text,                        -- 所屬分節(工作表／節名)
  name            text,                        -- 項目及說明
  unit            text,
  qty             numeric,                     -- 數量(照業主原檔,系統不改)
  note            text,
  orig_price      numeric,                     -- 業主原檔上的單價(有的話)
  formula         text,                        -- 業主原檔單價是公式時的公式
  package_id      text,                        -- 所屬詢價包(null = 自己估)
  kind            text,                        -- 類型(他手動設的;null = 照品名自動判斷)
  markup_class    text,                        -- 加成類別 M/L/H/T(他手動設的;null = 自動)
  markup_pct      numeric,                     -- 單項加成 %(他手動設的)
  material_price  numeric,                     -- 材料單價
  labor_price     numeric,                     -- 工資單價
  cost_price      numeric,                     -- 成本單價 = 材料＋工資(兩個都沒有 = null)
  price_source    text,                        -- 價格來源:quote 廠商報價 / qmiss 廠商沒報 / price 價格表 / todo / manual 手填 / hist 以前的價格
  source_vendor   text,                        -- 價格來源的廠商或經銷商
  source_detail   jsonb,                       -- 價格來源的完整內容(他的 l.src)
  manual_quote    numeric,                     -- 手動改過的報價單價
  quote_price     numeric,                     -- 最後一次送出的報價版本裡的單價
  nego_price      numeric,                     -- 議價後單價(最後一次議價版本)
  recheck         text,                        -- 標單改版要重新確認的原因
  primary key (bid_id, idx)
);
create index if not exists bid_lines_name_idx on public.bid_lines (name);

-- 詢價包
create table if not exists public.bid_packages (
  bid_id        text not null references public.bid_cases(bid_id) on delete cascade,
  package_id    text not null,
  name          text,
  markup_pct    numeric,
  chosen_vendor text,                          -- 選定的廠商(報價 id)
  item_count    integer,
  primary key (bid_id, package_id)
);

-- 廠商報價:一家廠商對一個詢價包的一次報價
create table if not exists public.bid_vendor_quotes (
  bid_id      text not null references public.bid_cases(bid_id) on delete cascade,
  quote_id    text not null,
  package_id  text,
  vendor      text,
  quote_date  text,
  file_name   text,
  item_count  integer,                         -- 報了幾項單價
  total       numeric,                         -- 單價 × 標單數量的合計
  chosen      boolean not null default false,
  primary key (bid_id, quote_id)
);

-- 廠商報價明細:一家廠商對標單一項的單價
create table if not exists public.bid_vendor_prices (
  bid_id    text not null references public.bid_cases(bid_id) on delete cascade,
  quote_id  text not null,
  line_idx  integer not null,
  price     numeric,
  primary key (bid_id, quote_id, line_idx)
);

-- 材料價格表:折數群組(折數表)
create table if not exists public.bid_price_groups (
  group_code   text primary key,
  brand        text,
  item         text,
  discount     numeric,                        -- 目前折數
  effective    text,                           -- 生效日期(原字,例 115.12)
  vendors      jsonb                           -- 各經銷商的折數與日期 {經銷商: {d, t}}
);

-- 材料價格表:一筆材料(約 7,223 筆)
create table if not exists public.bid_price_items (
  item_id        text primary key,             -- 價格表的編號
  category       text,                         -- 大類
  item           text,                         -- 品項
  brand          text,
  spec           text,
  unit           text,
  list_price     numeric,                      -- 牌價
  vendor_list    jsonb,                        -- 各經銷商自己的牌價 {經銷商: 牌價}
  group_code     text,                         -- 折數群組
  nets           jsonb,                        -- 各經銷商實售價 [{v, list, disc, net, date}](牌價 × 折數,跟他的程式同一個算法)
  pricing_method text,
  note           text
);
create index if not exists bid_price_items_item_idx on public.bid_price_items (item);

-- 檔案清單:標單、合約(雲端)、圖說與規範(NAS)…不存檔案本身
create table if not exists public.bid_files (
  id             bigserial primary key,
  bid_id         text not null,
  -- 'case' = 從正本拆出來的(重拆時整批換掉);'nas' = 掃描案件資料夾得到的;'manual' = 人工登記
  origin         text not null check (origin in ('case', 'nas', 'manual')),
  kind           text,                         -- 標單 / 圖說 / 規範 / 合約 / 其他…
  file_name      text not null,
  size_bytes     bigint,
  modified_at    timestamptz,
  -- 'cloud' = bid-files bucket(blob_id);'nas' = 案件資料夾裡(nas_path 是相對於案件資料夾的路徑)
  location       text not null check (location in ('cloud', 'nas')),
  blob_id        text,
  nas_path       text,
  registered_by  uuid references public.profiles(id) on delete set null,
  registered_at  timestamptz not null default now()
);
create index if not exists bid_files_bid_idx on public.bid_files (bid_id);
create unique index if not exists bid_files_nas_path_key on public.bid_files (bid_id, nas_path)
  where origin in ('nas', 'manual');

do $$
declare t text;
begin
  foreach t in array array['bid_cases','bid_lines','bid_packages','bid_vendor_quotes','bid_vendor_prices',
                           'bid_price_groups','bid_price_items','bid_files']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- --------------------------------------------------------------------------
-- 6. bid_replace_case():一案的拆表結果整批換掉
--    p_rows = { case: {...}, lines: [...], packages: [...], quotes: [...], prices: [...], files: [...] }
--    p_rows = null → 這一案已刪除,查詢庫拿掉。
--    只在正本還是 p_raw_version 那一版時才標記「拆過了」(拆的期間又有人存檔,就留著下次再拆)。
-- --------------------------------------------------------------------------
create or replace function public.bid_replace_case(p_bid_id text, p_raw_version bigint, p_rows jsonb)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(pg_catalog.hashtext('public.bid_cases:' || p_bid_id));

  delete from public.bid_cases c where c.bid_id = p_bid_id;     -- lines / packages / quotes / prices 跟著 cascade
  delete from public.bid_files f where f.bid_id = p_bid_id and f.origin = 'case';

  if p_rows is not null then
    insert into public.bid_cases
      select * from jsonb_populate_record(null::public.bid_cases,
        (p_rows -> 'case') || jsonb_build_object('bid_id', p_bid_id, 'raw_version', p_raw_version,
                                                  'extracted_at', now()));
    insert into public.bid_lines
      select * from jsonb_populate_recordset(null::public.bid_lines, coalesce(p_rows -> 'lines', '[]'));
    insert into public.bid_packages
      select * from jsonb_populate_recordset(null::public.bid_packages, coalesce(p_rows -> 'packages', '[]'));
    insert into public.bid_vendor_quotes
      select * from jsonb_populate_recordset(null::public.bid_vendor_quotes, coalesce(p_rows -> 'quotes', '[]'));
    insert into public.bid_vendor_prices
      select * from jsonb_populate_recordset(null::public.bid_vendor_prices, coalesce(p_rows -> 'prices', '[]'));
    insert into public.bid_files (bid_id, origin, kind, file_name, size_bytes, location, blob_id, nas_path)
      select p_bid_id, 'case', f.kind, f.file_name, f.size_bytes, f.location, f.blob_id, f.nas_path
        from jsonb_to_recordset(coalesce(p_rows -> 'files', '[]'))
          as f(kind text, file_name text, size_bytes bigint, location text, blob_id text, nas_path text);
  end if;

  update public.bid_raw r
     set extracted_version = p_raw_version, extracted_at = now()
   where r.store = 'cases' and r.key = p_bid_id and r.version = p_raw_version;
end;
$$;

revoke all on function public.bid_replace_case(text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.bid_replace_case(text, bigint, jsonb) to service_role;

-- --------------------------------------------------------------------------
-- 7. bid_replace_prices():材料價格表整批換掉(他每次讀價格表都是整份重讀)
-- --------------------------------------------------------------------------
create or replace function public.bid_replace_prices(p_raw_version bigint, p_rows jsonb)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(pg_catalog.hashtext('public.bid_price_items'));
  delete from public.bid_price_items where true;
  delete from public.bid_price_groups where true;
  if p_rows is not null then
    insert into public.bid_price_groups
      select * from jsonb_populate_recordset(null::public.bid_price_groups, coalesce(p_rows -> 'groups', '[]'));
    insert into public.bid_price_items
      select * from jsonb_populate_recordset(null::public.bid_price_items, coalesce(p_rows -> 'items', '[]'));
  end if;
  update public.bid_raw r
     set extracted_version = p_raw_version, extracted_at = now()
   where r.store = 'kv' and r.key = 'price' and r.version = p_raw_version;
end;
$$;

revoke all on function public.bid_replace_prices(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.bid_replace_prices(bigint, jsonb) to service_role;

-- --------------------------------------------------------------------------
-- 8. bucket:都是 private、都沒有 storage policy(只有 service role 讀寫)
-- --------------------------------------------------------------------------
-- 標單 Excel、合約(圖說、規範不放這裡)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bid-files', 'bid-files', false, 30 * 1024 * 1024, null)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 程式檔(index.html、app.js、lib/*),一個版本一個資料夾。不進 repo(repo 是公開的),
-- 由 scripts/bid-upload-app.mjs 從交接包資料夾上傳。
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bid-app', 'bid-app', false, 5 * 1024 * 1024, null)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- --------------------------------------------------------------------------
-- 9. role_perm_defaults:補上現在功能清單的列(多了 owner 的 mod.bid)
--    只補不刪(同 2.51 的理由)。測試只比對「編號最大」那一支的種子。
-- --------------------------------------------------------------------------

-- 種子(由 lib/modules.ts 的 rolePermPairs() 產生;測試會比對這一段)
-- >>> role_perm_defaults:begin
insert into public.role_perm_defaults (role, perm_key)
select v.role::public.user_role, v.perm_key
  from (values
    ('field_assistant', 'field-reports.create'),
    ('field_assistant', 'mod.account'),
    ('field_assistant', 'mod.attendance'),
    ('field_assistant', 'mod.field-reports'),
    ('field_assistant', 'mod.leaves'),
    ('field_assistant', 'mod.messages'),
    ('field_assistant', 'mod.my-cases'),
    ('field_assistant', 'mod.payslip'),
    ('office_staff', 'approvals.history'),
    ('office_staff', 'cases.manage'),
    ('office_staff', 'mod.account'),
    ('office_staff', 'mod.approvals'),
    ('office_staff', 'mod.cases'),
    ('office_staff', 'mod.dashboard'),
    ('office_staff', 'mod.field-reports'),
    ('office_staff', 'mod.leaves'),
    ('office_staff', 'mod.logs'),
    ('office_staff', 'mod.messages'),
    ('office_staff', 'mod.payroll'),
    ('office_staff', 'mod.payroll-attendance'),
    ('office_staff', 'mod.payslip'),
    ('office_staff', 'mod.reports'),
    ('office_staff', 'mod.schedule'),
    ('office_staff', 'mod.staff'),
    ('office_staff', 'reports.manage'),
    ('office_staff', 'schedule.edit'),
    ('owner', 'approvals.history'),
    ('owner', 'cases.manage'),
    ('owner', 'field-reports.create'),
    ('owner', 'logs.write'),
    ('owner', 'mod.account'),
    ('owner', 'mod.approvals'),
    ('owner', 'mod.ask'),
    ('owner', 'mod.bid'),
    ('owner', 'mod.cases'),
    ('owner', 'mod.dashboard'),
    ('owner', 'mod.field-reports'),
    ('owner', 'mod.finance'),
    ('owner', 'mod.leaves'),
    ('owner', 'mod.logs'),
    ('owner', 'mod.messages'),
    ('owner', 'mod.payroll'),
    ('owner', 'mod.payroll-attendance'),
    ('owner', 'mod.reports'),
    ('owner', 'mod.roadmap'),
    ('owner', 'mod.schedule'),
    ('owner', 'mod.staff'),
    ('owner', 'payroll.money'),
    ('owner', 'reports.manage'),
    ('owner', 'roadmap.rank'),
    ('owner', 'schedule.edit'),
    ('reviewer', 'approvals.history'),
    ('reviewer', 'mod.account'),
    ('reviewer', 'mod.approvals'),
    ('reviewer', 'mod.cases'),
    ('reviewer', 'mod.leaves'),
    ('reviewer', 'mod.logs'),
    ('reviewer', 'mod.messages'),
    ('site_supervisor', 'approvals.history'),
    ('site_supervisor', 'field-reports.create'),
    ('site_supervisor', 'logs.write'),
    ('site_supervisor', 'mod.account'),
    ('site_supervisor', 'mod.attendance'),
    ('site_supervisor', 'mod.cases'),
    ('site_supervisor', 'mod.field-reports'),
    ('site_supervisor', 'mod.leaves'),
    ('site_supervisor', 'mod.logs'),
    ('site_supervisor', 'mod.messages'),
    ('site_supervisor', 'mod.my-cases'),
    ('site_supervisor', 'mod.payslip'),
    ('site_supervisor', 'mod.reports'),
    ('site_supervisor', 'mod.schedule')
  ) as v(role, perm_key)
on conflict (role, perm_key) do nothing;
-- <<< role_perm_defaults:end

-- --------------------------------------------------------------------------
-- 10. 自我檢查
-- --------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from public.role_perm_defaults where role = 'owner' and perm_key = 'mod.bid') then
    raise exception 'owner / mod.bid 沒寫進去';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename like 'bid\_%') then
    raise exception 'bid_* 不應該有任何 RLS policy';
  end if;
end $$;
