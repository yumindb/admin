-- ==========================================================================
-- Migration 2.46 — 月結(D3):結算快照、鎖定、薪資類操作紀錄收緊
-- ==========================================================================
-- 用途:
--   月結 = 把一個薪資月份的出勤(attendance_days)、薪制(employee_pay_profiles)、
--   加減項(employee_pay_items / pay_month_items)、勞健保(employee_insurance)算成每人一張薪資單。
--   結算前畫面上是即時試算;按「確認鎖定」後把當下的結果存成快照,之後調薪、改固定項目、
--   改費率都不會動到已經結算的月份。
--
--   pay_runs    一個薪資月份一列:closed(已鎖定)/ reopened(重新開啟,等待再結一次)。
--               沒有列 = 還沒結算過。**不放金額**(辦公室助理要讀得到「這個月鎖了沒」)。
--   pay_slips   鎖定時每人一列:各項金額 + detail(jsonb,整張薪資單的明細與算式)。
--               重新開啟時整批刪掉(舊值留在 audit_logs),再結一次重新產生。
--
-- 鎖定的效果(DB 層,不只靠畫面擋):
--   - attendance_days、pay_month_items 屬於已鎖定月份的列不能新增 / 修改 / 刪除。
--     要改 → 先在月結頁「重新開啟」。
--   - 每月固定項目、勞健保、薪制不擋:它們改了只影響還沒結算的月份(已結的看快照)。
--
-- 寫入:
--   結算 / 重新開啟各是一支 security definer function(只給 service_role 執行),
--   把「改 pay_runs + 換掉 pay_slips」包在同一個 transaction;server action 先 requirePayrollAccess()。
--
-- 順便補的洞(2026-12-02 發現):
--   薪資金額表都掛了 audit trigger,修改前後的值會寫進 audit_logs;
--   但 audit_logs 的讀取 policy 是「所有 office_staff / owner」→ 沒有薪資權限的助理
--   可以在「操作紀錄」頁看到金額。這支把薪資類的紀錄收緊成只有 has_payroll_access() 讀得到。
--
-- 另外種入 `payroll.day_pay`(出勤計薪的加班公式:÷ 1.33 × 1.67,照裕民現行做法)。
--
-- 跑法:Supabase SQL Editor 貼上執行。冪等。需先跑 2.44、2.45。
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. pay_runs
-- --------------------------------------------------------------------------
create table if not exists public.pay_runs (
  id           uuid primary key default gen_random_uuid(),
  -- 薪資月份 YYYY-MM(10 月的薪水 = '2026-10')
  pay_month    text not null check (pay_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  status       text not null default 'closed' check (status in ('closed', 'reopened')),
  closed_at    timestamptz,
  closed_by    uuid references public.profiles(id) on delete set null,
  reopened_at  timestamptz,
  reopened_by  uuid references public.profiles(id) on delete set null,
  -- 結算當下的計算規則(加班公式、勞健保費率)— 之後回頭查「當時怎麼算的」
  rules        jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint pay_runs_month_key unique (pay_month)
);

comment on table public.pay_runs is
  '月結:一個薪資月份一列。closed = 已鎖定;reopened = 重新開啟待再結。沒有列 = 沒結算過。不放金額(金額在 pay_slips)。';

do $$ begin
  create trigger trg_pay_runs_updated_at before update on public.pay_runs
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;

do $$ begin
  create trigger trg_pay_runs_audit
    after update or delete on public.pay_runs
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

alter table public.pay_runs enable row level security;

drop policy if exists pay_runs_read on public.pay_runs;
create policy pay_runs_read on public.pay_runs
  for select to authenticated
  using (public.current_user_role() in ('office_staff', 'owner'));
-- 只有狀態與時間,沒有金額;點名的助理(沒有薪資權限)要看得到「這個月鎖了」

-- --------------------------------------------------------------------------
-- 2. pay_slips
-- --------------------------------------------------------------------------
create table if not exists public.pay_slips (
  id               uuid primary key default gen_random_uuid(),
  run_id           uuid not null references public.pay_runs(id) on delete cascade,
  pay_month        text not null check (pay_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  -- 帳號被刪掉薪資單也要留著(姓名另存一份)
  user_id          uuid references public.profiles(id) on delete set null,
  employee_name    text not null,
  employment_type  text not null check (employment_type in ('monthly', 'daily')),
  work_days        numeric(4,1) not null default 0,
  ot_hours         numeric(5,1) not null default 0,
  base_pay         integer not null default 0,
  ot_pay           integer not null default 0,
  add_total        integer not null default 0,
  deduct_total     integer not null default 0,
  insurance_total  integer not null default 0,
  net_pay          integer not null,
  -- 整張薪資單:日薪 × 天數的算式、每一筆加減項、勞健保拆項(lib/payroll/month-close.ts 的 Slip)
  detail           jsonb not null,
  created_at       timestamptz not null default now(),
  constraint pay_slips_one_per_user unique (run_id, user_id)
);

comment on table public.pay_slips is
  '月結快照:鎖定時每人一列。detail 是整張薪資單(算式與明細)。重新開啟月份時整批刪除,舊值留在 audit_logs。';

create index if not exists pay_slips_month_idx on public.pay_slips(pay_month);
create index if not exists pay_slips_user_idx on public.pay_slips(user_id, pay_month);

do $$ begin
  create trigger trg_pay_slips_audit
    after update or delete on public.pay_slips
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

alter table public.pay_slips enable row level security;

drop policy if exists pay_slips_read on public.pay_slips;
create policy pay_slips_read on public.pay_slips
  for select to authenticated using (public.has_payroll_access());
-- 員工看自己的薪資單是 D4 的事,那時再加一條「本人 + 已鎖定」的 policy

-- --------------------------------------------------------------------------
-- 3. 已鎖定月份的守門
-- --------------------------------------------------------------------------
create or replace function public.is_pay_month_closed(p_month text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.pay_runs where pay_month = p_month and status = 'closed'
  )
$$;
revoke execute on function public.is_pay_month_closed(text) from public, anon;
grant execute on function public.is_pay_month_closed(text) to authenticated, service_role;

create or replace function public.guard_closed_pay_month()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  m_old text;
  m_new text;
begin
  if tg_table_name = 'attendance_days' then
    if tg_op <> 'INSERT' then m_old := to_char(old.work_date, 'YYYY-MM'); end if;
    if tg_op <> 'DELETE' then m_new := to_char(new.work_date, 'YYYY-MM'); end if;
  else
    if tg_op <> 'INSERT' then m_old := old.pay_month; end if;
    if tg_op <> 'DELETE' then m_new := new.pay_month; end if;
  end if;

  -- 帳號整個被刪(FK cascade)時放行:那時 profiles 的列已經不在了
  if tg_op = 'DELETE' and not exists (select 1 from public.profiles where id = old.user_id) then
    return old;
  end if;

  if exists (
    select 1 from public.pay_runs
     where status = 'closed' and pay_month in (m_old, m_new)
  ) then
    raise exception '這個月的薪資已經結算鎖定,要修改請先到月結頁重新開啟'
      using errcode = 'YM001';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke execute on function public.guard_closed_pay_month() from public, anon, authenticated;

do $$ begin
  create trigger trg_attendance_days_closed_guard
    before insert or update or delete on public.attendance_days
    for each row execute function public.guard_closed_pay_month();
exception when duplicate_object then null; end $$;

do $$ begin
  create trigger trg_pay_month_items_closed_guard
    before insert or update or delete on public.pay_month_items
    for each row execute function public.guard_closed_pay_month();
exception when duplicate_object then null; end $$;

-- --------------------------------------------------------------------------
-- 4. 結算 / 重新開啟(各自一個 transaction;只給 service_role)
-- --------------------------------------------------------------------------
create or replace function public.close_pay_month(
  p_month text,
  p_actor uuid,
  p_rules jsonb,
  p_slips jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run uuid;
begin
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception '月份格式錯誤';
  end if;
  if p_slips is null or jsonb_typeof(p_slips) <> 'array' or jsonb_array_length(p_slips) = 0 then
    raise exception '沒有可以結算的薪資單';
  end if;

  -- 同一個月份同時按兩次:排隊,後到的看到 closed 就退
  perform pg_advisory_xact_lock(hashtext('pay_run:' || p_month));

  if exists (select 1 from public.pay_runs where pay_month = p_month and status = 'closed') then
    raise exception '這個月已經結算鎖定了' using errcode = 'YM002';
  end if;

  insert into public.pay_runs (pay_month, status, closed_at, closed_by, rules)
  values (p_month, 'closed', now(), p_actor, coalesce(p_rules, '{}'::jsonb))
  on conflict (pay_month) do update
    set status = 'closed',
        closed_at = now(),
        closed_by = excluded.closed_by,
        rules = excluded.rules
  returning id into v_run;

  delete from public.pay_slips where run_id = v_run;

  insert into public.pay_slips (
    run_id, pay_month, user_id, employee_name, employment_type,
    work_days, ot_hours, base_pay, ot_pay, add_total, deduct_total, insurance_total, net_pay, detail
  )
  select
    v_run,
    p_month,
    (s->>'user_id')::uuid,
    s->>'name',
    s->>'employment_type',
    coalesce((s->>'days')::numeric, 0),
    coalesce((s->>'ot_hours')::numeric, 0),
    coalesce((s->>'base_pay')::integer, 0),
    coalesce((s->>'ot_pay')::integer, 0),
    coalesce((s->>'add_total')::integer, 0),
    coalesce((s->>'deduct_total')::integer, 0),
    coalesce((s->'insurance'->>'total')::integer, 0),
    (s->>'net_pay')::integer,
    s
  from jsonb_array_elements(p_slips) as s;

  return v_run;
end $$;
revoke execute on function public.close_pay_month(text, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.close_pay_month(text, uuid, jsonb, jsonb) to service_role;

create or replace function public.reopen_pay_month(p_month text, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run uuid;
begin
  perform pg_advisory_xact_lock(hashtext('pay_run:' || p_month));

  update public.pay_runs
     set status = 'reopened', reopened_at = now(), reopened_by = p_actor
   where pay_month = p_month and status = 'closed'
  returning id into v_run;

  if v_run is null then
    raise exception '這個月目前沒有鎖定' using errcode = 'YM003';
  end if;

  delete from public.pay_slips where run_id = v_run;
  return v_run;
end $$;
revoke execute on function public.reopen_pay_month(text, uuid) from public, anon, authenticated;
grant execute on function public.reopen_pay_month(text, uuid) to service_role;

-- --------------------------------------------------------------------------
-- 5. 操作紀錄:薪資類的列只有有薪資權限的人讀得到
--    (原 policy 來自 migration-2.19:所有啟用中的 office_staff / owner)
-- --------------------------------------------------------------------------
drop policy if exists audit_logs_select_staff_owner on public.audit_logs;
create policy audit_logs_select_staff_owner on public.audit_logs
  for select
  to authenticated
  using (
    exists (
      select 1 from public.profiles
      where id = auth.uid()
        and role in ('office_staff', 'owner')
        and is_active = true
    )
    and (
      table_name not in (
        'employee_pay_profiles', 'employee_pay_items', 'pay_month_items', 'employee_insurance', 'pay_slips'
      )
      or public.has_payroll_access()
    )
  );

-- --------------------------------------------------------------------------
-- 6. 出勤計薪的加班公式(app_settings)。結構以 lib/payroll/settings.ts 的 DayPaySchema 為準
-- --------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  ('payroll.day_pay',
   '{"ot_divisor": 1.33, "ot_multiplier": 1.67}',
   '出勤計薪的加班費:無條件進位(日薪 ÷ 每日工時 ÷ ot_divisor × ot_multiplier × 加班小時)。照裕民現行做法(÷ 1.33 × 1.67),待跟老闆娘確認')
on conflict (key) do nothing;

notify pgrst, 'reload schema';

-- --------------------------------------------------------------------------
-- 自我檢查:任一不符就整筆 rollback
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  t text;
begin
  foreach t in array array['pay_runs', 'pay_slips'] loop
    select count(*) into n from pg_policies where schemaname = 'public' and tablename = t;
    if n <> 1 then
      raise exception '自我檢查失敗:% 應只有 1 條 policy(read),實際 %', t, n;
    end if;
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '自我檢查失敗:% 沒有開 RLS', t;
    end if;
    if not exists (select 1 from pg_trigger where tgname = 'trg_' || t || '_audit') then
      raise exception '自我檢查失敗:trg_%_audit 不存在', t;
    end if;
  end loop;

  foreach t in array array['trg_attendance_days_closed_guard', 'trg_pay_month_items_closed_guard'] loop
    if not exists (select 1 from pg_trigger where tgname = t) then
      raise exception '自我檢查失敗:% 不存在', t;
    end if;
  end loop;

  if has_function_privilege('authenticated', 'public.close_pay_month(text, uuid, jsonb, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.close_pay_month(text, uuid, jsonb, jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.reopen_pay_month(text, uuid)', 'execute')
     or has_function_privilege('anon', 'public.reopen_pay_month(text, uuid)', 'execute') then
    raise exception '自我檢查失敗:結算 / 重新開啟不該讓一般登入者直接執行';
  end if;
  if not has_function_privilege('service_role', 'public.close_pay_month(text, uuid, jsonb, jsonb)', 'execute') then
    raise exception '自我檢查失敗:service_role 應該能執行 close_pay_month';
  end if;

  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = 'audit_logs' and cmd = 'SELECT';
  if n <> 1 then
    raise exception '自我檢查失敗:audit_logs 應只有 1 條 SELECT policy,實際 %', n;
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'audit_logs'
       and policyname = 'audit_logs_select_staff_owner'
       and qual like '%has_payroll_access%'
  ) then
    raise exception '自我檢查失敗:audit_logs 的讀取 policy 沒有擋薪資類紀錄';
  end if;

  if not exists (select 1 from public.app_settings where key = 'payroll.day_pay') then
    raise exception '自我檢查失敗:payroll.day_pay 設定不存在';
  end if;
end $$;

-- 驗證(可自行執行):
--   select pay_month, status, closed_at, reopened_at from public.pay_runs order by pay_month desc;
--   select tgname, tgrelid::regclass from pg_trigger where tgname like '%closed_guard';
--   select policyname, qual from pg_policies where tablename = 'audit_logs';
