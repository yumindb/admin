-- ==========================================================================
-- Migration 2.54 — 員工名冊(employees):人事跟登入帳號分開
-- ==========================================================================
-- 為什麼:以前「員工」就是「帳號」,沒開帳號的人不能點名、排班、算薪水。
--   改成兩份名單:profiles = 登入帳號(系統 → 帳號管理),employees = 員工(人事 → 人員管理)。
--   員工不一定要有帳號;帳號也不一定是員工。
--
-- 連結規則(只有這一條):**employees.id = profiles.id 就是同一個人**。
--   出勤、班表、薪制、加減項、勞健保、薪資單的 user_id 改指到 employees(id),欄位名稱不變。
--   現有的人 id 都一樣,所以資料不用搬,「本人只看得到自己的」那些 RLS 也照舊。
--   沒帳號的員工有自己的 id;之後連到帳號時,relink_employee() 把 id 換成帳號的 id,
--   名下的紀錄靠 ON UPDATE CASCADE 一起跟過去(日誌的上工名單、點名名單設定也一起換)。
--
-- 影響:
--   - 停用帳號不再等於離職;離職看 employees.is_active。
--   - 刪掉帳號不會再連帶刪掉出勤與薪資(以前是 cascade)。
--   - 姓名、電話兩邊改一邊就好(trigger 同步);角色與職務各自獨立,不同步。
--
-- 跑法:Supabase SQL Editor 貼上執行,或 MCP apply_migration。冪等。需先跑 2.41、2.46、2.48、2.53。
-- **要先跑這支再部署程式**:沒有 employees 表,人員管理、點名、排班、薪資的名單會是空的。
-- 還原:七個外鍵改回 profiles(id)(名下有資料的員工都要先有帳號)、guard_closed_pay_month() 換回 2.46 的版本、
--       刪掉兩個同步 trigger、relink_employee()、employees、role_perm_defaults 的 mod.accounts。
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. 員工名冊
-- --------------------------------------------------------------------------
create table if not exists public.employees (
  id          uuid primary key default gen_random_uuid(),
  full_name   text not null check (char_length(btrim(full_name)) between 1 and 60),
  role        public.user_role not null default 'field_assistant',
  company     text,
  phone       text check (phone is null or char_length(phone) <= 40),
  hired_on    date,
  left_on     date,
  note        text check (note is null or char_length(note) <= 500),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint employees_dates_ok check (hired_on is null or left_on is null or left_on >= hired_on)
);

comment on table public.employees is
  '員工名冊(人事)。id 跟 profiles.id 一樣 = 這個人有登入帳號;沒有對應的 profiles = 沒帳號。離職 is_active = false,不刪。';
comment on column public.employees.role is
  '職務(現場人員 / 工地主任 / 辦公室…),決定點名表排在哪一組。跟帳號的角色(profiles.role,決定權限)各自獨立。';

do $$ begin
  create trigger trg_employees_updated_at before update on public.employees
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;

do $$ begin
  create trigger trg_employees_audit
    after update or delete on public.employees
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

alter table public.employees enable row level security;
revoke all on public.employees from anon;
revoke insert, update, delete, truncate on public.employees from authenticated;

-- 有電話與到職日,只給辦公室與核定人;其他頁面要名字的走伺服器(lib/employees.ts)
drop policy if exists employees_read on public.employees;
create policy employees_read on public.employees
  for select to authenticated
  using ((select public.current_user_role()) in ('office_staff', 'owner'));

-- --------------------------------------------------------------------------
-- 2. 從現有帳號帶入:啟用中的現場人員 / 工地主任 / 辦公室助理,加上任何有出勤、班表、薪資資料的人
-- --------------------------------------------------------------------------
insert into public.employees (id, full_name, role, company, phone, is_active, created_at)
select p.id, coalesce(nullif(btrim(p.full_name), ''), '未命名'), p.role, p.company, p.phone,
       coalesce(p.is_active, true), p.created_at
  from public.profiles p
 where not exists (select 1 from public.employees)  -- 只帶一次:重跑時不把刻意沒加入員工的帳號又加回來
   and ((p.role in ('field_assistant', 'site_supervisor', 'office_staff') and coalesce(p.is_active, true))
    or p.id in (
      select user_id from public.attendance_days where user_id is not null
      union select user_id from public.employee_insurance where user_id is not null
      union select user_id from public.employee_pay_items where user_id is not null
      union select user_id from public.employee_pay_profiles where user_id is not null
      union select user_id from public.pay_month_items where user_id is not null
      union select user_id from public.schedule_entries where user_id is not null
      union select user_id from public.pay_slips where user_id is not null
    ))
