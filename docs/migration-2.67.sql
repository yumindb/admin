-- ============================================================================
-- Migration 2.67 — 職等核定、投保公司異動、遲到扣項、薪資總表的權限
--
-- 為什麼
--   日薪人員的職等要由協理提出、核定人核定,跟薪水分開記,而且每一次都要留得住。
--   一個人的勞健保會在兩家公司之間換,薪水由投保的那家付;以前只有一格「公司」,一改連以前的月份都跟著變。
--   年度薪資總表要給會計、協理看,但他們不一定有「薪資金額」的權限。
--
-- 做什麼
--   1. grade_changes:職等紀錄。提出 → 核定 / 退回,一人同時只有一案;不能刪、處理過的不能改。
--   2. insured_companies:誰從哪個月 1 日起保在哪一家;set_insured_company 第一次改時先記下原本那一家。
--   3. add_late_cut:月薪人員的遲到記成這個月的扣項,一人一個月一筆。
--   4. 新權限 payroll.totals「薪資總表與職等」:核定人預設有;登記成會計、協理的人自動開通,拿掉登記就收回。
--   5. staff_todo:人員管理的待辦數字(核定人:等核定的職等)。
--
-- 需先跑 2.57、2.62、2.63、2.66。先套這支、再上程式(只加不改)。重跑安全。
-- 還原:drop table grade_changes, insured_companies;drop function add_late_cut、set_insured_company、staff_todo、
--       sync_duty_pay_perm、resync_duty_pay_perm(連 trigger)、guard_grade_changes;刪 role_perm_defaults 與 user_perm_overrides 的 payroll.totals;
--       audit_logs 的 policy 用 2.66 那一版重建。
-- ============================================================================

-- --------------------------------------------------------------------------
-- 1. 職等紀錄
-- --------------------------------------------------------------------------
create table if not exists public.grade_changes (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.employees(id) on update cascade on delete restrict,
  -- 1–8 = T1–T8;還沒核定過 = null
  from_grade   smallint check (from_grade between 1 and 8),
  to_grade     smallint not null check (to_grade between 1 and 8),
  reason       text not null check (char_length(reason) between 1 and 100),
  status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  proposed_by  uuid references public.profiles(id) on delete set null,
  proposed_on  date not null,
  decided_by   uuid references public.profiles(id) on delete set null,
  decided_on   date,
  created_at   timestamptz not null default now(),
  constraint grade_changes_decided check ((status = 'pending') = (decided_on is null)),
  constraint grade_changes_moves check (from_grade is distinct from to_grade)
);
comment on table public.grade_changes is
  '日薪人員的職等:提出、核定、退回。現在的職等 = 最新一筆 approved。只有 service role 讀寫;不能刪。';
create unique index if not exists grade_changes_one_open_idx on public.grade_changes (employee_id) where status = 'pending';
create index if not exists grade_changes_employee_idx on public.grade_changes (employee_id, created_at desc);

create or replace function public.guard_grade_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception '職等紀錄不能刪' using errcode = 'YM010';
  end if;
  -- 員工換連到別的帳號(employee_id 跟著改)、經手人的帳號刪掉(變空白)都放行
  if (new.to_grade, new.from_grade, new.reason, new.proposed_on, new.created_at)
       is distinct from (old.to_grade, old.from_grade, old.reason, old.proposed_on, old.created_at)
     or (old.status <> 'pending' and (new.status, new.decided_on) is distinct from (old.status, old.decided_on)) then
    raise exception '職等紀錄不能改' using errcode = 'YM010';
  end if;
  return new;
end $$;
drop trigger if exists trg_grade_changes_guard on public.grade_changes;
create trigger trg_grade_changes_guard before update or delete on public.grade_changes
  for each row execute function public.guard_grade_changes();

-- --------------------------------------------------------------------------
-- 2. 投保公司
-- --------------------------------------------------------------------------
create table if not exists public.insured_companies (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.employees(id) on update cascade on delete cascade,
  from_on      date not null,
  company      text not null check (char_length(company) between 1 and 60),
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint insured_companies_once unique (employee_id, from_on)
);
comment on table public.insured_companies is
  '勞健保從哪一天起保在哪一家(薪水由那一家付)。沒有列 = employees.company。只有 service role 讀寫。';
