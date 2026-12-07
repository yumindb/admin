-- ==========================================================================
-- Migration 2.47 — 使用足跡:被擋住的訊息(blocked_messages)+ 問題回報(feedback_reports)
-- ==========================================================================
-- 為什麼:
--   2026-12 Phil 與員工要開始在測試站試用。Evelyn 不在公司裡,需要事後看得出
--   「誰怎麼試的、試到哪裡、卡在哪裡」。既有的系統監控(2.39)記了每次開頁面 / 按鈕操作,
--   但少三樣:
--     1. 使用者被「正常的訊息」擋住時沒有紀錄 — 畫面跳出的紅色 / 黃色提示(toast),
--        以及操作送出後回來是「沒成功」(server action 回 { ok: false, error })。
--        這些不是程式錯誤,卻是最準的「卡住」訊號。
--     2. 沒有「一個人」的視角(只有全站彙總)。
--     3. 試用的人沒辦法在系統裡直接跟 Evelyn 說哪裡有問題。
--
--   blocked_messages   使用者看到的擋住訊息,一則一列。**只記系統顯示給他的文字**,
--                      不記他在表單裡打了什麼。不放進 error_logs — 這類訊息量大又是預期中的,
--                      混在一起會把真正的錯誤淹掉。
--   feedback_reports   測試站右側「回報問題」送出的內容(類型 + 一段文字),
--                      自動帶當時的頁面、角色、裝置、畫面大小,可以對回那個人的足跡。
--
-- 寫入方式(程式在 lib/monitor/):
--   - blocked_messages:瀏覽器用 sendBeacon 送到 /api/monitor/blocked(每人 10 分鐘最多 60 則)
--   - feedback_reports:server action submitFeedbackAction(只有連到測試站資料庫時才開)
--   兩張表都只有 service role 能讀寫(RLS 開、不開任何 policy),
--   管理頁(/system/timeline、/system/feedback)先過 requireSystemAdmin 再用 service client。
--
-- 量體估算:~25 位使用者,擋住訊息每天幾十則,保留 90 天;問題回報保留 1 年。
--   清理掛在既有的夜間排程(lib/retention.ts)。
--
-- 跑法:Supabase SQL Editor 整份貼上執行。冪等,可重跑。需先跑 2.39。
--   沒跑之前程式照常運作:擋住訊息靜默略過、足跡頁只顯示頁面與操作、
--   問題回報頁顯示「資料表還沒建立」。
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. blocked_messages
-- --------------------------------------------------------------------------
create table if not exists public.blocked_messages (
  id           bigint generated always as identity primary key,
  occurred_at  timestamptz not null default now(),
  user_id      uuid references public.profiles(id) on delete set null,
  role         text,
  -- toast  = 畫面上跳出的錯誤 / 警告提示
  -- action = 按鈕操作送出後,伺服器回「沒成功」(可能同時也跳了提示 → shown = true)
  kind         text not null check (kind in ('toast', 'action')),
  level        text not null default 'error' check (level in ('error', 'warning')),
  -- 這則訊息有沒有以提示的形式跳在畫面上(action 才可能是 false:訊息顯示在表單裡或沒顯示)
  shown        boolean not null default true,
  fingerprint  text not null,          -- 同一種訊息分組(正規化訊息的 hash,不含頁面)
  message      text not null,
  route        text,                   -- 正規化後的路由,例 /logs/[id]/edit
  path         text,                   -- 實際路徑(不含 query)
  action_name  text,                   -- kind = action:server action 的 export 名稱(解不出來就空著,用 request_id 對)
  request_id   uuid,                   -- kind = action:對應 request_logs.request_id
  device       text
);

create index if not exists blocked_messages_time_idx
  on public.blocked_messages (occurred_at desc);
create index if not exists blocked_messages_user_time_idx
  on public.blocked_messages (user_id, occurred_at desc);
create index if not exists blocked_messages_fingerprint_idx
  on public.blocked_messages (fingerprint, occurred_at desc);

comment on table public.blocked_messages is
  '使用者被擋住時看到的訊息(錯誤 / 警告提示、操作回「沒成功」)。只記系統顯示的文字,不記使用者輸入。只有 service role 能讀寫。';

alter table public.blocked_messages enable row level security;
revoke all on public.blocked_messages from anon, authenticated;

