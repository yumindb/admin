-- ============================================================================
-- Migration 2.70 — 日薪人員每個月自己排班、雙方同意才改班
--
-- 為什麼
--   業主定的規則:日薪人員自己排哪幾天上班,主管確認才算數;確認後要改,一方提出、另一方同意才會改。
--   沒排班的日子不用請假、也沒有日薪,所以「誰同意過什麼」要有紀錄。
--
-- 做什麼
--   1. shift_plans:一人一個月一張。sent(等主管)→ confirmed(雙方確認);主管退回 = draft,本人改好再送。
--      確認時把 from_date 起的班寫進 schedule_entries;之後「那天有沒有排班」一律看 schedule_entries。
--   2. shift_changes:確認過的月份要改哪一天。side = 誰提出的(employee 本人、company 公司),另一邊決定。
--   3. decide_shift_plan / decide_shift_change:決定與改班表同一筆交易。
--   4. day_check_todo:導覽列「出工核對」的數字加上等確認的班表、等同意的改班。
--   5. 加減項目錄停用「代墊費用」:代墊款不進薪水,走請款(舊月份照算;有人設成每月固定就先不動)。
--
--   設定不用資料庫改:payroll.day_off 多一個 self_plan(lib/payroll/settings.ts,預設開)。
--
-- 需先跑 2.41、2.42、2.68。先套這支、再上程式(只加不改)。重跑安全。
-- 還原:drop table shift_changes, shift_plans;drop function decide_shift_plan、decide_shift_change、put_on_schedule;
--       day_check_todo 用 2.68 那一版重建。
-- ============================================================================

-- --------------------------------------------------------------------------
-- 1. 每個月的班表
-- --------------------------------------------------------------------------
create table if not exists public.shift_plans (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.employees(id) on update cascade on delete cascade,
  month       text not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  -- 從哪一天開始排(月中才送的,前面已經過去的日子不算)
  from_date   date not null,
  -- 送出時要上班的日子;確認後以 schedule_entries 為準
  days        date[] not null default '{}' check (cardinality(days) <= 31),
  -- 本人勾過同意上班的國定假日
  holiday_ok  date[] not null default '{}' check (holiday_ok <@ days),
  status      text not null default 'sent' check (status in ('draft', 'sent', 'confirmed')),
  sent_at     timestamptz not null default now(),
  decided_by  uuid references public.profiles(id) on delete set null,
  decided_at  timestamptz,
  -- 退回的原因
  note        text check (char_length(note) <= 200),
  created_at  timestamptz not null default now(),
  constraint shift_plans_once unique (user_id, month),
  constraint shift_plans_decided check (status <> 'confirmed' or decided_at is not null)
);
comment on table public.shift_plans is
  '日薪人員每個月自己排的班。主管確認才寫進 schedule_entries。只有 service role 讀寫。';
create index if not exists shift_plans_open_idx on public.shift_plans (month) where status = 'sent';

-- --------------------------------------------------------------------------
-- 2. 改班
-- --------------------------------------------------------------------------
create table if not exists public.shift_changes (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.employees(id) on update cascade on delete cascade,
  work_date     date not null,
  -- true = 改成上班;false = 改成不上班
  to_work       boolean not null,
  side          text not null check (side in ('employee', 'company')),
  reason        text not null check (char_length(reason) between 2 and 100),
  status        text not null default 'pending' check (status in ('pending', 'done', 'declined', 'cancelled')),
  asked_by      uuid references public.profiles(id) on delete set null,
  asked_at      timestamptz not null default now(),
  decided_by    uuid references public.profiles(id) on delete set null,
  decided_at    timestamptz,
  decided_note  text check (char_length(decided_note) <= 200),
  constraint shift_changes_decided check ((status = 'pending') = (decided_at is null))
);
comment on table public.shift_changes is
  '確認過的班表要改哪一天。一方提出、另一方同意才改 schedule_entries。只有 service role 讀寫。';
