-- ============================================================================
-- Migration 2.61 — 加班單、補休餘額、「補休」假別
--
-- 為什麼
--   2027-01 起薪資照新制算:加班要先申請、三關簽核;月薪人員的加班換補休。
--   原本系統沒有地方申請,也看不到還有幾小時可以休。
--
-- 做什麼
--   1. overtime_requests / overtime_items / overtime_approvals:加班單、每一列、簽核紀錄。
--      三關:直屬主管(現場人員沒登記直屬主管 → 工地主任)→ 協理 → 核定人。
--      「這一關是誰簽」只有 overtime_signers() 一份,簽的當下才查:換主管、換協理馬上算數。
--      沒有人可以簽的那一關直接跳過;核定人任何一關都能簽,簽了就是核定 → 不會有單子卡住。
--   2. 寫入只走 submit_overtime / decide_overtime / cancel_overtime(各自一個 transaction),
--      只給 service role;伺服器先驗登入與權限再呼叫。登入者的連線只讀得到自己的單。
--   3. comp_payouts:沒休完的補休改發工資的紀錄,綁在那一筆當月加減項上 —
--      把那筆加減項刪掉,補休時數就自動還回去。settle_comp() 一次寫兩張表。
--   4. leave_type 多一個 'comp'(補休)。餘額要看出勤與加班,資料庫這層算不了 →
--      補休的假單只收伺服器寫的,登入者的連線直接寫會被擋。
--   5. 加減項目錄多一項「未休補休工資」;角色預設補 mod.overtime、overtime.all。
--
-- 補休有幾小時不存:每次從出勤登記(attendance_days)、假單、comp_payouts 算(lib/overtime/comp.ts)。
--
-- 需先跑 2.23、2.45、2.46、2.48、2.54、2.57。先套這支、再上程式(只加不改,舊程式照常)。重跑安全。
-- 還原:drop table comp_payouts, overtime_approvals, overtime_items, overtime_requests;
--       drop 本檔的 function 與 trg_leave_requests_comp_guard;刪 role_perm_defaults 的 overtime 兩種。
--       enum 的值拿不掉,留著不影響。
-- ============================================================================

alter type public.leave_type add value if not exists 'comp';

-- --------------------------------------------------------------------------
-- 1. 資料表
-- --------------------------------------------------------------------------
create table if not exists public.overtime_requests (
  id             uuid primary key default gen_random_uuid(),
  form_no        text not null unique,
  applicant_id   uuid not null references public.employees(id) on update cascade on delete cascade,
  applicant_role text not null,
  -- 送出那天的薪制:月薪 = 換補休
  pay_type       text not null check (pay_type in ('daily', 'monthly')),
  note           text check (char_length(note) <= 60),
  status         text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  step           text check (step in ('lead', 'deputy', 'owner')),
  submitted_at   timestamptz not null default now(),
  resolved_at    timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint overtime_requests_pending_step check ((status = 'pending') = (step is not null))
);
comment on table public.overtime_requests is
  '加班單(一張最多 10 列)。step = 現在等哪一關:lead 直屬主管/工地主任、deputy 協理、owner 核定人。';

create index if not exists overtime_requests_applicant_idx on public.overtime_requests (applicant_id, submitted_at desc);
create index if not exists overtime_requests_pending_idx on public.overtime_requests (submitted_at) where status = 'pending';

create table if not exists public.overtime_items (
  id          uuid primary key default gen_random_uuid(),
  request_id  uuid not null references public.overtime_requests(id) on delete cascade,
  work_date   date not null,
  -- 從 0 點起算的分鐘
  start_min   smallint not null check (start_min >= 0),
  end_min     smallint not null check (end_min <= 1440),
  -- weekday 平日 / rest 休息日 / holiday 國定假日(不占每月上限)
  kind        text not null check (kind in ('weekday', 'rest', 'holiday')),
  hours       numeric(4, 1) not null check (hours > 0 and hours <= 24),
  reason      text not null check (char_length(btrim(reason)) between 2 and 60),
  -- 加班那天過了才補的
  late        boolean not null default false,
  constraint overtime_items_range_check check (start_min < end_min)
);
create index if not exists overtime_items_request_idx on public.overtime_items (request_id);
create index if not exists overtime_items_date_idx on public.overtime_items (work_date);