-- --------------------------------------------------------------------------
-- 2. feedback_reports
-- --------------------------------------------------------------------------
create table if not exists public.feedback_reports (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  user_id      uuid references public.profiles(id) on delete set null,
  role         text,
  -- stuck 卡住了 / confused 看不懂 / wrong_data 資料不對 / idea 想建議
  kind         text not null check (kind in ('stuck', 'confused', 'wrong_data', 'idea')),
  message      text not null check (char_length(message) between 1 and 2000),
  route        text,
  path         text,
  user_agent   text,
  device       text,
  viewport     text,                   -- 畫面大小,例 390x844
  -- new 新 / seen 已看 / done 已處理(系統管理者在 /system/feedback 改)
  status       text not null default 'new' check (status in ('new', 'seen', 'done')),
  status_at    timestamptz,
  status_by    uuid references public.profiles(id) on delete set null
);

create index if not exists feedback_reports_time_idx
  on public.feedback_reports (created_at desc);
create index if not exists feedback_reports_user_time_idx
  on public.feedback_reports (user_id, created_at desc);

comment on table public.feedback_reports is
  '測試站「回報問題」:類型 + 一段文字,自動帶頁面、角色、裝置、畫面大小。沒有截圖、沒有附檔。只有 service role 能讀寫。';

alter table public.feedback_reports enable row level security;
revoke all on public.feedback_reports from anon, authenticated;

-- --------------------------------------------------------------------------
-- 3. 彙總 function(足跡頁用;PostgREST 單次最多回 1000 筆,彙總一定要在 DB 做)
--    全部 SECURITY INVOKER、只給 service_role 執行
-- --------------------------------------------------------------------------

-- 這段期間有動靜的人:最後出現時間、各類次數、最後停在哪一頁
create or replace function public.monitor_people_activity(p_since timestamptz)
returns table (
  user_id       uuid,
  first_at      timestamptz,
  last_at       timestamptz,
  views         bigint,
  actions       bigint,
  errors        bigint,
  blocks        bigint,
  feedback      bigint,
  feedback_new  bigint,
  last_route    text,
  last_device   text
)
language sql
stable
set search_path = ''
as $$
  with req as (
    select
      r.user_id,
      min(r.occurred_at) as first_at,
      max(r.occurred_at) as last_at,
      count(*) filter (where r.kind <> 'action') as views,
      count(*) filter (where r.kind = 'action') as actions,
      (array_agg(r.route order by r.occurred_at desc))[1] as last_route,
      (array_agg(r.device order by r.occurred_at desc))[1] as last_device
    from public.request_logs r
    where r.occurred_at >= p_since and r.user_id is not null
    group by r.user_id
  ),
  err as (
    select e.user_id, min(e.occurred_at) as first_at, max(e.occurred_at) as last_at, count(*) as errors
    from public.error_logs e
    where e.occurred_at >= p_since and e.user_id is not null and e.level = 'error'
    group by e.user_id
  ),
  blk as (
    select b.user_id, min(b.occurred_at) as first_at, max(b.occurred_at) as last_at, count(*) as blocks
    from public.blocked_messages b
    where b.occurred_at >= p_since and b.user_id is not null
    group by b.user_id
  ),
  fb as (
    select
      f.user_id,
      min(f.created_at) as first_at,
      max(f.created_at) as last_at,
      count(*) as feedback,
      count(*) filter (where f.status = 'new') as feedback_new
    from public.feedback_reports f
    where f.created_at >= p_since and f.user_id is not null
    group by f.user_id
  ),
  ids as (
    select req.user_id from req
    union select err.user_id from err
    union select blk.user_id from blk
    union select fb.user_id from fb
  )
  select
    ids.user_id,
    least(req.first_at, err.first_at, blk.first_at, fb.first_at) as first_at,
    greatest(req.last_at, err.last_at, blk.last_at, fb.last_at) as last_at,
    coalesce(req.views, 0) as views,
    coalesce(req.actions, 0) as actions,
    coalesce(err.errors, 0) as errors,
    coalesce(blk.blocks, 0) as blocks,
    coalesce(fb.feedback, 0) as feedback,
    coalesce(fb.feedback_new, 0) as feedback_new,
    req.last_route,
    req.last_device
  from ids
  left join req on req.user_id = ids.user_id
  left join err on err.user_id = ids.user_id
  left join blk on blk.user_id = ids.user_id
  left join fb on fb.user_id = ids.user_id
$$;