on conflict (id) do nothing;

-- --------------------------------------------------------------------------
-- 3. 出勤、班表、薪資改指到員工
-- --------------------------------------------------------------------------
alter table public.attendance_days drop constraint if exists attendance_days_user_id_fkey;
alter table public.attendance_days add constraint attendance_days_user_id_fkey
  foreign key (user_id) references public.employees(id) on update cascade on delete cascade;
alter table public.employee_insurance drop constraint if exists employee_insurance_user_id_fkey;
alter table public.employee_insurance add constraint employee_insurance_user_id_fkey
  foreign key (user_id) references public.employees(id) on update cascade on delete cascade;
alter table public.employee_pay_items drop constraint if exists employee_pay_items_user_id_fkey;
alter table public.employee_pay_items add constraint employee_pay_items_user_id_fkey
  foreign key (user_id) references public.employees(id) on update cascade on delete cascade;
alter table public.employee_pay_profiles drop constraint if exists employee_pay_profiles_user_id_fkey;
alter table public.employee_pay_profiles add constraint employee_pay_profiles_user_id_fkey
  foreign key (user_id) references public.employees(id) on update cascade on delete cascade;
alter table public.pay_month_items drop constraint if exists pay_month_items_user_id_fkey;
alter table public.pay_month_items add constraint pay_month_items_user_id_fkey
  foreign key (user_id) references public.employees(id) on update cascade on delete cascade;
alter table public.schedule_entries drop constraint if exists schedule_entries_user_id_fkey;
alter table public.schedule_entries add constraint schedule_entries_user_id_fkey
  foreign key (user_id) references public.employees(id) on update cascade on delete cascade;
alter table public.pay_slips drop constraint if exists pay_slips_user_id_fkey;
alter table public.pay_slips add constraint pay_slips_user_id_fkey
  foreign key (user_id) references public.employees(id) on update cascade on delete set null;

-- --------------------------------------------------------------------------
-- 4. 已鎖定月份的守門:只改兩件事(其餘照 2.46)
--    (a) 刪除放行看 employees(以前看 profiles)
--    (b) 員工連到帳號時換 id 要放行 — 只有 user_id 變、而且舊的員工 id 已經不在,才算
-- --------------------------------------------------------------------------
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

  if tg_op = 'DELETE' and not exists (select 1 from public.employees where id = old.user_id) then
    return old;
  end if;

  if tg_op = 'UPDATE'
     and old.user_id is distinct from new.user_id
     and (to_jsonb(old) - 'user_id' - 'updated_at') = (to_jsonb(new) - 'user_id' - 'updated_at')
     and not exists (select 1 from public.employees where id = old.user_id) then
    return new;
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

-- --------------------------------------------------------------------------
-- 5. 姓名、電話兩邊同步;公司只從員工帶到帳號(帳號那邊沒有公司可以填,而且 profiles.company 有預設值、不能是空的)
--    值不一樣才寫,所以不會互相觸發個沒完
-- --------------------------------------------------------------------------
create or replace function public.sync_profile_to_employee()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.employees e
     set full_name = coalesce(nullif(btrim(new.full_name), ''), e.full_name),
         phone = new.phone
   where e.id = new.id
     and (e.full_name, e.phone) is distinct from
         (coalesce(nullif(btrim(new.full_name), ''), e.full_name), new.phone);
  return null;
end $$;
revoke execute on function public.sync_profile_to_employee() from public, anon, authenticated;

create or replace function public.sync_employee_to_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles p
     set full_name = new.full_name, phone = new.phone, company = coalesce(new.company, p.company)
   where p.id = new.id
     and (p.full_name, p.phone, p.company) is distinct from
         (new.full_name, new.phone, coalesce(new.company, p.company));
  return null;
end $$;
revoke execute on function public.sync_employee_to_profile() from public, anon, authenticated;

drop trigger if exists trg_profiles_sync_employee on public.profiles;
create trigger trg_profiles_sync_employee
  after update of full_name, phone on public.profiles
  for each row execute function public.sync_profile_to_employee();

drop trigger if exists trg_employees_sync_profile on public.employees;
create trigger trg_employees_sync_profile
  after insert or update of full_name, phone, company on public.employees
  for each row execute function public.sync_employee_to_profile();

