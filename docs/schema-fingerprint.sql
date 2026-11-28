-- ==========================================================================
-- 結構指紋 — 比對「測試站」跟「正式站」的資料庫結構是不是一樣
-- ==========================================================================
-- 唯讀,不改任何東西。兩邊各跑一次(Supabase SQL Editor 或 MCP execute_sql),
-- 比對每一類的筆數 n 與雜湊 h:全部相同 = 結構一致。
--
-- 哪一類不同,就把最後一行換成
--   select k, d from x where cat = '那一類' order by k;
-- 兩邊各跑一次找出差在哪一個物件。
--
-- 比的東西:欄位(型別 / 可否為空 / 預設值)、RLS policy(含 storage)、函式(內容雜湊 /
-- security definer / search_path)、trigger、索引、constraint、enum、RLS 開關、bucket 設定、
-- 函式與資料表的權限、app_settings 有哪些 key(不比值 — 值是各站自己的設定)。
-- 不比:資料內容、欄位順序、函式裡的註解與空白(只比去掉註解空白後的內容)、
--       Supabase 平台角色 supabase_auth_admin 的權限(各專案建立時間不同,平台給的不一樣,跟程式無關)。
--
-- 已知、可以忽略的差異(2026-11-28 第一次比對):
--   - 正式站多一張 `_backup_migration_2_32`(migration-2.32 清資料時留的備份)→ column / rls / table_acl 各多一點
--   - 正式站多一個函式 `rls_auto_enable()`(Supabase 後台「新資料表自動開 RLS」的功能,不是我們的 migration)
--   - `profiles.role` 的預設值:正式站 office_staff、測試站 field_assistant(schema.sql 後來改過,正式站沒跟到;
--     實際建帳號都由 handle_new_user 明確指定角色,這個預設值用不到)
--
-- 測試站通常會比正式站「多」還沒上線的 migration — 那是預期中的差異,
-- 用下面 pending 那一行把那幾張表排除再比(沒有就留空字串)。
-- ==========================================================================

with pending as (
  -- 還沒套到正式站的 migration 新增的資料表,用 | 隔開;沒有就寫 ''
  select ''::text as tables
), x as (
  select 'column' cat, c.table_name || '.' || c.column_name k,
         concat_ws('|', c.data_type, c.udt_name, c.is_nullable, coalesce(c.column_default,''), coalesce(c.character_maximum_length::text,''), coalesce(c.numeric_precision::text,''), coalesce(c.numeric_scale::text,'')) d
  from information_schema.columns c where c.table_schema='public'
  union all
  select 'policy', schemaname||'.'||tablename||'.'||policyname, concat_ws('|', permissive, array_to_string(roles,','), cmd, coalesce(qual,''), coalesce(with_check,''))
  from pg_policies where schemaname in ('public','storage')
  union all
  select 'function', p.proname||'('||pg_get_function_identity_arguments(p.oid)||')', concat_ws('|', md5(regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '\s+', '', 'g')), p.prosecdef::text, coalesce(array_to_string(p.proconfig,','),''), pg_get_function_result(p.oid), p.provolatile::text)
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
  union all
  select 'trigger', c.relname||'.'||t.tgname, pg_get_triggerdef(t.oid)
  from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
  where not t.tgisinternal and (n.nspname='public' or (n.nspname in ('auth','storage') and pg_get_triggerdef(t.oid) like '%public.%'))
  union all
  select 'index', tablename||'.'||indexname, indexdef from pg_indexes where schemaname='public'
  union all
  select 'constraint', c.relname||'.'||con.conname, pg_get_constraintdef(con.oid)
  from pg_constraint con join pg_class c on c.oid=con.conrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'
  union all
  select 'enum', t.typname, string_agg(e.enumlabel, ',' order by e.enumsortorder) from pg_type t join pg_enum e on e.enumtypid=t.oid join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' group by t.typname
  union all
  select 'rls', c.relname, c.relrowsecurity::text||c.relforcerowsecurity::text from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'
  union all
  select 'bucket', id, concat_ws('|', public::text, coalesce(file_size_limit::text,''), coalesce(array_to_string(allowed_mime_types,','),'')) from storage.buckets
  union all
  select 'fn_acl', p.proname||'('||pg_get_function_identity_arguments(p.oid)||')', coalesce((select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a where a::text not like 'supabase_auth_admin=%'), 'default') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
  union all
  select 'table_acl', c.relname, coalesce((select string_agg(a::text, ',' order by a::text) from unnest(c.relacl) a where a::text not like 'supabase_auth_admin=%'), 'default') from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','v')
  union all
  select 'setting_key', key, '' from public.app_settings
), y as (
  select x.* from x, pending
  where pending.tables = '' or x.k !~ ('(^|\.)(' || pending.tables || ')(\.|$)')
)
select cat, count(*) n, md5(string_agg(k||'='||d, E'\n' order by k)) h from y group by cat order by cat;