do $$ begin
  create trigger trg_insured_companies_audit after update or delete on public.insured_companies
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

/* 從 p_from(每月 1 日)起改保在 p_company。第一次改:先把原本那一家記下來,之後查以前的月份才不會變 */
create or replace function public.set_insured_company(p_employee uuid, p_company text, p_from date, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  e record;
  v_now text;
begin
  if extract(day from p_from) <> 1 then
    raise exception '換投保公司都在每月 1 日，請選月份' using errcode = 'YM010';
  end if;
  select id, company, hired_on into e from public.employees where id = p_employee for update;
  if not found then
    raise exception '找不到這位員工，請重新整理' using errcode = 'YM010';
  end if;
  if exists (select 1 from public.pay_runs r where r.status = 'closed' and r.pay_month >= to_char(p_from, 'YYYY-MM')) then
    raise exception '% 月的薪水已經鎖定，請選還沒鎖定的月份', extract(month from p_from) using errcode = 'YM010';
  end if;
  select c.company into v_now from public.insured_companies c
   where c.employee_id = p_employee and c.from_on <= p_from order by c.from_on desc limit 1;
  if coalesce(v_now, e.company) = p_company then
    raise exception '那個月本來就保在這一家' using errcode = 'YM010';
  end if;
  if v_now is null and e.company is not null then
    insert into public.insured_companies (employee_id, from_on, company, created_by)
    values (p_employee, case when e.hired_on < p_from then e.hired_on else date '2000-01-01' end, e.company, p_actor);
  end if;
  insert into public.insured_companies (employee_id, from_on, company, created_by)
  values (p_employee, p_from, p_company, p_actor)
  on conflict (employee_id, from_on) do update set company = excluded.company, created_by = excluded.created_by;
end $$;

-- --------------------------------------------------------------------------
-- 3. 遲到扣項(金額由程式照規則算好;那個月鎖定了 guard_closed_pay_month 會擋)
-- --------------------------------------------------------------------------
create or replace function public.add_late_cut(p_employee uuid, p_month text, p_amount integer, p_note text, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item uuid := public.pay_item_named('遲到扣薪', 'deduct');
begin
  perform 1 from public.employees where id = p_employee for update;
  if exists (select 1 from public.pay_month_items i
              where i.user_id = p_employee and i.pay_month = p_month and i.item_id = v_item) then
    raise exception '這個月的遲到已經記過扣項了' using errcode = 'YM010';
  end if;
  insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by)
  values (p_employee, p_month, v_item, p_amount, p_note, p_actor);
end $$;

-- --------------------------------------------------------------------------
-- 4. 會計、協理自動看得到薪資總表與職等
--    登記在 employees.duties;沒有帳號、或工地主任的帳號不開。核定人單獨關掉的(deny)不會被蓋掉
-- --------------------------------------------------------------------------
create or replace function public.sync_duty_pay_perm()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note constant text := '擔任會計或協理';
begin
  delete from public.user_perm_overrides
   where user_id in (new.id, old.id) and perm_key = 'payroll.totals' and effect = 'grant' and note = v_note;
  if new.is_active and new.duties && array['accountant', 'deputy'] then
    insert into public.user_perm_overrides (user_id, perm_key, effect, granted_by, note)
    select p.id, 'payroll.totals', 'grant', auth.uid(), v_note
      from public.profiles p where p.id = new.id and p.role not in ('site_supervisor', 'owner')
    on conflict (user_id, perm_key) do nothing;
  end if;
  return null;
end $$;
drop trigger if exists trg_employees_duty_perm on public.employees;
create trigger trg_employees_duty_perm after insert or update of id, duties, is_active on public.employees
  for each row execute function public.sync_duty_pay_perm();

-- 帳號換了角色(例如改成工地主任)→ 照新的角色重算一次
create or replace function public.resync_duty_pay_perm()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.employees set duties = duties where id = new.id and cardinality(duties) > 0;
  return null;
end $$;
drop trigger if exists trg_profiles_duty_perm on public.profiles;
create trigger trg_profiles_duty_perm after update of role on public.profiles
  for each row when (old.role is distinct from new.role) execute function public.resync_duty_pay_perm();
-- 已經登記的人
update public.employees set duties = duties where cardinality(duties) > 0;

-- --------------------------------------------------------------------------
-- 5. 待辦數字、權限
-- --------------------------------------------------------------------------
create or replace function public.staff_todo(p_uid uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('grades',
    case when exists (select 1 from public.profiles p where p.id = p_uid and p.is_active and p.role = 'owner')
      then (select count(*) from public.grade_changes g join public.employees e on e.id = g.employee_id and e.is_active
             where g.status = 'pending')
      else 0 end);
$$;

-- 遲到的規則換成新的(舊的是「寬限 10 分、按分鐘或固定金額扣」,從來沒有用到)
update public.app_settings
   set value = jsonb_build_object('enabled', true, 'free_times', 3, 'free_each', 5, 'grace_minutes', coalesce(value -> 'grace_minutes', '10'))
 where key = 'payroll.late' and value ? 'mode';

alter table public.grade_changes enable row level security;
alter table public.insured_companies enable row level security;
revoke all on public.grade_changes, public.insured_companies from anon, authenticated;

-- 操作紀錄:帶金額的表要有「薪資金額」才看得到(2.66 那一版,多 grade_changes 與 payroll.grades)
drop policy if exists audit_logs_select_staff_owner on public.audit_logs;
create policy audit_logs_select_staff_owner on public.audit_logs
  for select to authenticated
  using ((select public.has_perm((select auth.uid()), 'reports.manage'))
    and (
      table_name not in ('employee_pay_profiles', 'employee_pay_items', 'pay_month_items',
                         'employee_insurance', 'pay_slips', 'report_bonus_rules', 'hr_requests', 'leavings',
                         'employee_certs', 'grade_changes')
      or public.has_payroll_access()
    )
    and (
      table_name <> 'app_settings'
      or coalesce(before_values ->> 'key', '') not in
         ('payroll.requests', 'payroll.training', 'payroll.leave_pay_ratios', 'payroll.leave_limits', 'payroll.grades')
      or public.has_payroll_access()
    ));

do $$
declare f text;
begin
  foreach f in array array[
    'public.guard_grade_changes()',
    'public.set_insured_company(uuid, text, date, uuid)',
    'public.add_late_cut(uuid, text, integer, text, uuid)',
    'public.sync_duty_pay_perm()',
    'public.resync_duty_pay_perm()',
    'public.staff_todo(uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- --------------------------------------------------------------------------
-- 6. 角色預設(由 lib/modules.ts 的 rolePermPairs() 產生;測試會比對這一段;只補不刪)
-- --------------------------------------------------------------------------
-- >>> role_perm_defaults:begin
insert into public.role_perm_defaults (role, perm_key)
select v.role::public.user_role, v.perm_key from (values
  ('field_assistant', 'field-reports.create'),
  ('field_assistant', 'mod.account'),
  ('field_assistant', 'mod.attendance'),
  ('field_assistant', 'mod.certs'),
  ('field_assistant', 'mod.field-reports'),
  ('field_assistant', 'mod.leaves'),
  ('field_assistant', 'mod.me'),
  ('field_assistant', 'mod.messages'),
  ('field_assistant', 'mod.my-cases'),
  ('field_assistant', 'mod.overtime'),
  ('field_assistant', 'mod.payslip'),
  ('field_assistant', 'mod.requests'),
  ('office_staff', 'approvals.history'),
  ('office_staff', 'cases.manage'),
  ('office_staff', 'leaves.all'),
  ('office_staff', 'mod.account'),
  ('office_staff', 'mod.accounts'),
  ('office_staff', 'mod.approvals'),
  ('office_staff', 'mod.attendance'),
  ('office_staff', 'mod.cases'),
  ('office_staff', 'mod.certs'),
  ('office_staff', 'mod.dashboard'),
  ('office_staff', 'mod.field-reports'),
  ('office_staff', 'mod.leaves'),
  ('office_staff', 'mod.leaving'),
  ('office_staff', 'mod.logs'),
  ('office_staff', 'mod.me'),
  ('office_staff', 'mod.messages'),
  ('office_staff', 'mod.overtime'),
  ('office_staff', 'mod.payroll'),
  ('office_staff', 'mod.payroll-attendance'),
  ('office_staff', 'mod.payslip'),
  ('office_staff', 'mod.reports'),
  ('office_staff', 'mod.requests'),
  ('office_staff', 'mod.schedule'),
  ('office_staff', 'mod.staff'),
  ('office_staff', 'overtime.all'),
  ('office_staff', 'reports.manage'),
  ('office_staff', 'schedule.edit'),
  ('owner', 'approvals.history'),
  ('owner', 'cases.manage'),
  ('owner', 'field-reports.create'),
  ('owner', 'leaves.all'),
  ('owner', 'logs.write'),
  ('owner', 'mod.account'),
  ('owner', 'mod.accounts'),
  ('owner', 'mod.admin'),
  ('owner', 'mod.approvals'),
  ('owner', 'mod.ask'),
  ('owner', 'mod.bid'),
  ('owner', 'mod.cases'),
  ('owner', 'mod.certs'),
  ('owner', 'mod.dashboard'),
  ('owner', 'mod.field-reports'),
  ('owner', 'mod.finance'),
  ('owner', 'mod.leaves'),
  ('owner', 'mod.leaving'),
  ('owner', 'mod.logs'),
  ('owner', 'mod.messages'),
  ('owner', 'mod.overtime'),
  ('owner', 'mod.payroll'),
  ('owner', 'mod.payroll-attendance'),
  ('owner', 'mod.reports'),
  ('owner', 'mod.requests'),
  ('owner', 'mod.roadmap'),
  ('owner', 'mod.schedule'),
  ('owner', 'mod.staff'),
  ('owner', 'overtime.all'),
  ('owner', 'payroll.money'),
  ('owner', 'payroll.totals'),
  ('owner', 'reports.manage'),
  ('owner', 'roadmap.rank'),
  ('owner', 'schedule.edit'),
  ('reviewer', 'approvals.history'),
  ('reviewer', 'mod.account'),
  ('reviewer', 'mod.approvals'),
  ('reviewer', 'mod.cases'),
  ('reviewer', 'mod.certs'),
  ('reviewer', 'mod.leaves'),
  ('reviewer', 'mod.leaving'),
  ('reviewer', 'mod.logs'),
  ('reviewer', 'mod.messages'),
  ('reviewer', 'mod.overtime'),
  ('reviewer', 'mod.requests'),
  ('site_supervisor', 'approvals.history'),
  ('site_supervisor', 'field-reports.create'),
  ('site_supervisor', 'logs.write'),
  ('site_supervisor', 'mod.account'),
  ('site_supervisor', 'mod.attendance'),
  ('site_supervisor', 'mod.cases'),
  ('site_supervisor', 'mod.certs'),
  ('site_supervisor', 'mod.field-reports'),
  ('site_supervisor', 'mod.leaves'),
  ('site_supervisor', 'mod.logs'),
  ('site_supervisor', 'mod.me'),
  ('site_supervisor', 'mod.messages'),
  ('site_supervisor', 'mod.my-cases'),
  ('site_supervisor', 'mod.overtime'),
  ('site_supervisor', 'mod.payslip'),
  ('site_supervisor', 'mod.reports'),
  ('site_supervisor', 'mod.requests'),
  ('site_supervisor', 'mod.schedule')
) as v(role, perm_key)
on conflict (role, perm_key) do nothing;
-- <<< role_perm_defaults:end

notify pgrst, 'reload schema';

-- --------------------------------------------------------------------------
-- 自我檢查:任一不符就整筆 rollback。實際走一遍再全部撤掉
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  v_owner uuid;
  v_office uuid;
  v_id uuid;
  v_text text;
begin
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename in ('grade_changes', 'insured_companies');
  if n <> 0 then raise exception '職等與投保公司的表不該有讀取 policy,現在 % 條', n; end if;

  select p.id into v_owner from public.profiles p where p.role = 'owner' and p.is_active limit 1;
  select e.id into v_office from public.employees e
    join public.profiles p on p.id = e.id and p.is_active and p.role = 'office_staff'
   where e.is_active and cardinality(e.duties) = 0
     and not exists (select 1 from public.user_perm_overrides o where o.user_id = e.id and o.perm_key = 'payroll.totals')
   limit 1;
  if v_owner is null or v_office is null then
    raise notice '帳號不夠,略過實際演練';
    return;
  end if;

  begin
    -- 職等:一人一案、處理過不能改、不能刪
    n := (public.staff_todo(v_owner) ->> 'grades')::int;
    insert into public.grade_changes (employee_id, to_grade, reason, proposed_by, proposed_on)
    values (v_office, 2, '自我檢查', v_owner, '1999-01-04') returning id into v_id;
    if (public.staff_todo(v_owner) ->> 'grades')::int <> n + 1 or (public.staff_todo(v_office) ->> 'grades')::int <> 0 then
      raise exception '等核定的數字不對';
    end if;
    begin
      insert into public.grade_changes (employee_id, to_grade, reason, proposed_on) values (v_office, 3, 'x', '1999-01-04');
      raise exception '同一個人可以有兩案' using errcode = 'YM099';
    exception when unique_violation then null; end;
    update public.grade_changes set status = 'approved', decided_by = v_owner, decided_on = '1999-01-05' where id = v_id;
    begin
      update public.grade_changes set status = 'rejected' where id = v_id;
      raise exception '核定過的還能改' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    begin
      delete from public.grade_changes where id = v_id;
      raise exception '職等紀錄刪得掉' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;

    -- 投保公司:第一次改會留下原本那一家
    update public.employees set company = '甲', hired_on = '1998-03-02' where id = v_office;
    begin
      perform public.set_insured_company(v_office, '乙', '2998-02-02', v_owner);
      raise exception '不是 1 日也能改' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.set_insured_company(v_office, '乙', '2998-02-01', v_owner);
    perform public.set_insured_company(v_office, '丙', '2998-02-01', v_owner);
    select string_agg(from_on::text || company, ',' order by from_on) into v_text
      from public.insured_companies where employee_id = v_office;
    if v_text <> '1998-03-02甲,2998-02-01丙' then raise exception '投保公司紀錄不對:%', v_text; end if;

    -- 遲到:一個月一筆
    perform public.add_late_cut(v_office, '1999-02', 43, '自我檢查', v_owner);
    begin
      perform public.add_late_cut(v_office, '1999-02', 43, '自我檢查', v_owner);
      raise exception '同一個月可以記兩次遲到' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;

    -- 登記成會計 → 看得到總表;拿掉就收回
    update public.employees set duties = '{accountant}' where id = v_office;
    if not public.has_perm(v_office, 'payroll.totals') then raise exception '會計沒有拿到薪資總表的權限'; end if;
    update public.profiles set role = 'site_supervisor' where id = v_office;
    if public.has_perm(v_office, 'payroll.totals') then raise exception '工地主任的帳號還有薪資總表的權限'; end if;
    update public.profiles set role = 'office_staff' where id = v_office;
    update public.employees set duties = '{}' where id = v_office;
    if public.has_perm(v_office, 'payroll.totals') then raise exception '拿掉會計之後權限還在'; end if;

    -- 登入者:讀不到、呼叫不到
    perform set_config('request.jwt.claims', json_build_object('sub', v_office, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      perform 1 from public.grade_changes;
      raise exception '登入者讀得到職等紀錄' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    begin
      perform public.add_late_cut(v_office, '1999-03', 1, '', v_owner);
      raise exception '登入者可以直接記扣項' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    reset role;

    raise exception 'rollback' using errcode = 'YM000';
  exception when sqlstate 'YM000' then
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;
end $$;