create table if not exists public.overtime_approvals (
  id          uuid primary key default gen_random_uuid(),
  request_id  uuid not null references public.overtime_requests(id) on delete cascade,
  step        text not null check (step in ('lead', 'deputy', 'owner')),
  approver_id uuid references public.profiles(id) on delete set null,
  decision    text not null check (decision in ('approved', 'rejected')),
  comment     text check (char_length(comment) <= 500),
  created_at  timestamptz not null default now(),
  constraint overtime_approvals_one_per_step unique (request_id, step)
);

create table if not exists public.comp_payouts (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.employees(id) on update cascade on delete cascade,
  -- 那一筆「未休補休工資」;刪掉它,這一列跟著消失,補休時數還回去
  month_item_id uuid not null unique references public.pay_month_items(id) on delete cascade,
  -- 結清的是哪幾天賺的:[{ "date": "2027-01-05", "hours": 2 }]
  lines         jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) > 0),
  hours         numeric(6, 1) not null check (hours > 0),
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now()
);
comment on table public.comp_payouts is '沒休完的補休改發工資。金額在 pay_month_items,這裡只記時數。';
create index if not exists comp_payouts_user_idx on public.comp_payouts (user_id);

do $$ begin
  create trigger trg_overtime_requests_updated_at before update on public.overtime_requests
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;
do $$ begin
  create trigger trg_overtime_requests_audit after update or delete on public.overtime_requests
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;
do $$ begin
  create trigger trg_comp_payouts_audit after update or delete on public.comp_payouts
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

-- --------------------------------------------------------------------------
-- 2. 讀取:本人只讀得到自己的單;其他人(簽核、看全部)由伺服器驗過權限再讀。沒有任何寫入 policy
-- --------------------------------------------------------------------------
alter table public.overtime_requests enable row level security;
alter table public.overtime_items enable row level security;
alter table public.overtime_approvals enable row level security;
alter table public.comp_payouts enable row level security;
revoke all on public.overtime_requests, public.overtime_items, public.overtime_approvals, public.comp_payouts from anon;
revoke all on public.comp_payouts from authenticated;
revoke insert, update, delete, truncate on public.overtime_requests, public.overtime_items, public.overtime_approvals
  from authenticated;

drop policy if exists overtime_requests_read_own on public.overtime_requests;
create policy overtime_requests_read_own on public.overtime_requests
  for select to authenticated
  using (applicant_id = (select auth.uid()));

drop policy if exists overtime_items_read_own on public.overtime_items;
create policy overtime_items_read_own on public.overtime_items
  for select to authenticated
  using (exists (
    select 1 from public.overtime_requests r where r.id = request_id and r.applicant_id = (select auth.uid())
  ));

drop policy if exists overtime_approvals_read_own on public.overtime_approvals;
create policy overtime_approvals_read_own on public.overtime_approvals
  for select to authenticated
  using (exists (
    select 1 from public.overtime_requests r where r.id = request_id and r.applicant_id = (select auth.uid())
  ));

-- --------------------------------------------------------------------------
-- 3. 誰簽哪一關
-- --------------------------------------------------------------------------
create or replace function public.overtime_signers(p_applicant uuid, p_step text)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(case p_step
    when 'lead' then coalesce(
      -- 有登記直屬主管、帳號還在用 → 就是那一位
      (select array[s.id]
         from public.employees e
         join public.profiles s on s.id = e.supervisor_id and s.is_active
        where e.id = p_applicant and s.id <> p_applicant),
      -- 現場人員沒登記 → 工地主任(哪一位都可以,跟請假一樣)
      (select array_agg(s.id order by s.id)
         from public.profiles s
        where s.role = 'site_supervisor' and s.is_active and s.id <> p_applicant
          and exists (select 1 from public.employees e where e.id = p_applicant and e.role::text = 'field_assistant'))
    )
    when 'deputy' then
      (select array_agg(s.id order by s.id)
         from public.employees e
         join public.profiles s on s.id = e.id and s.is_active
        where 'deputy' = any (e.duties) and e.is_active and e.id <> p_applicant)
    when 'owner' then
      (select array_agg(s.id order by s.id)
         from public.profiles s
        where s.role = 'owner' and s.is_active and s.id <> p_applicant)
  end, '{}'::uuid[]);