-- --------------------------------------------------------------------------
-- 6. 員工 ↔ 帳號:連結 / 解除(只給 service_role;誰能按由程式檢查)
--    p_account = 帳號 id → 連過去;null → 解除(員工換一個自己的新 id)。回傳員工現在的 id。
-- --------------------------------------------------------------------------
create or replace function public.relink_employee(p_employee uuid, p_account uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emp public.employees%rowtype;
  v_new uuid := coalesce(p_account, gen_random_uuid());
begin
  select * into v_emp from public.employees where id = p_employee for update;
  if not found then
    raise exception '找不到這位員工' using errcode = 'YM010';
  end if;
  if p_account = p_employee
     or (p_account is null and not exists (select 1 from public.profiles where id = p_employee)) then
    return p_employee;
  end if;
  if p_account is not null then
    if not exists (select 1 from public.profiles where id = p_account) then
      raise exception '找不到這個帳號' using errcode = 'YM011';
    end if;
    if exists (select 1 from public.employees where id = p_account) then
      raise exception '這個帳號已經連到別的員工' using errcode = 'YM012';
    end if;
  end if;

  -- 出勤、班表、薪資跟著換(ON UPDATE CASCADE)
  update public.employees set id = v_new where id = p_employee;

  -- 兩個把員工 id 存在 jsonb 裡的地方:日誌的上工名單、點名名單設定
  update public.daily_logs d
     set manpower = jsonb_set(d.manpower, '{crew}', (
           select jsonb_agg(case when lower(v) = p_employee::text then v_new::text else v end order by n)
             from jsonb_array_elements_text(d.manpower -> 'crew') with ordinality as c(v, n)))
   where jsonb_typeof(d.manpower -> 'crew') = 'array'
     and d.manpower -> 'crew' @> to_jsonb(p_employee::text);
  update public.app_settings
     set value = replace(value::text, p_employee::text, v_new::text)::jsonb
   where key = 'payroll.roster' and value::text like '%' || p_employee::text || '%';

  -- 連上之後以員工資料為準;員工這邊沒填的電話、公司用帳號上的補
  if p_account is not null then
    update public.employees e
       set phone = coalesce(e.phone, p.phone), company = coalesce(e.company, p.company)
      from public.profiles p
     where e.id = v_new and p.id = v_new;
  end if;
  return v_new;
end $$;
revoke execute on function public.relink_employee(uuid, uuid) from public, anon, authenticated;
grant execute on function public.relink_employee(uuid, uuid) to service_role;

-- --------------------------------------------------------------------------
-- 7. 角色預設:帳號管理(由 lib/modules.ts 的 rolePermPairs() 產生;測試會比對這一段;只補不刪)
-- --------------------------------------------------------------------------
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
    ('office_staff', 'mod.accounts'),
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
    ('owner', 'mod.accounts'),
    ('owner', 'mod.admin'),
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

notify pgrst, 'reload schema';

-- --------------------------------------------------------------------------
-- 自我檢查:任一不符就整筆 rollback。最後一段拿假資料實際走一遍再撤掉
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  v_emp uuid;
  v_new uuid;
begin
  select count(*) into n from pg_constraint
   where contype = 'f' and confrelid = 'public.employees'::regclass and confupdtype = 'c';
  if n <> 7 then raise exception '指到員工的外鍵應該有 7 個,現在 % 個', n; end if;

  if has_function_privilege('authenticated', 'public.relink_employee(uuid, uuid)', 'execute')
     or has_table_privilege('authenticated', 'public.employees', 'insert')
     or has_table_privilege('anon', 'public.employees', 'select') then
    raise exception 'employees 的權限開太大';
  end if;
  if not exists (select 1 from public.role_perm_defaults where role = 'office_staff' and perm_key = 'mod.accounts') then
    raise exception '帳號管理的角色預設沒寫進去';
  end if;

  -- 建一位沒帳號的員工、點一天名、換 id:出勤要跟著走
  begin
    insert into public.employees (full_name) values ('自我檢查') returning id into v_emp;
    insert into public.attendance_days (user_id, work_date, days) values (v_emp, date '1999-01-01', 1);
    v_new := gen_random_uuid();
    update public.employees set id = v_new where id = v_emp;
    select count(*) into n from public.attendance_days where user_id = v_new;
    if n <> 1 then raise exception '換 id 之後出勤沒有跟過去'; end if;
    raise exception using errcode = 'YM999', message = 'undo';
  exception when sqlstate 'YM999' then null;
  end;
end $$;
