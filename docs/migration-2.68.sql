-- ============================================================================
-- Migration 2.68 — 出工核對、補打卡申請、更正紀錄、回報不合格、下包廠商
--
-- 為什麼
--   打卡上線之後,「誰今天有來」要由工地主任當天核對,不是等會計月底補點名。
--   忘記打卡的人要能自己申請補,主管確認過才算;出勤記好之後再改,要留下誰、為什麼、改了什麼。
--
-- 做什麼
--   1. attendance_days.source 多一種 'punch' = 主管在「出工核對」照打卡確認的(updated_by = 確認的人)。
--   2. attendance_fixes:出勤更正紀錄(改之前、改之後、原因);假單核准時那個月已經鎖定的,留一筆待更正。
--   3. punch_requests:補打卡申請。核准 = 補進 attendance_events(source 'manual'),原本的卡不動。
--   4. duty_decisions:沒排班來上班、例假來上班,主管按過「知道了/核准/改班」。名單是畫面當下算的,這裡只記決定。
--   5. field_reports:passed(null = 沒判過,當合格)、judged_by/at 只有伺服器能寫;subs = 這個工地當天的下包廠商。
--   6. save_attendance:登記、確認、更正都走這一支,寫出勤跟留更正紀錄同一筆交易。
--   7. day_checkers / day_check_todo:這個人的出工該由誰確認、導覽列的數字。
--   8. 新權限 mod.day-check「出工核對」:工地主任、辦公室助理、核定人預設有;登記成別人直屬主管的現場人員(領班)自動開。
--
-- 需先跑 2.55、2.61、2.62、2.65、2.67。先套這支、再上程式(只加不改)。重跑安全。
-- 還原:drop table attendance_fixes, punch_requests, duty_decisions;drop function save_attendance、attendance_brief、attendance_differs、
--       decide_punch_request、day_checkers、day_check_todo、guard_field_report_judge、sync_lead_perm、trg_lead_perm、trg_profile_lead_perm(連 trigger);
--       alter table field_reports drop column passed, judged_by, judged_at, subs;
--       attendance_days 的 source 檢查改回 ('manual','log','leave')(先把 'punch' 改成 'manual');
--       刪 role_perm_defaults 與 user_perm_overrides 的 mod.day-check。
-- ============================================================================

-- --------------------------------------------------------------------------
-- 1. 出勤的來源多一種:主管照打卡確認
-- --------------------------------------------------------------------------
alter table public.attendance_days drop constraint if exists attendance_days_source_check;
alter table public.attendance_days add constraint attendance_days_source_check
  check (source in ('manual', 'log', 'leave', 'punch'));

-- --------------------------------------------------------------------------
-- 2. 更正紀錄
-- --------------------------------------------------------------------------
create table if not exists public.attendance_fixes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.employees(id) on update cascade on delete cascade,
  work_date   date not null,
  -- change = 改過的;todo = 還沒改(假單核准時那個月已經鎖定)
  kind        text not null default 'change' check (kind in ('change', 'todo')),
  -- { days, ot, sites:[名稱], note, reported, comp };null = 那時候沒有登記
  was         jsonb,
  became      jsonb,
  reason      text not null check (char_length(reason) between 1 and 200),
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  -- todo:後來改好的時間
  done_at     timestamptz
);
comment on table public.attendance_fixes is
  '出勤更正紀錄:改之前、改之後、原因。只有 service role 讀寫(頁面先檢查「出勤登記」權限)。';
create index if not exists attendance_fixes_date_idx on public.attendance_fixes (work_date, created_at);
create unique index if not exists attendance_fixes_todo_once on public.attendance_fixes (user_id, work_date) where kind = 'todo' and done_at is null;

/* 出勤的一列 → 更正紀錄上要看的那幾樣 */
create or replace function public.attendance_brief(a public.attendance_days)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'days', a.days,
    'ot', a.ot_hours,
    'sites', coalesce((select jsonb_agg(s ->> 'label') from jsonb_array_elements(a.sites) s), '[]'::jsonb),
    'note', coalesce(a.note, ''),
    'reported', a.reported,
    'comp', a.ot_comp);
$$;

