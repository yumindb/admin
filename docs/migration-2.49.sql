-- ==========================================================================
-- Migration 2.49 — 財務系統第 1 步:Phil 的財務系統原樣接進來
-- ==========================================================================
-- 用途:
--   Phil 自己做的財務系統(純前端,資料原本存在瀏覽器或 Claude 的雲端文件庫)要搬進裕民系統。
--   第 1 步是「原樣接」:他的畫面與程式一個字不改,只把最底下存資料的那一層換成我們的。
--   這支是資料庫那一半:
--     1. finance_docs    — 他的每一筆資料(一個「文件」= 集合名稱 + 文件 id + 一包 JSON)
--     2. finance_write() — 唯一的寫入口:帶版本檢查,兩個人同時改同一筆時,後寫的人會被擋下來
--     3. finance_snapshot() — 讀全部,或讀「某個版本號之後」有變動的
--     4. finance_assets  — 附件(請款單、發票照片、合約 PDF)的登記簿
--     5. 兩個 private bucket:finance-assets(附件)、finance-app(Phil 的程式檔,依版本分資料夾)
--     6. role_perm_defaults 種子重寫:多一列 owner / mod.finance(核定人預設有財務系統)
--
-- 設計:
--   - 資料照他原本的形狀存(jsonb),不拆成欄位。這一步的目標是「先搬進來、能用、能備份、有權限」,
--     跟案件 / 廠商 / 出勤對接是第 2 步,到時再決定哪些要變成正式的表。
--   - 版本號是全表共用的一條流水號(finance_docs_version_seq),不是每筆各自從 1 起算:
--     同一個號碼同時是「這一筆的版本」與「全表的變更順序」,瀏覽器只要記得上次看到幾號,
--     就能問「之後有什麼變了」。
--   - finance_write() 一開始先拿一把全表的 advisory lock,所有寫入排隊。理由:流水號是在交易
--     裡面取的,如果兩筆寫入同時進行,號碼小的可能比較晚完成,剛好在中間來問變更的人就會漏掉它。
--     排隊之後「號碼順序 = 完成順序」。財務的寫入量很小(幾個人、每次一筆),排隊沒有感覺。
--   - 版本檢查(p_base):
--       文件不存在或已刪除 → p_base 要是 0(呼叫的人也認為它不存在)
--       文件存在            → p_base 要等於現在的版本號
--     不符合就什麼都不改,回 ok = false 加上現在的內容,讓瀏覽器更新畫面、請使用者再做一次。
--     他的程式有很多「整包讀出來、改一列、整包寫回去」的資料(舊資料的帳冊、主檔清單、發票期別、
--     每月工作表),沒有這一層的話兩個人同時改會互相蓋掉而沒有人知道。
--   - 刪除不是真的刪掉那一列,而是標成 deleted 並留著最後的內容:別的瀏覽器才知道「這筆沒了」,
--     誤刪也還救得回來(目前沒有畫面,要直接查資料庫)。
--   - 兩張表都開 RLS、**沒有任何 policy**、收回 anon / authenticated 的權限:只有伺服器
--     (service role)碰得到。誰能用由程式的 mod.finance 權限決定(/api/finance/* 每一支都先驗)。
--     兩個函式也只給 service_role 執行。
--   - **沒有掛 audit_trigger_fn()**:操作紀錄(audit_logs)所有辦公室助理都讀得到,掛了等於把
--     財務資料攤給沒開通的人;而且帳冊類的文件一包很大,每改一列就留一整包也很佔空間。
--     要不要留修改歷程、留多久,是上正式站之前要決定的事(見 docs/FINANCE.md)。
--   - bucket 沒有任何 storage policy:上傳走伺服器簽的一次性上傳網址,讀取走伺服器簽的短效網址。
--
-- 跑法:Supabase SQL Editor 貼上執行,或 MCP apply_migration。冪等。需先跑 2.48(role_perm_defaults)。
--
-- 執行狀態:測試站(ref kpvszdxejuhtvmuifhdd)2026-12-13 已套;**正式站不要跑**(財務系統目前只在測試站,
--   上正式站要 Evelyn 明確同意)。沒跑的環境:/finance 對有權限的人顯示「資料表還沒建立」,其他功能不受影響。
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. finance_docs:財務系統的文件
-- --------------------------------------------------------------------------
create sequence if not exists public.finance_docs_version_seq;
revoke all on sequence public.finance_docs_version_seq from public, anon, authenticated;

create table if not exists public.finance_docs (
  -- 集合:claims、pays、settings… (清單在 lib/finance/config.ts,這裡只驗格式)
  collection  text not null check (collection ~ '^[a-z][a-z0-9_]{0,31}$'),
  -- 文件 id:他的程式自己產生的(例 c1a2b3、115-12、k001),不含斜線與空白
  doc_id      text not null check (doc_id ~ '^[^/[:space:][:cntrl:]]{1,200}$'),
  data        jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  -- 全表共用的流水號:這一筆的版本,也是全表的變更順序
  version     bigint not null,
  -- true = 已刪除(留著最後的內容與版本號,別的瀏覽器才知道它沒了)
  deleted     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- 最後寫入的人;匯入腳本寫的是 null
  updated_by  uuid references public.profiles(id) on delete set null,
  primary key (collection, doc_id)
);

create unique index if not exists finance_docs_version_key on public.finance_docs (version);

comment on table public.finance_docs is
  '財務系統第 1 步(Phil 的財務系統原樣接進來)的資料:一列 = 他的一個文件(集合 + 文件 id + JSON)。寫入只走 finance_write()(帶版本檢查),只有 service role 碰得到;誰能用由程式的 mod.finance 權限決定。';

alter table public.finance_docs enable row level security;
revoke all on public.finance_docs from anon, authenticated;

-- --------------------------------------------------------------------------
-- 2. finance_write():唯一的寫入口(set / delete,帶版本檢查)
--    回傳 jsonb:{ ok, version, deleted, data }
--      ok = true  → 寫進去了,version 是新的版本號
--      ok = false → 版本對不上,什麼都沒改;version / deleted / data 是資料庫現在的樣子
-- --------------------------------------------------------------------------
create or replace function public.finance_write(
  p_collection text,
  p_doc_id     text,
  p_data       jsonb,
  p_base       bigint,
  p_delete     boolean,
  p_actor      uuid,
  p_force      boolean default false
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  cur  public.finance_docs%rowtype;
  base bigint := coalesce(p_base, 0);
  v    bigint;
begin
  if not coalesce(p_delete, false) then
    if p_data is null or jsonb_typeof(p_data) <> 'object' then
      raise exception '財務文件的內容必須是一個 JSON 物件' using errcode = '22023';
    end if;
    if octet_length(p_data::text) > 1500000 then
      raise exception '財務文件太大(上限約 1.5MB)' using errcode = '22023';
    end if;
  end if;

  -- 所有寫入排隊:版本號的順序 = 交易完成的順序(見檔頭說明)
  perform pg_advisory_xact_lock(pg_catalog.hashtext('public.finance_docs'));

  select * into cur
    from public.finance_docs d
   where d.collection = p_collection and d.doc_id = p_doc_id
     for update;

  if not found then
    if coalesce(p_delete, false) then
      -- 本來就不存在:刪除當作完成
      return jsonb_build_object('ok', true, 'version', 0, 'deleted', true, 'data', null);
    end if;
    if base <> 0 and not coalesce(p_force, false) then
      return jsonb_build_object('ok', false, 'version', 0, 'deleted', true, 'data', null);
    end if;
    v := nextval('public.finance_docs_version_seq');
    insert into public.finance_docs (collection, doc_id, data, version, deleted, updated_by)
    values (p_collection, p_doc_id, p_data, v, false, p_actor);
    return jsonb_build_object('ok', true, 'version', v, 'deleted', false, 'data', p_data);
  end if;

  if not coalesce(p_force, false) then
    if (cur.deleted and base <> 0) or (not cur.deleted and base <> cur.version) then
      return jsonb_build_object(
        'ok', false, 'version', cur.version, 'deleted', cur.deleted,
        'data', case when cur.deleted then null else cur.data end
      );
    end if;
  end if;

  if coalesce(p_delete, false) then
    if cur.deleted then
      return jsonb_build_object('ok', true, 'version', cur.version, 'deleted', true, 'data', null);
    end if;
    v := nextval('public.finance_docs_version_seq');
    -- 內容留著(誤刪救得回來),只標成已刪除
    update public.finance_docs d
       set deleted = true, version = v, updated_at = now(), updated_by = p_actor
     where d.collection = p_collection and d.doc_id = p_doc_id;
    return jsonb_build_object('ok', true, 'version', v, 'deleted', true, 'data', null);
  end if;

  v := nextval('public.finance_docs_version_seq');
  update public.finance_docs d
     set data = p_data, deleted = false, version = v, updated_at = now(), updated_by = p_actor
   where d.collection = p_collection and d.doc_id = p_doc_id;
  return jsonb_build_object('ok', true, 'version', v, 'deleted', false, 'data', p_data);
end;
$$;

revoke all on function public.finance_write(text, text, jsonb, bigint, boolean, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.finance_write(text, text, jsonb, bigint, boolean, uuid, boolean)
  to service_role;

-- --------------------------------------------------------------------------
-- 3. finance_snapshot():讀全部(p_since = 0),或讀某個版本號之後有變動的
--    回傳 jsonb:{ cursor, docs: [{ p: "集合/id", v: 版本, d: 內容 } | { p, v, x: true(已刪除) }] }
--    一次回一包 jsonb,不受 PostgREST 單次 1000 列的上限影響。
-- --------------------------------------------------------------------------
create or replace function public.finance_snapshot(p_since bigint default 0)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'cursor', coalesce((select max(d.version) from public.finance_docs d), 0),
    'docs', coalesce((
      select jsonb_agg(
               jsonb_build_object('p', d.collection || '/' || d.doc_id, 'v', d.version)
               || case when d.deleted then jsonb_build_object('x', true)
                       else jsonb_build_object('d', d.data) end
               order by d.collection, d.doc_id
             )
        from public.finance_docs d
       where d.version > coalesce(p_since, 0)
         -- 第一次讀全部時不用帶已刪除的
         and (coalesce(p_since, 0) > 0 or not d.deleted)
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.finance_snapshot(bigint) from public, anon, authenticated;
grant execute on function public.finance_snapshot(bigint) to service_role;

-- --------------------------------------------------------------------------
-- 4. finance_assets:附件登記簿(檔案本身在 finance-assets bucket)
-- --------------------------------------------------------------------------
create table if not exists public.finance_assets (
  -- 他的程式把這個 id 存在文件裡(att: [{ id, name, type }]),格式照他原本的:b + 英數
  id            text primary key check (id ~ '^b[a-z0-9]{8,40}$'),
  storage_path  text not null unique,
  content_type  text not null,
  size_bytes    bigint not null check (size_bytes > 0),
  uploaded_by   uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  -- 檔案真的傳上去、伺服器確認過之後才填;沒填的是傳到一半的
  committed_at  timestamptz,
  -- 使用者移除附件時填(檔案先留著,清理是之後的事)
  deleted_at    timestamptz
);

comment on table public.finance_assets is
  '財務系統附件的登記簿:id 對到 finance-assets bucket 裡的檔案。只有 service role 碰得到;瀏覽器經 /api/finance/file/<id>(驗過 mod.finance)換短效網址。';

alter table public.finance_assets enable row level security;
revoke all on public.finance_assets from anon, authenticated;

-- --------------------------------------------------------------------------
-- 5. bucket:都是 private、都沒有 storage policy(只有 service role 讀寫)
-- --------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'finance-assets', 'finance-assets', false, 20 * 1024 * 1024,
  array['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Phil 的程式檔(index.html / style.css / app.js / lib/*),一個版本一個資料夾。
-- 這些檔不進 repo(repo 是公開的),由 scripts/finance-upload-app.mjs 從交接包上傳。
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('finance-app', 'finance-app', false, 5 * 1024 * 1024, null)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- --------------------------------------------------------------------------
-- 6. role_perm_defaults 種子重寫(由 lib/modules.ts 產生;這次多一列 owner / mod.finance)
--    lib/__tests__/perms.test.ts 只比對「最新一支有種子的 migration」= 這一支。
-- --------------------------------------------------------------------------
-- >>> role_perm_defaults:begin
with seed (role, perm_key) as (
  values
    ('field_assistant', 'field-reports.create'),
    ('field_assistant', 'mod.account'),
    ('field_assistant', 'mod.attendance'),
    ('field_assistant', 'mod.field-reports'),
    ('field_assistant', 'mod.leaves'),
    ('field_assistant', 'mod.messages'),
    ('field_assistant', 'mod.my-cases'),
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
    ('site_supervisor', 'mod.reports'),
    ('site_supervisor', 'mod.schedule')
),
gone as (
  delete from public.role_perm_defaults d
   where not exists (
     select 1 from seed s where s.role::public.user_role = d.role and s.perm_key = d.perm_key
   )
)
insert into public.role_perm_defaults (role, perm_key)
select s.role::public.user_role, s.perm_key from seed s
on conflict (role, perm_key) do nothing;
-- <<< role_perm_defaults:end

notify pgrst, 'reload schema';

-- --------------------------------------------------------------------------
-- 自我檢查:任一不符就整筆 rollback
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  t text;
  r jsonb;
  v1 bigint;
  v2 bigint;
begin
  foreach t in array array['finance_docs', 'finance_assets'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '自我檢查失敗:% 沒有開 RLS', t;
    end if;
    select count(*) into n from pg_policies where schemaname = 'public' and tablename = t;
    if n <> 0 then
      raise exception '自我檢查失敗:% 不該有任何 policy,實際 % 條', t, n;
    end if;
    if has_table_privilege('authenticated', 'public.' || t, 'SELECT')
       or has_table_privilege('authenticated', 'public.' || t, 'INSERT')
       or has_table_privilege('authenticated', 'public.' || t, 'UPDATE')
       or has_table_privilege('authenticated', 'public.' || t, 'DELETE')
       or has_table_privilege('anon', 'public.' || t, 'SELECT')
       or has_table_privilege('anon', 'public.' || t, 'INSERT') then
      raise exception '自我檢查失敗:一般登入者 / 未登入者不該碰得到 %', t;
    end if;
    if not has_table_privilege('service_role', 'public.' || t, 'SELECT') then
      raise exception '自我檢查失敗:service_role 讀不到 %', t;
    end if;
  end loop;

  if has_function_privilege('authenticated', 'public.finance_write(text, text, jsonb, bigint, boolean, uuid, boolean)', 'EXECUTE')
     or has_function_privilege('anon', 'public.finance_write(text, text, jsonb, bigint, boolean, uuid, boolean)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.finance_snapshot(bigint)', 'EXECUTE')
     or has_function_privilege('anon', 'public.finance_snapshot(bigint)', 'EXECUTE') then
    raise exception '自我檢查失敗:finance_write / finance_snapshot 只能給 service_role 執行';
  end if;

  select count(*) into n from storage.buckets
   where id in ('finance-assets', 'finance-app') and public = false;
  if n <> 2 then
    raise exception '自我檢查失敗:finance-assets / finance-app 兩個 bucket 都要存在而且是 private';
  end if;

  -- 角色預設:財務系統只有核定人預設有
  if not exists (select 1 from public.role_perm_defaults where role = 'owner' and perm_key = 'mod.finance')
     or exists (select 1 from public.role_perm_defaults where perm_key = 'mod.finance' and role <> 'owner') then
    raise exception '自我檢查失敗:mod.finance 應該只有 owner 預設有';
  end if;
  if exists (select 1 from public.role_perm_defaults where perm_key = 'mod.system') then
    raise exception '自我檢查失敗:mod.system 不該出現在角色預設裡';
  end if;

  -- 版本檢查真的會擋(用一個測試集合實際走一遍,走完刪掉)
  delete from public.finance_docs where collection = 'zz_selftest';
  r := public.finance_write('zz_selftest', 'a', '{"n":1}'::jsonb, 0, false, null);
  if not (r ->> 'ok')::boolean then raise exception '自我檢查失敗:新增文件沒有成功'; end if;
  v1 := (r ->> 'version')::bigint;

  r := public.finance_write('zz_selftest', 'a', '{"n":2}'::jsonb, 0, false, null);
  if (r ->> 'ok')::boolean or (r ->> 'version')::bigint <> v1 or (r -> 'data' ->> 'n') <> '1' then
    raise exception '自我檢查失敗:以為文件不存在的人不該蓋得掉已經存在的文件';
  end if;

  r := public.finance_write('zz_selftest', 'a', '{"n":2}'::jsonb, v1, false, null);
  if not (r ->> 'ok')::boolean then raise exception '自我檢查失敗:版本正確的修改沒有成功'; end if;
  v2 := (r ->> 'version')::bigint;
  if v2 <= v1 then raise exception '自我檢查失敗:版本號沒有往上加'; end if;

  r := public.finance_write('zz_selftest', 'a', '{"n":3}'::jsonb, v1, false, null);
  if (r ->> 'ok')::boolean or (r -> 'data' ->> 'n') <> '2' then
    raise exception '自我檢查失敗:拿舊版本來改的人應該被擋下來,並拿到現在的內容';
  end if;

  r := public.finance_write('zz_selftest', 'a', null, v1, true, null);
  if (r ->> 'ok')::boolean then raise exception '自我檢查失敗:拿舊版本來刪的人應該被擋下來'; end if;

  r := public.finance_snapshot(v1);
  if jsonb_array_length(r -> 'docs') < 1 or (r ->> 'cursor')::bigint < v2 then
    raise exception '自我檢查失敗:讀不到某個版本號之後的變動';
  end if;

  r := public.finance_write('zz_selftest', 'a', null, v2, true, null);
  if not (r ->> 'ok')::boolean or not (r ->> 'deleted')::boolean then
    raise exception '自我檢查失敗:版本正確的刪除沒有成功';
  end if;
  if not exists (select 1 from public.finance_docs where collection = 'zz_selftest' and doc_id = 'a' and deleted) then
    raise exception '自我檢查失敗:刪除後應該留一列已刪除的標記';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(public.finance_snapshot(v2) -> 'docs') e
     where e ->> 'p' = 'zz_selftest/a' and (e ->> 'x')::boolean
  ) then
    raise exception '自我檢查失敗:別的瀏覽器應該讀得到「這筆被刪了」';
  end if;
  if exists (
    select 1 from jsonb_array_elements(public.finance_snapshot(0) -> 'docs') e
     where e ->> 'p' = 'zz_selftest/a'
  ) then
    raise exception '自我檢查失敗:讀全部時不該帶已刪除的文件';
  end if;

  r := public.finance_write('zz_selftest', 'a', '{"n":9}'::jsonb, v2, false, null);
  if (r ->> 'ok')::boolean then
    raise exception '自我檢查失敗:不知道文件已被刪除的人不該能直接寫回去';
  end if;
  r := public.finance_write('zz_selftest', 'a', '{"n":9}'::jsonb, 0, false, null);
  if not (r ->> 'ok')::boolean then
    raise exception '自我檢查失敗:已刪除的文件應該可以重新建立';
  end if;

  delete from public.finance_docs where collection = 'zz_selftest';
end $$;

-- 驗證(可自行執行):
--   select collection, count(*) filter (where not deleted) as docs, count(*) filter (where deleted) as deleted
--     from public.finance_docs group by collection order by collection;
--   select id, name, public, file_size_limit from storage.buckets where id like 'finance-%';
--   select role, perm_key from public.role_perm_defaults where perm_key = 'mod.finance';