-- 一個人每天(台北日期)的次數 — 足跡頁選日期用
create or replace function public.monitor_user_days(p_user uuid, p_since timestamptz)
returns table (
  day       date,
  views     bigint,
  actions   bigint,
  errors    bigint,
  blocks    bigint,
  feedback  bigint
)
language sql
stable
set search_path = ''
as $$
  select
    x.day,
    count(*) filter (where x.what = 'view') as views,
    count(*) filter (where x.what = 'action') as actions,
    count(*) filter (where x.what = 'error') as errors,
    count(*) filter (where x.what = 'block') as blocks,
    count(*) filter (where x.what = 'feedback') as feedback
  from (
    select (r.occurred_at at time zone 'Asia/Taipei')::date as day,
           case when r.kind = 'action' then 'action' else 'view' end as what
    from public.request_logs r
    where r.user_id = p_user and r.occurred_at >= p_since
    union all
    select (e.occurred_at at time zone 'Asia/Taipei')::date, 'error'
    from public.error_logs e
    where e.user_id = p_user and e.occurred_at >= p_since and e.level = 'error'
    union all
    select (b.occurred_at at time zone 'Asia/Taipei')::date, 'block'
    from public.blocked_messages b
    where b.user_id = p_user and b.occurred_at >= p_since
    union all
    select (f.created_at at time zone 'Asia/Taipei')::date, 'feedback'
    from public.feedback_reports f
    where f.user_id = p_user and f.created_at >= p_since
  ) x
  group by x.day
  order by x.day desc
$$;

-- 最常出現的擋住訊息(同一種訊息歸一組)
create or replace function public.monitor_block_groups(p_since timestamptz)
returns table (
  fingerprint  text,
  message      text,
  level        text,
  route        text,
  action_name  text,
  occurrences  bigint,
  users        bigint,
  last_at      timestamptz
)
language sql
stable
set search_path = ''
as $$
  select
    b.fingerprint,
    (array_agg(b.message order by b.occurred_at desc))[1] as message,
    (array_agg(b.level order by b.occurred_at desc))[1] as level,
    mode() within group (order by b.route) as route,
    mode() within group (order by b.action_name) as action_name,
    count(*) as occurrences,
    count(distinct b.user_id) as users,
    max(b.occurred_at) as last_at
  from public.blocked_messages b
  where b.occurred_at >= p_since
  group by b.fingerprint
  order by count(*) desc, max(b.occurred_at) desc
  limit 50
$$;

revoke execute on function public.monitor_people_activity(timestamptz) from public, anon, authenticated;
revoke execute on function public.monitor_user_days(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.monitor_block_groups(timestamptz) from public, anon, authenticated;
grant execute on function public.monitor_people_activity(timestamptz) to service_role;
grant execute on function public.monitor_user_days(uuid, timestamptz) to service_role;
grant execute on function public.monitor_block_groups(timestamptz) to service_role;

notify pgrst, 'reload schema';

-- --------------------------------------------------------------------------
-- 自我檢查:任一不符就整筆 rollback
-- --------------------------------------------------------------------------
do $$
declare
  t text;
  n int;
begin
  foreach t in array array['blocked_messages', 'feedback_reports'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '自我檢查失敗:% 沒有開 RLS', t;
    end if;
    select count(*) into n from pg_policies where schemaname = 'public' and tablename = t;
    if n <> 0 then
      raise exception '自我檢查失敗:% 不該有任何 policy(只給 service role),實際 % 條', t, n;
    end if;
    if has_table_privilege('authenticated', 'public.' || t, 'SELECT')
       or has_table_privilege('authenticated', 'public.' || t, 'INSERT')
       or has_table_privilege('anon', 'public.' || t, 'SELECT')
       or has_table_privilege('anon', 'public.' || t, 'INSERT') then
      raise exception '自我檢查失敗:一般登入者 / 未登入者不該能直接讀寫 %', t;
    end if;
    if not has_table_privilege('service_role', 'public.' || t, 'INSERT') then
      raise exception '自我檢查失敗:service_role 應該能寫 %', t;
    end if;
  end loop;

  if has_function_privilege('authenticated', 'public.monitor_people_activity(timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.monitor_people_activity(timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.monitor_user_days(uuid, timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.monitor_user_days(uuid, timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.monitor_block_groups(timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.monitor_block_groups(timestamptz)', 'execute') then
    raise exception '自我檢查失敗:一般登入者不該能呼叫足跡彙總';
  end if;
  if not has_function_privilege('service_role', 'public.monitor_people_activity(timestamptz)', 'execute') then
    raise exception '自我檢查失敗:service_role 應該能執行 monitor_people_activity';
  end if;

  if to_regclass('public.request_logs') is null or to_regclass('public.error_logs') is null then
    raise exception '自我檢查失敗:request_logs / error_logs 不存在 — 要先跑 migration-2.39';
  end if;
end $$;

-- 驗證(可自行執行):
--   select * from public.monitor_people_activity(now() - interval '7 days');
--   select * from public.monitor_block_groups(now() - interval '7 days');
--   select relname, relrowsecurity from pg_class where relname in ('blocked_messages', 'feedback_reports');