/* 有沒有改到會影響薪水的東西。備註只看「曠職」「沒排班」(其他備註隨手補,不用原因) */
create or replace function public.attendance_differs(p_was jsonb, p_became jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_was is null then false
    when p_became is null then true
    else (p_was - 'note') is distinct from (p_became - 'note')
      or (position('曠職' in p_was ->> 'note') > 0) is distinct from (position('曠職' in p_became ->> 'note') > 0)
      or (position('沒排班' in p_was ->> 'note') > 0) is distinct from (position('沒排班' in p_became ->> 'note') > 0)
  end;
$$;

/*
 * 寫出勤。p_rows = [{ user_id, date, days(null = 取消登記), ot_hours, sites, note, reported?, ot_comp?, odd? }]
 *   reported、ot_comp 沒給 = 不動。odd = 第一次登記、但跟打卡對不起來(伺服器判斷)。
 *   p_strict = 新制的月份:改已經登記的、或 odd 的,都要有原因,並留一筆更正紀錄。
 * 誰能寫誰由伺服器驗過再呼叫;那個月鎖定了 guard_closed_pay_month 會擋(YM001)。
 */
create or replace function public.save_attendance(p_rows jsonb, p_actor uuid, p_source text, p_reason text, p_strict boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r jsonb;
  a public.attendance_days%rowtype;
  v_user uuid;
  v_date date;
  v_was jsonb;
  v_became jsonb;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  n integer := 0;
begin
  for r in select * from jsonb_array_elements(p_rows) loop
    v_user := (r ->> 'user_id')::uuid;
    v_date := (r ->> 'date')::date;
    v_was := null;
    v_became := null;
    select * into a from public.attendance_days where user_id = v_user and work_date = v_date for update;
    if found then v_was := public.attendance_brief(a); end if;

    if r ->> 'days' is null then
      delete from public.attendance_days where user_id = v_user and work_date = v_date;
    else
      insert into public.attendance_days as t (user_id, work_date, days, ot_hours, sites, note, source, updated_by, reported, ot_comp)
      values (v_user, v_date, (r ->> 'days')::numeric, coalesce((r ->> 'ot_hours')::numeric, 0), coalesce(r -> 'sites', '[]'),
              nullif(r ->> 'note', ''), p_source, p_actor,
              coalesce((r ->> 'reported')::boolean, false), (r ->> 'ot_comp')::boolean)
      on conflict (user_id, work_date) do update
        set days = excluded.days, ot_hours = excluded.ot_hours, sites = excluded.sites, note = excluded.note,
            source = excluded.source, updated_by = excluded.updated_by,
            reported = case when r ? 'reported' then excluded.reported else t.reported end,
            ot_comp = case when r ? 'ot_comp' then excluded.ot_comp else t.ot_comp end
      returning * into a;
      v_became := public.attendance_brief(a);
    end if;
    n := n + 1;

    if p_strict and (public.attendance_differs(v_was, v_became) or (v_was is null and coalesce((r ->> 'odd')::boolean, false))) then
      if v_reason is null then raise exception '改出勤要寫原因' using errcode = 'YM010'; end if;
      insert into public.attendance_fixes (user_id, work_date, was, became, reason, created_by)
      values (v_user, v_date, v_was, v_became, left(v_reason, 200), p_actor);
    end if;
    update public.attendance_fixes set done_at = now()
     where user_id = v_user and work_date = v_date and kind = 'todo' and done_at is null;
  end loop;
  return n;
end $$;

-- --------------------------------------------------------------------------
-- 3. 這個人的出工該由誰確認
-- --------------------------------------------------------------------------
/*
 * 有登記直屬主管(帳號還在用)→ 那一位;沒登記的現場人員、工地主任 → 其他工地主任(哪一位都可以);
 * 都沒有 → 登記的會計;再沒有 → 核定人。自己不能確認自己。
 */
create or replace function public.day_checkers(p_user uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select array[s.id] from public.employees e
       join public.profiles s on s.id = e.supervisor_id and s.is_active
      where e.id = p_user and s.id <> p_user),
    (select array_agg(s.id order by s.id) from public.profiles s
      where s.role = 'site_supervisor' and s.is_active and s.id <> p_user
        and exists (select 1 from public.employees e where e.id = p_user and e.role::text in ('field_assistant', 'site_supervisor'))),
    (select array_agg(s.id order by s.id) from public.employees e
       join public.profiles s on s.id = e.id and s.is_active
      where 'accountant' = any (e.duties) and e.is_active and e.id <> p_user),
    (select array_agg(s.id order by s.id) from public.profiles s
      where s.role = 'owner' and s.is_active and s.id <> p_user),
    '{}'::uuid[]);
$$;

-- --------------------------------------------------------------------------
-- 4. 補打卡申請
-- --------------------------------------------------------------------------
create table if not exists public.punch_requests (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.employees(id) on update cascade on delete cascade,
  work_date     date not null,
  case_id       uuid references public.cases(id) on delete set null,
  place_id      text,
  place_name    text check (char_length(place_name) <= 60),
  -- 要補的卡;只漏一張的另一格是空的
  in_at         timestamptz,
  out_at        timestamptz,
  reason        text not null check (char_length(reason) between 2 and 100),
  status        text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by    uuid references public.profiles(id) on delete set null,
  decided_at    timestamptz,
  decided_note  text check (char_length(decided_note) <= 200),
  created_at    timestamptz not null default now(),
  constraint punch_requests_times check ((in_at is not null or out_at is not null) and (in_at is null or out_at is null or out_at > in_at)),
  constraint punch_requests_place check ((place_id is null) = (place_name is null) and (place_id is null or case_id is null)),
  constraint punch_requests_decided check ((status = 'pending') = (decided_at is null))
);
comment on table public.punch_requests is '補打卡申請。核准 = 補進 attendance_events。只有 service role 讀寫。';
create index if not exists punch_requests_user_idx on public.punch_requests (user_id, work_date desc);
create index if not exists punch_requests_open_idx on public.punch_requests (created_at) where status = 'pending';

/* 確認有來 / 退回。誰能決定由伺服器驗過;時間對不對也在那邊比對過現有的卡 */
create or replace function public.decide_punch_request(p_id uuid, p_actor uuid, p_ok boolean, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.punch_requests%rowtype;
begin
  select * into r from public.punch_requests where id = p_id for update;
  if not found or r.status <> 'pending' then
    raise exception '這張補打卡申請已經處理過了，請重新整理' using errcode = 'YM010';
  end if;
  if r.user_id = p_actor then raise exception '自己的補打卡要請別人確認' using errcode = 'YM010'; end if;
  if not p_ok and char_length(btrim(coalesce(p_note, ''))) < 2 then
    raise exception '退回要寫原因' using errcode = 'YM010';
  end if;
  if p_ok then
    if public.closed_month_in(r.work_date, r.work_date) is not null then
      raise exception '那個月的薪資已經鎖定，不能再補打卡' using errcode = 'YM010';
    end if;
    insert into public.attendance_events (user_id, case_id, place_id, place_name, event_type, source, note, created_at)
    select r.user_id, r.case_id, r.place_id, r.place_name, t.kind, 'manual', '申請補打卡：' || r.reason, t.at
      from (values ('clock_in', r.in_at), ('clock_out', r.out_at)) as t(kind, at)
     where t.at is not null;
  end if;
  update public.punch_requests
     set status = case when p_ok then 'approved' else 'rejected' end,
         decided_by = p_actor, decided_at = now(), decided_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_id;
end $$;

-- --------------------------------------------------------------------------
-- 5. 沒排班、例假來上班:主管的決定
-- --------------------------------------------------------------------------
create table if not exists public.duty_decisions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.employees(id) on update cascade on delete cascade,
  work_date   date not null,
  -- weekly = 那一週第 7 天(例假);unscheduled = 有班表,但那天沒排
  kind        text not null check (kind in ('weekly', 'unscheduled')),
  -- ok = 知道了 / 核准上班;swap = 改班(那天加進班表)
  decision    text not null check (decision in ('ok', 'swap')),
  decided_by  uuid references public.profiles(id) on delete set null,
  decided_at  timestamptz not null default now(),
  constraint duty_decisions_once unique (user_id, work_date)
);
comment on table public.duty_decisions is '沒排班或例假來上班,主管處理過的日子。只有 service role 讀寫。';

-- --------------------------------------------------------------------------
-- 6. 現場回報:主管判不合格、下包廠商
-- --------------------------------------------------------------------------
alter table public.field_reports add column if not exists passed boolean;
alter table public.field_reports add column if not exists judged_by uuid references public.profiles(id) on delete set null;
alter table public.field_reports add column if not exists judged_at timestamptz;
-- [{ vendor, material, work }](lib/logs/sub-vendors.ts)
alter table public.field_reports add column if not exists subs jsonb not null default '[]';
do $$ begin
  alter table public.field_reports add constraint field_reports_subs_check
    check (jsonb_typeof(subs) = 'array' and jsonb_array_length(subs) <= 10);
exception when duplicate_object then null; end $$;
comment on column public.field_reports.passed is '主管判的:false = 不合格;null = 沒判過,有寫說明就當合格';

/* 合不合格只有伺服器(service role)能寫:作者改得到自己的回報,不能自己標合格 */
create or replace function public.guard_field_report_judge()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    new.passed := null; new.judged_by := null; new.judged_at := null;
  else
    new.passed := old.passed; new.judged_by := old.judged_by; new.judged_at := old.judged_at;
  end if;
  return new;
end $$;
drop trigger if exists trg_field_reports_judge on public.field_reports;
create trigger trg_field_reports_judge before insert or update on public.field_reports
  for each row execute function public.guard_field_report_judge();

-- --------------------------------------------------------------------------
-- 7. 導覽列的數字:輪到這個人確認的補打卡申請 + 最近 14 天上下班都打了、還沒確認的人次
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
           coalesce((select value -> 'excluded' from public.app_settings where key = 'payroll.roster'), '[]'::jsonb) as skip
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
                and public.closed_month_in(days.d, days.d) is null));