$$;

/* p_after 之後的下一關(null = 從頭)。沒有人可以簽、已經簽過的人又輪到、或那一關就是核定人自己 → 跳過 */
create or replace function public.overtime_next_step(p_applicant uuid, p_after text, p_signed uuid[])
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_steps constant text[] := array['lead', 'deputy', 'owner'];
  v_owners uuid[] := public.overtime_signers(p_applicant, 'owner');
  v_signers uuid[];
  v_step text;
begin
  foreach v_step in array v_steps loop
    if p_after is not null and array_position(v_steps, v_step) <= array_position(v_steps, p_after) then continue; end if;
    if v_step = 'owner' then return v_step; end if;
    v_signers := public.overtime_signers(p_applicant, v_step);
    if cardinality(v_signers) = 0 or v_signers && coalesce(p_signed, '{}') or v_signers <@ v_owners then continue; end if;
    return v_step;
  end loop;
  return null;
end $$;

/* 現在等這個人簽的單。那一關的人都不在了(離職、停用、取消登記)→ 交給核定人 */
create or replace function public.overtime_waiting(p_uid uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select r.id
    from public.overtime_requests r
    cross join lateral (select public.overtime_signers(r.applicant_id, r.step) as ids) s
   where r.status = 'pending' and r.applicant_id <> p_uid
     and (p_uid = any (s.ids)
          or (cardinality(s.ids) = 0 and p_uid = any (public.overtime_signers(r.applicant_id, 'owner'))));
$$;

-- --------------------------------------------------------------------------
-- 4. 送出 / 簽核 / 取消
-- --------------------------------------------------------------------------
create or replace function public.submit_overtime(
  p_applicant uuid,
  p_pay_type text,
  p_note text,
  p_items jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_role text;
  v_no text;
  v_day text := to_char(now() at time zone 'Asia/Taipei', 'YYYYMMDD');
  v_clash record;
begin
  select e.role::text into v_role from public.employees e where e.id = p_applicant and e.is_active;
  if v_role is null then raise exception '這個帳號不在員工名冊裡' using errcode = 'YM010'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 10 then
    raise exception '一張加班單要有 1 到 10 列' using errcode = 'YM010';
  end if;

  -- 同一個人同時送兩張、兩個人同時拿號碼:排隊
  perform pg_advisory_xact_lock(hashtext('overtime:' || p_applicant::text));
  perform pg_advisory_xact_lock(hashtext('overtime_no:' || v_day));

  select 'OT' || v_day || '-' || lpad((coalesce(max(split_part(form_no, '-', 2)::int), 0) + 1)::text, 2, '0')
    into v_no
    from public.overtime_requests
   where form_no like 'OT' || v_day || '-%';

  insert into public.overtime_requests (form_no, applicant_id, applicant_role, pay_type, note, step)
  values (v_no, p_applicant, v_role, p_pay_type, nullif(btrim(p_note), ''),
          public.overtime_next_step(p_applicant, null, '{}'))
  returning id into v_id;

  insert into public.overtime_items (request_id, work_date, start_min, end_min, kind, hours, reason, late)
  select v_id, x.work_date, x.start_min, x.end_min, x.kind, x.hours, btrim(x.reason), coalesce(x.late, false)
    from jsonb_to_recordset(p_items) as x(
      work_date date, start_min smallint, end_min smallint, kind text, hours numeric, reason text, late boolean);

  -- 同一段時間不能申請兩次(同一張單裡、跟別張還有效的單)
  select a.work_date into v_clash
    from public.overtime_items a
    join public.overtime_items b
      on b.work_date = a.work_date and b.id <> a.id and a.start_min < b.end_min and b.start_min < a.end_min
    join public.overtime_requests rb on rb.id = b.request_id
   where a.request_id = v_id and rb.applicant_id = p_applicant and rb.status in ('pending', 'approved')
   limit 1;
  if found then
    raise exception '% 這段時間已經申請過加班了', to_char(v_clash.work_date, 'FMMM/FMDD') using errcode = 'YM010';
  end if;

  return v_id;
end $$;

/* 回傳:approved / rejected,或下一關 lead / deputy / owner */
create or replace function public.decide_overtime(
  p_id uuid,
  p_actor uuid,
  p_step text,
  p_approve boolean,
  p_comment text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.overtime_requests%rowtype;
  v_owner boolean;
  v_signed uuid[];
  v_next text;
begin
  select * into r from public.overtime_requests where id = p_id for update;
  if not found then raise exception '找不到這張加班單' using errcode = 'YM010'; end if;
  if r.status <> 'pending' or r.step is distinct from p_step then
    raise exception '這張單剛剛已經有人處理過了，請重新整理' using errcode = 'YM010';
  end if;
  v_owner := p_actor = any (public.overtime_signers(r.applicant_id, 'owner'));
  if p_actor = r.applicant_id or not (v_owner or p_actor = any (public.overtime_signers(r.applicant_id, r.step))) then
    raise exception '這張單現在不是輪到你簽' using errcode = 'YM010';
  end if;
  if not p_approve and char_length(btrim(coalesce(p_comment, ''))) < 2 then
    raise exception '退回要寫原因' using errcode = 'YM010';
  end if;

  insert into public.overtime_approvals (request_id, step, approver_id, decision, comment)
  values (p_id, case when v_owner then 'owner' else r.step end, p_actor,
          case when p_approve then 'approved' else 'rejected' end, nullif(btrim(p_comment), ''));

  if not p_approve then
    update public.overtime_requests set status = 'rejected', step = null, resolved_at = now() where id = p_id;
    return 'rejected';
  end if;
  if v_owner then
    update public.overtime_requests set status = 'approved', step = null, resolved_at = now() where id = p_id;
    return 'approved';
  end if;

  select array_agg(approver_id) into v_signed
    from public.overtime_approvals where request_id = p_id and approver_id is not null;
  v_next := public.overtime_next_step(r.applicant_id, r.step, v_signed);
  update public.overtime_requests set step = v_next where id = p_id;
  return v_next;
end $$;

create or replace function public.cancel_overtime(p_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.overtime_requests
     set status = 'cancelled', step = null, resolved_at = now()
   where id = p_id and applicant_id = p_actor and status = 'pending';
  if not found then
    raise exception '只有還在簽核中的單可以取消，請重新整理' using errcode = 'YM010';
  end if;
end $$;

-- --------------------------------------------------------------------------
-- 5. 補休結清:一筆加減項 + 結清了哪幾天,一起寫
-- --------------------------------------------------------------------------
create or replace function public.settle_comp(
  p_user uuid,
  p_month text,
  p_amount integer,
  p_note text,
  p_lines jsonb,
  p_hours numeric,
  p_actor uuid,
  -- 算餘額時看到幾筆結清;中間有人先結清了就不寫
  p_seen integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_type uuid;
  v_item uuid;
begin
  perform pg_advisory_xact_lock(hashtext('comp:' || p_user::text));
  if (select count(*) from public.comp_payouts where user_id = p_user) <> p_seen then
    raise exception '這個人的補休剛剛已經有人結清過了，請重新整理' using errcode = 'YM010';
  end if;
  select id into v_type from public.pay_items where name = '未休補休工資';
  if v_type is null then raise exception '加減項目錄裡沒有「未休補休工資」' using errcode = 'YM010'; end if;

  -- 那個月已經鎖定的話,pay_month_items 的 trigger 會擋(YM001)
  insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by)
  values (p_user, p_month, v_type, p_amount, p_note, p_actor)
  returning id into v_item;
  insert into public.comp_payouts (user_id, month_item_id, lines, hours, created_by)
  values (p_user, v_item, p_lines, p_hours, p_actor);
  return v_item;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.overtime_signers(uuid, text)',
    'public.overtime_next_step(uuid, text, uuid[])',
    'public.overtime_waiting(uuid)',
    'public.submit_overtime(uuid, text, text, jsonb)',
    'public.decide_overtime(uuid, uuid, text, boolean, text)',
    'public.cancel_overtime(uuid, uuid)',
    'public.settle_comp(uuid, text, integer, text, jsonb, numeric, uuid, integer)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

insert into public.pay_items (name, kind, sort_order)
values ('未休補休工資', 'add', 65)
on conflict (name) do nothing;

-- --------------------------------------------------------------------------
-- 6. 補休的假單只收伺服器寫的(要先算餘額)
-- --------------------------------------------------------------------------
create or replace function public.guard_comp_leave()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.leave_type::text = 'comp' and current_user in ('authenticated', 'anon') then
    raise exception '補休要從系統的請假頁送出' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.guard_comp_leave() from public, anon, authenticated;

drop trigger if exists trg_leave_requests_comp_guard on public.leave_requests;
create trigger trg_leave_requests_comp_guard
  before insert or update of leave_type on public.leave_requests
  for each row execute function public.guard_comp_leave();

-- --------------------------------------------------------------------------
-- 7. 角色預設(由 lib/modules.ts 的 rolePermPairs() 產生;測試會比對這一段;只補不刪)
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
    ('field_assistant', 'mod.me'),
    ('field_assistant', 'mod.messages'),
    ('field_assistant', 'mod.my-cases'),
    ('field_assistant', 'mod.overtime'),
    ('field_assistant', 'mod.payslip'),
    ('office_staff', 'approvals.history'),
    ('office_staff', 'cases.manage'),
    ('office_staff', 'mod.account'),
    ('office_staff', 'mod.accounts'),
    ('office_staff', 'mod.approvals'),
    ('office_staff', 'mod.attendance'),
    ('office_staff', 'mod.cases'),
    ('office_staff', 'mod.dashboard'),
    ('office_staff', 'mod.field-reports'),
    ('office_staff', 'mod.leaves'),
    ('office_staff', 'mod.logs'),
    ('office_staff', 'mod.me'),
    ('office_staff', 'mod.messages'),
    ('office_staff', 'mod.overtime'),
    ('office_staff', 'mod.payroll'),
    ('office_staff', 'mod.payroll-attendance'),
    ('office_staff', 'mod.payslip'),
    ('office_staff', 'mod.reports'),
    ('office_staff', 'mod.schedule'),
    ('office_staff', 'mod.staff'),
    ('office_staff', 'overtime.all'),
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
    ('owner', 'mod.overtime'),
    ('owner', 'mod.payroll'),
    ('owner', 'mod.payroll-attendance'),
    ('owner', 'mod.reports'),
    ('owner', 'mod.roadmap'),
    ('owner', 'mod.schedule'),
    ('owner', 'mod.staff'),
    ('owner', 'overtime.all'),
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
    ('reviewer', 'mod.overtime'),
    ('site_supervisor', 'approvals.history'),
    ('site_supervisor', 'field-reports.create'),
    ('site_supervisor', 'logs.write'),
    ('site_supervisor', 'mod.account'),
    ('site_supervisor', 'mod.attendance'),
    ('site_supervisor', 'mod.cases'),
    ('site_supervisor', 'mod.field-reports'),
    ('site_supervisor', 'mod.leaves'),
    ('site_supervisor', 'mod.logs'),
    ('site_supervisor', 'mod.me'),
    ('site_supervisor', 'mod.messages'),
    ('site_supervisor', 'mod.my-cases'),
    ('site_supervisor', 'mod.overtime'),
    ('site_supervisor', 'mod.payslip'),
    ('site_supervisor', 'mod.reports'),
    ('site_supervisor', 'mod.schedule')
  ) as v(role, perm_key)
on conflict (role, perm_key) do nothing;
-- <<< role_perm_defaults:end

notify pgrst, 'reload schema';

-- --------------------------------------------------------------------------
-- 自我檢查:任一不符就整筆 rollback。後半段實際送一張、簽一輪,再全部撤掉
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  v_field uuid;
  v_sup uuid;
  v_owner uuid;
  v_id uuid;
  v_step text;
  v_items constant jsonb := '[{"work_date":"1999-01-04","start_min":1020,"end_min":1140,"kind":"weekday","hours":2,"reason":"自我檢查"}]';
begin
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename in ('overtime_requests', 'overtime_items', 'overtime_approvals', 'comp_payouts');
  if n <> 3 then raise exception '加班的表應該只有 3 條讀取 policy,現在 % 條', n; end if;
  select count(*) into n from public.role_perm_defaults where perm_key in ('mod.overtime', 'overtime.all');
  if n <> 7 then raise exception '角色預設應該有 7 列,現在 % 列', n; end if;
  if not exists (select 1 from public.pay_items where name = '未休補休工資' and kind = 'add') then
    raise exception '加減項目錄沒有「未休補休工資」';
  end if;

  select p.id into v_owner from public.profiles p where p.role = 'owner' and p.is_active limit 1;
  select p.id into v_sup from public.profiles p where p.role = 'site_supervisor' and p.is_active limit 1;
  select e.id into v_field from public.employees e
    join public.profiles p on p.id = e.id and p.is_active and p.role = 'field_assistant'
   where e.is_active and e.role::text = 'field_assistant' limit 1;
  if v_owner is null or v_sup is null or v_field is null then
    raise notice '帳號不夠,略過實際演練';
    return;
  end if;

  begin
    update public.employees set supervisor_id = null where id = v_field;
    update public.employees set duties = array_remove(duties, 'deputy') where 'deputy' = any (duties);
    v_id := public.submit_overtime(v_field, 'daily', null, v_items);
    select step into v_step from public.overtime_requests where id = v_id;
    if v_step is distinct from 'lead' then raise exception '現場人員第一關應該是工地主任,實際 %', v_step; end if;
    if not exists (select 1 from public.overtime_waiting(v_sup) w where w = v_id) then
      raise exception '工地主任應該看得到等他簽的單';
    end if;

    -- 同一段時間再送一次要被擋
    begin
      perform public.submit_overtime(v_field, 'daily', null, v_items);
      raise exception '重複的時段沒有被擋' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    -- 本人不能簽自己的
    begin
      perform public.decide_overtime(v_id, v_field, 'lead', true, null);
      raise exception '本人簽了自己的單' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;

    -- 沒有協理 → 主任簽完直接到核定人
    v_step := public.decide_overtime(v_id, v_sup, 'lead', true, null);
    if v_step is distinct from 'owner' then raise exception '沒有協理時應該跳到核定人,實際 %', v_step; end if;
    v_step := public.decide_overtime(v_id, v_owner, 'owner', true, null);
    if v_step is distinct from 'approved' then raise exception '核定人簽完應該是核准,實際 %', v_step; end if;

    -- 登入者:讀得到自己的、寫不進去
    perform set_config('request.jwt.claims', json_build_object('sub', v_field, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from public.overtime_requests where id = v_id;
    if n <> 1 then raise exception '本人讀不到自己的加班單'; end if;
    begin
      update public.overtime_requests set status = 'cancelled' where id = v_id;
      raise exception '登入者可以直接改加班單' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    begin
      perform public.decide_overtime(v_id, v_field, 'lead', true, null);
      raise exception '登入者可以直接呼叫簽核' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_sup, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from public.overtime_requests where id = v_id;
    if n <> 0 then raise exception '別人不該直接讀得到加班單'; end if;
    reset role;

    raise exception 'rollback' using errcode = 'YM000';
  exception when sqlstate 'YM000' then
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;
end $$;