create index if not exists shift_changes_user_idx on public.shift_changes (user_id, work_date desc);
create unique index if not exists shift_changes_one_open on public.shift_changes (user_id, work_date) where status = 'pending';

alter table public.shift_plans enable row level security;
alter table public.shift_changes enable row level security;
revoke all on public.shift_plans, public.shift_changes from anon, authenticated;

do $$ begin
  create trigger trg_shift_plans_audit after update or delete on public.shift_plans
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;
do $$ begin
  create trigger trg_shift_changes_audit after update or delete on public.shift_changes
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

-- --------------------------------------------------------------------------
-- 3. 寫進班表
-- --------------------------------------------------------------------------
/* 那天還沒有班就排一個:用這個人最近排過的班別,沒有就用第一個班別。案件不帶,排班的人再填 */
create or replace function public.put_on_schedule(p_user uuid, p_dates date[], p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_template uuid;
begin
  select s.shift_template_id into v_template
    from public.schedule_entries s
    join public.shift_templates t on t.id = s.shift_template_id and t.is_active
   where s.user_id = p_user
   order by s.work_date desc limit 1;
  if v_template is null then
    select t.id into v_template from public.shift_templates t where t.is_active order by t.sort_order, t.created_at limit 1;
  end if;
  if v_template is null then
    raise exception '還沒有可以用的班別，請先到「班別範本」建一個' using errcode = 'YM010';
  end if;
  insert into public.schedule_entries (user_id, work_date, shift_template_id, created_by)
  select p_user, d, v_template, p_actor
    from unnest(p_dates) as d
   where not exists (select 1 from public.schedule_entries s where s.user_id = p_user and s.work_date = d);
  -- 標過排休、後來決定要上班的
  delete from public.day_off_requests o where o.user_id = p_user and o.off_date = any (p_dates);
end $$;

create or replace function public.decide_shift_plan(p_id uuid, p_actor uuid, p_ok boolean, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.shift_plans%rowtype;
  v_last date;
begin
  select * into r from public.shift_plans where id = p_id for update;
  if not found or r.status <> 'sent' then
    raise exception '這張班表已經處理過了，請重新整理' using errcode = 'YM010';
  end if;
  if r.user_id = p_actor then raise exception '自己的班表要請別人確認' using errcode = 'YM010'; end if;
  if not p_ok then
    if char_length(btrim(coalesce(p_note, ''))) < 2 then
      raise exception '退回要寫原因' using errcode = 'YM010';
    end if;
    update public.shift_plans
       set status = 'draft', decided_by = p_actor, decided_at = now(), note = btrim(p_note)
     where id = p_id;
    return;
  end if;
  v_last := ((r.month || '-01')::date + interval '1 month')::date - 1;
  if v_last < (now() at time zone 'Asia/Taipei')::date then
    raise exception '那個月已經過了，不能再確認' using errcode = 'YM010';
  end if;
  delete from public.schedule_entries s
   where s.user_id = r.user_id and s.work_date between r.from_date and v_last and not (s.work_date = any (r.days));
  perform public.put_on_schedule(r.user_id, r.days, p_actor);
  update public.shift_plans
     set status = 'confirmed', decided_by = p_actor, decided_at = now(), note = null
   where id = p_id;
end $$;

create or replace function public.decide_shift_change(p_id uuid, p_actor uuid, p_ok boolean, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.shift_changes%rowtype;
begin
  select * into r from public.shift_changes where id = p_id for update;
  if not found or r.status <> 'pending' then
    raise exception '這個改班已經處理過了，請重新整理' using errcode = 'YM010';
  end if;
  -- 提出的那一邊不能自己同意
  if (r.side = 'employee') = (p_actor = r.user_id) then
    raise exception '要等對方同意' using errcode = 'YM010';
  end if;
  if p_ok then
    if r.work_date < (now() at time zone 'Asia/Taipei')::date then
      raise exception '那天已經過了，不能再改班' using errcode = 'YM010';
    end if;
    if r.to_work then
      perform public.put_on_schedule(r.user_id, array[r.work_date], p_actor);
    else
      delete from public.schedule_entries s where s.user_id = r.user_id and s.work_date = r.work_date;
    end if;
  end if;
  update public.shift_changes
     set status = case when p_ok then 'done' else 'declined' end,
         decided_by = p_actor, decided_at = now(), decided_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_id;
end $$;

-- --------------------------------------------------------------------------
-- 4. 導覽列「出工核對」的數字(2.68 那一版+班表、改班)
-- --------------------------------------------------------------------------
create or replace function public.day_check_todo(p_uid uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with can as (select public.has_perm(p_uid, 'mod.day-check') as ok),
  rules as (
    select greatest(
             (now() at time zone 'Asia/Taipei')::date - 14,
             coalesce((select (value ->> 'start_month') || '-01' from public.app_settings where key = 'payroll.new_pay'), '2027-01-01')::date
           ) as since,
           coalesce((select value -> 'excluded' from public.app_settings where key = 'payroll.roster'), '[]'::jsonb) as skip,
           (now() at time zone 'Asia/Taipei')::date as today
  ),
  days as (
    select distinct v.user_id, (v.created_at at time zone 'Asia/Taipei')::date as d
      from public.attendance_events v, rules
     where (select ok from can) and v.event_type = 'clock_out'
       and v.created_at >= (rules.since::timestamp at time zone 'Asia/Taipei')
  ),
  people as (
    select u.user_id from (select distinct user_id from days) u
      join public.employees e on e.id = u.user_id and e.role::text not in ('owner', 'reviewer')
     cross join rules
     where not rules.skip ? u.user_id::text and p_uid = any (public.day_checkers(u.user_id))
  )
  select jsonb_build_object(
    'requests', (select count(*) from public.punch_requests q
                  where (select ok from can) and q.status = 'pending' and p_uid = any (public.day_checkers(q.user_id))),
    'days', (select count(*) from days join people using (user_id)
              where not exists (select 1 from public.attendance_days a where a.user_id = days.user_id and a.work_date = days.d)
                and public.closed_month_in(days.d, days.d) is null),
    'plans', (select count(*) from public.shift_plans s join public.employees e on e.id = s.user_id and e.is_active, rules
               where (select ok from can) and s.status = 'sent' and s.month >= to_char(rules.today, 'YYYY-MM')
                 and p_uid = any (public.day_checkers(s.user_id))),
    'changes', (select count(*) from public.shift_changes c join public.employees e on e.id = c.user_id and e.is_active, rules
                 where (select ok from can) and c.status = 'pending' and c.side = 'employee' and c.work_date >= rules.today
                   and p_uid = any (public.day_checkers(c.user_id))));
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.put_on_schedule(uuid, date[], uuid)',
    'public.decide_shift_plan(uuid, uuid, boolean, text)',
    'public.decide_shift_change(uuid, uuid, boolean, text)',
    'public.day_check_todo(uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

update public.pay_items i set is_active = false
 where i.name = '代墊費用' and i.is_active
   and not exists (select 1 from public.employee_pay_items e where e.item_id = i.id);

notify pgrst, 'reload schema';

-- --------------------------------------------------------------------------
-- 自我檢查:任一不符就整筆 rollback。後半段實際走一遍,再全部撤掉
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  v_sup uuid;
  v_field uuid;
  v_plan uuid;
  v_change uuid;
  v_first date := (date_trunc('month', now() at time zone 'Asia/Taipei') + interval '1 month')::date;
begin
  select count(*) into n from pg_policies where schemaname = 'public' and tablename in ('shift_plans', 'shift_changes');
  if n <> 0 then raise exception '班表與改班不該有讀取 policy,現在 % 條', n; end if;

  select p.id into v_sup from public.profiles p join public.employees e on e.id = p.id and e.is_active
   where p.role = 'site_supervisor' and p.is_active limit 1;
  select e.id into v_field from public.employees e join public.profiles p on p.id = e.id and p.is_active
   where e.is_active and e.role::text = 'field_assistant' and p.role = 'field_assistant' limit 1;
  if v_sup is null or v_field is null or not exists (select 1 from public.shift_templates where is_active) then
    raise notice '帳號或班別不夠,略過實際演練';
    return;
  end if;

  begin
    update public.employees set supervisor_id = v_sup where id = v_field;
    delete from public.shift_changes where user_id = v_field;
    delete from public.shift_plans where user_id = v_field;
    delete from public.schedule_entries where user_id = v_field;
    -- 辦公室先排了一天,本人沒有排進去 → 確認後要拿掉
    perform public.put_on_schedule(v_field, array[v_first + 5], v_sup);
    n := (public.day_check_todo(v_sup) ->> 'plans')::int;
    insert into public.shift_plans (user_id, month, from_date, days, holiday_ok)
    values (v_field, to_char(v_first, 'YYYY-MM'), v_first, array[v_first, v_first + 1, v_first + 2], array[v_first + 1])
    returning id into v_plan;
    if (public.day_check_todo(v_sup) ->> 'plans')::int <> n + 1 then raise exception '主管看不到等確認的班表'; end if;
    begin
      perform public.decide_shift_plan(v_plan, v_field, true, null);
      raise exception '自己可以確認自己的班表' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    begin
      perform public.decide_shift_plan(v_plan, v_sup, false, ' ');
      raise exception '沒寫原因也退得回去' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.decide_shift_plan(v_plan, v_sup, true, null);
    select count(*) into n from public.schedule_entries where user_id = v_field;
    if n <> 3 then raise exception '確認後班表應該有 3 天,現在 %', n; end if;
    begin
      perform public.decide_shift_plan(v_plan, v_sup, true, null);
      raise exception '同一張可以確認兩次' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;

    -- 本人提出:本人不能同意,主管同意才改
    insert into public.shift_changes (user_id, work_date, to_work, side, reason, asked_by)
    values (v_field, v_first, false, 'employee', '家裡有事', v_field) returning id into v_change;
    begin
      insert into public.shift_changes (user_id, work_date, to_work, side, reason) values (v_field, v_first, false, 'company', '重複');
      raise exception '同一天可以有兩個等同意的改班' using errcode = 'YM099';
    exception when unique_violation then null; end;
    begin
      perform public.decide_shift_change(v_change, v_field, true, null);
      raise exception '本人可以同意自己提的改班' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.decide_shift_change(v_change, v_sup, true, null);
    if exists (select 1 from public.schedule_entries where user_id = v_field and work_date = v_first) then raise exception '同意後那天還在班表上'; end if;
    -- 公司提出:主管不能同意,本人同意才改;不同意就不動
    insert into public.shift_changes (user_id, work_date, to_work, side, reason, asked_by)
    values (v_field, v_first + 3, true, 'company', '趕工', v_sup) returning id into v_change;
    begin
      perform public.decide_shift_change(v_change, v_sup, true, null);
      raise exception '公司可以同意自己提的改班' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.decide_shift_change(v_change, v_field, false, null);
    if exists (select 1 from public.schedule_entries where user_id = v_field and work_date = v_first + 3) then raise exception '不同意也改了班表'; end if;

    -- 登入者讀不到、呼叫不到
    perform set_config('request.jwt.claims', json_build_object('sub', v_field, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      perform 1 from public.shift_plans;
      raise exception '登入者讀得到班表申請' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    begin
      perform public.decide_shift_change(v_change, v_field, true, null);
      raise exception '登入者可以直接改班' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    reset role;
    raise exception 'rollback' using errcode = 'YM000';
  exception when sqlstate 'YM000' then
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;
end $$;