$$;

alter table public.attendance_fixes enable row level security;
alter table public.punch_requests enable row level security;
alter table public.duty_decisions enable row level security;
revoke all on public.attendance_fixes, public.punch_requests, public.duty_decisions from anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'public.attendance_brief(public.attendance_days)',
    'public.attendance_differs(jsonb, jsonb)',
    'public.save_attendance(jsonb, uuid, text, text, boolean)',
    'public.day_checkers(uuid)',
    'public.decide_punch_request(uuid, uuid, boolean, text)',
    'public.day_check_todo(uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
revoke execute on function public.guard_field_report_judge() from public, anon, authenticated;

-- --------------------------------------------------------------------------
-- 7-2. 登記成別人直屬主管的人,自動看得到「出工核對」(領班的帳號角色是現場人員,角色預設沒有)
--      工地主任、辦公室助理、核定人角色預設就有。核定人單獨關掉的(deny)不會被蓋掉
-- --------------------------------------------------------------------------
create or replace function public.sync_lead_perm(p_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note constant text := '擔任直屬主管';
begin
  delete from public.user_perm_overrides
   where user_id = any (p_ids) and perm_key = 'mod.day-check' and effect = 'grant' and note = v_note;
  insert into public.user_perm_overrides (user_id, perm_key, effect, granted_by, note)
  select p.id, 'mod.day-check', 'grant', auth.uid(), v_note
    from public.profiles p
   where p.id = any (p_ids) and p.role in ('field_assistant', 'reviewer')
     and exists (select 1 from public.employees e where e.supervisor_id = p.id and e.is_active)
  on conflict (user_id, perm_key) do nothing;
end $$;
create or replace function public.trg_lead_perm()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.sync_lead_perm(array_remove(
    case when tg_op = 'INSERT' then array[new.supervisor_id]
         when tg_op = 'DELETE' then array[old.supervisor_id]
         else array[old.supervisor_id, new.supervisor_id] end, null));
  return null;
end $$;
drop trigger if exists trg_employees_lead_perm on public.employees;
create trigger trg_employees_lead_perm after insert or delete or update of supervisor_id, is_active on public.employees
  for each row execute function public.trg_lead_perm();
-- 帳號換了角色 → 重算一次
create or replace function public.trg_profile_lead_perm()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.sync_lead_perm(array[new.id]);
  return null;
end $$;
drop trigger if exists trg_profiles_lead_perm on public.profiles;
create trigger trg_profiles_lead_perm after update of role on public.profiles
  for each row when (old.role is distinct from new.role) execute function public.trg_profile_lead_perm();
-- 已經登記的人
select public.sync_lead_perm(coalesce(array_agg(distinct supervisor_id), '{}')) from public.employees where supervisor_id is not null;
revoke execute on function public.sync_lead_perm(uuid[]) from public, anon, authenticated;
revoke execute on function public.trg_lead_perm(), public.trg_profile_lead_perm() from public, anon, authenticated;

-- --------------------------------------------------------------------------
-- 8. 角色預設(由 lib/modules.ts 的 rolePermPairs() 產生;測試會比對這一段;只補不刪)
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
  ('office_staff', 'mod.day-check'),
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
  ('owner', 'mod.day-check'),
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
  ('site_supervisor', 'mod.day-check'),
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
  v_sup uuid;
  v_field uuid;
  v_id uuid;
  v_case uuid;
  v_report uuid;
  v_rows jsonb;
  a public.attendance_days%rowtype;
begin
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename in ('attendance_fixes', 'punch_requests', 'duty_decisions');
  if n <> 0 then raise exception '更正、補打卡、主管決定的表不該有 policy,現在 % 條', n; end if;

  select p.id into v_owner from public.profiles p where p.role = 'owner' and p.is_active limit 1;
  select p.id into v_sup from public.profiles p join public.employees e on e.id = p.id and e.is_active
   where p.role = 'site_supervisor' and p.is_active limit 1;
  select e.id into v_field from public.employees e join public.profiles p on p.id = e.id and p.is_active
   where e.is_active and e.role::text = 'field_assistant' and p.role = 'field_assistant' limit 1;
  select c.id into v_case from public.cases c limit 1;
  if v_owner is null or v_sup is null or v_field is null or v_case is null then
    raise notice '帳號或案件不夠,略過實際演練';
    return;
  end if;

  begin
    -- 誰確認
    update public.employees set supervisor_id = null where id = v_field;
    if not v_sup = any (public.day_checkers(v_field)) then raise exception '沒登記主管的現場人員應該由工地主任確認'; end if;
    update public.employees set supervisor_id = v_sup where id = v_field;
    if public.day_checkers(v_field) <> array[v_sup] then raise exception '有登記主管就只有那一位'; end if;
    update public.employees set supervisor_id = null where id = v_field;
    if v_sup = any (public.day_checkers(v_sup)) then raise exception '自己不能確認自己'; end if;
    -- 領班:登記成主管就看得到出工核對,取消登記就收回
    if public.has_perm(v_field, 'mod.day-check') then raise exception '現場人員預設不該有出工核對'; end if;
    update public.employees set supervisor_id = v_field where id = v_sup;
    if not public.has_perm(v_field, 'mod.day-check') then raise exception '登記成直屬主管的人看不到出工核對'; end if;
    update public.employees set supervisor_id = null where id = v_sup;
    if public.has_perm(v_field, 'mod.day-check') then raise exception '不再是主管的人還看得到出工核對'; end if;

    -- 寫出勤:第一次不用原因;改了要原因、留紀錄;只改備註不用
    v_rows := jsonb_build_array(jsonb_build_object('user_id', v_field, 'date', '1999-01-04', 'days', 1, 'ot_hours', 2,
                'sites', jsonb_build_array(jsonb_build_object('label', '甲')), 'note', '', 'reported', true));
    perform public.save_attendance(v_rows, v_sup, 'punch', null, true);
    if exists (select 1 from public.attendance_fixes where user_id = v_field) then raise exception '第一次登記不該有更正紀錄'; end if;
    v_rows := jsonb_set(v_rows, '{0,note}', '"下雨"');
    perform public.save_attendance(v_rows, v_owner, 'manual', null, true);
    v_rows := jsonb_set(v_rows, '{0,days}', '0.5') #- '{0,reported}';
    begin
      perform public.save_attendance(v_rows, v_owner, 'manual', ' ', true);
      raise exception '沒寫原因也改得掉' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.save_attendance(v_rows, v_owner, 'manual', '點錯了', true);
    select * into a from public.attendance_days where user_id = v_field and work_date = '1999-01-04';
    if a.days <> 0.5 or not a.reported or a.source <> 'manual' then raise exception '改完的出勤不對'; end if;
    select count(*) into n from public.attendance_fixes
     where user_id = v_field and (was ->> 'days')::numeric = 1 and (became ->> 'days')::numeric = 0.5 and reason = '點錯了';
    if n <> 1 then raise exception '更正紀錄應該有 1 筆,現在 %', n; end if;
    -- 第一次但跟打卡不一樣
    v_rows := jsonb_build_array(jsonb_build_object('user_id', v_field, 'date', '1999-01-05', 'days', 1, 'odd', true));
    begin
      perform public.save_attendance(v_rows, v_owner, 'manual', null, true);
      raise exception '跟打卡不一樣也不用原因' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.save_attendance(v_rows, v_owner, 'manual', null, false);

    -- 補打卡:核准才有卡、不能自己核准、處理過不能再來
    insert into public.punch_requests (user_id, work_date, case_id, in_at, out_at, reason)
    values (v_field, '1999-01-06', v_case, '1999-01-06 08:00+08', '1999-01-06 17:00+08', '手機沒電') returning id into v_id;
    n := (public.day_check_todo(v_sup) ->> 'requests')::int;
    if n < 1 then raise exception '主任看不到要確認的補打卡'; end if;
    begin
      perform public.decide_punch_request(v_id, v_field, true, null);
      raise exception '可以核准自己的補打卡' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.decide_punch_request(v_id, v_sup, true, null);
    select count(*) into n from public.attendance_events
     where user_id = v_field and source = 'manual' and created_at between '1999-01-06 00:00+08' and '1999-01-07 00:00+08';
    if n <> 2 then raise exception '核准後應該補 2 張卡,現在 %', n; end if;
    begin
      perform public.decide_punch_request(v_id, v_sup, true, null);
      raise exception '同一張可以核准兩次' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;

    -- 待辦數字:昨天上下班都打了、還沒確認 → 主任多 1;確認後回來
    delete from public.attendance_days where user_id = v_field and work_date = (now() at time zone 'Asia/Taipei')::date;
    n := (public.day_check_todo(v_sup) ->> 'days')::int;
    if not exists (select 1 from public.attendance_events where user_id = v_field and event_type = 'clock_out'
                    and created_at >= (((now() at time zone 'Asia/Taipei')::date)::timestamp at time zone 'Asia/Taipei'))
       and public.closed_month_in((now() at time zone 'Asia/Taipei')::date, (now() at time zone 'Asia/Taipei')::date) is null
       and (now() at time zone 'Asia/Taipei')::date >= date '2027-01-01' then
      insert into public.attendance_events (user_id, case_id, event_type, source, note, created_at)
      values (v_field, v_case, 'clock_out', 'manual', '自我檢查', now());
      if (public.day_check_todo(v_sup) ->> 'days')::int <> n + 1 then raise exception '還沒確認的人次沒有加 1'; end if;
      perform public.save_attendance(jsonb_build_array(jsonb_build_object('user_id', v_field,
                'date', (now() at time zone 'Asia/Taipei')::date, 'days', 1)), v_sup, 'punch', null, true);
      if (public.day_check_todo(v_sup) ->> 'days')::int <> n then raise exception '確認之後數字沒有減掉'; end if;
    end if;
    if (public.day_check_todo(v_field) ->> 'days')::int <> 0 then raise exception '沒有權限的人也有待辦數字'; end if;

    -- 登入者:讀不到、呼叫不到;回報不能自己標合格
    perform set_config('request.jwt.claims', json_build_object('sub', v_field, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      perform 1 from public.attendance_fixes;
      raise exception '登入者讀得到更正紀錄' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    begin
      perform public.save_attendance('[]', v_field, 'punch', null, false);
      raise exception '登入者可以直接寫出勤' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    insert into public.field_reports (case_id, author_id, note, passed) values (v_case, v_field, '自我檢查', true) returning id into v_report;
    reset role;
    if (select passed from public.field_reports where id = v_report) is not null then raise exception '作者可以自己標合格'; end if;
    update public.field_reports set passed = false, judged_by = v_sup, judged_at = now() where id = v_report;
    perform set_config('request.jwt.claims', json_build_object('sub', v_field, 'role', 'authenticated')::text, true);
    set local role authenticated;
    update public.field_reports set passed = true, note = '改過' where id = v_report;
    reset role;
    if (select passed from public.field_reports where id = v_report) is distinct from false then raise exception '作者可以把不合格改掉'; end if;

    raise exception 'rollback' using errcode = 'YM000';
  exception when sqlstate 'YM000' then
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;
end $$;
