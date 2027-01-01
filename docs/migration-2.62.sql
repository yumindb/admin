-- ============================================================================
-- Migration 2.62 — 預支薪水、津貼申請
--
-- 為什麼
--   預支和津貼原本用紙本、口頭,錢再由會計手動記進加減項。改成線上填單、簽核,
--   通過後自動進薪水:預支排成扣項,津貼進加項。
--
-- 做什麼
--   1. hr_requests / hr_request_approvals:兩種申請共用的單子與簽核紀錄。
--      三關:會計 → 協理 → 核定人。會計、協理是人員管理登記的(employees.duties),簽的當下才查。
--      工地主任的帳號不列入、也不通知(業主定的規則)。會計本人的申請,第一關可以自己簽。
--   2. pay_month_items.request_id:這一筆加減項是哪張申請單來的;有值的不能在加減項頁手動改。
--   3. 寫入只走本檔的函式,只給 service role。**登入者的連線完全讀不到這兩張表**
--      (裡面有預支原因、家庭狀況、證明檔),頁面由伺服器驗過身分再讀。
--   4. employees 多兩欄:rank(身分,旅遊津貼和子女學費看這個)、year_days(近一年出勤,
--      系統上線前的人工填;空白 = 看出勤登記)。
--   5. 私有的 storage bucket「hr-files」放證明檔,只有 service role 讀寫。
--   6. 操作紀錄:hr_requests 有金額,跟其他薪資表一樣要有「薪資金額」才看得到;
--      payroll.requests 這一筆設定也是。
--   7. 加減項目錄多一項停用的「預支扣回」(不能手動加)、停用「借支」;角色預設補 mod.requests。
--
-- 門檻與金額不在這裡,也不在程式裡:存在 app_settings 的 payroll.requests,沒設定 = 不開放申請。
--
-- 需先跑 2.45、2.46、2.48、2.54、2.57、2.59、2.61。先套這支、再上程式(只加不改)。重跑安全。
-- 還原:drop 本檔的 function;alter table pay_month_items drop column request_id;
--       drop table hr_request_approvals, hr_requests;employees 的兩欄可以留著;
--       audit_logs 的 policy 用 2.59 那一版重建;刪 role_perm_defaults 的 mod.requests。
-- ============================================================================

-- --------------------------------------------------------------------------
-- 1. 資料表
-- --------------------------------------------------------------------------
create table if not exists public.hr_requests (
  id             uuid primary key default gen_random_uuid(),
  form_no        text not null unique,
  kind           text not null check (kind in ('advance', 'allowance')),
  applicant_id   uuid not null references public.employees(id) on update cascade on delete cascade,
  amount         integer not null check (amount between 1 and 10000000),
  status         text not null default 'pending' check (status in ('pending', 'approved', 'paid', 'rejected', 'cancelled')),
  step           text check (step in ('accountant', 'deputy', 'owner')),

  -- 預支:為什麼、每月扣多少、簽名當時的扣回計畫、簽名圖
  reason         text check (char_length(reason) <= 120),
  per            integer check (per > 0),
  over_limit     boolean not null default false,
  plan           jsonb check (plan is null or jsonb_typeof(plan) = 'array'),
  signature_path text,
  paid_on        date,
  -- 薪水不夠扣、要本人另外還的
  due            integer not null default 0 check (due >= 0),
  -- 改過哪幾期:[{ "month", "from", "to", "reason", "on", "by" }]
  moves          jsonb not null default '[]' check (jsonb_typeof(moves) = 'array'),

  -- 津貼:哪一種、事情發生的日期、收據金額、證明檔、被介紹人與第幾次、併入哪個月的薪水
  allowance      text check (allowance in ('health', 'marry', 'birth', 'trip', 'school', 'sport', 'refer')),
  event_on       date,
  receipt        integer check (receipt > 0),
  proof_path     text,
  friend_id      uuid references public.employees(id) on update cascade on delete set null,
  friend_stage   smallint check (friend_stage in (3, 6, 12)),
  note           text check (char_length(note) <= 60),
  pay_month      text check (pay_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),

  submitted_at   timestamptz not null default now(),
  resolved_at    timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint hr_requests_pending_step check ((status = 'pending') = (step is not null)),
  constraint hr_requests_kind_fields check (
    case kind
      when 'advance' then reason is not null and per is not null and plan is not null and signature_path is not null
                          and allowance is null
      else allowance is not null and event_on is not null and status <> 'paid'
    end
  )
);
comment on table public.hr_requests is
  '預支薪水、津貼申請。step = 現在等哪一關:accountant 會計、deputy 協理、owner 核定人。只有 service role 讀寫。';

create index if not exists hr_requests_applicant_idx on public.hr_requests (applicant_id, submitted_at desc);
create index if not exists hr_requests_open_idx on public.hr_requests (submitted_at) where status in ('pending', 'approved');
create index if not exists hr_requests_friend_idx on public.hr_requests (friend_id) where friend_id is not null;

create table if not exists public.hr_request_approvals (
  id          uuid primary key default gen_random_uuid(),
  request_id  uuid not null references public.hr_requests(id) on delete cascade,
  step        text not null check (step in ('accountant', 'deputy', 'owner')),
  approver_id uuid references public.profiles(id) on delete set null,
  -- undone = 取消核准,退回最後一關
  decision    text not null check (decision in ('approved', 'rejected', 'undone')),
  comment     text check (char_length(comment) <= 500),
  created_at  timestamptz not null default now()
);
create index if not exists hr_request_approvals_request_idx on public.hr_request_approvals (request_id, created_at);

do $$ begin
  create trigger trg_hr_requests_updated_at before update on public.hr_requests
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;
do $$ begin
  create trigger trg_hr_requests_audit after update or delete on public.hr_requests
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

alter table public.hr_requests enable row level security;
alter table public.hr_request_approvals enable row level security;
revoke all on public.hr_requests, public.hr_request_approvals from anon, authenticated;

alter table public.pay_month_items
  add column if not exists request_id uuid references public.hr_requests(id) on delete set null;
comment on column public.pay_month_items.request_id is '哪張預支／津貼申請單來的;有值的只能從那張單改。';
create index if not exists pay_month_items_request_idx on public.pay_month_items (request_id) where request_id is not null;

alter table public.employees
  add column if not exists rank text not null default 'staff' check (rank in ('staff', 'lead', 'manager')),
  add column if not exists year_days numeric(4, 1) check (year_days between 0 and 366);
comment on column public.employees.rank is '身分(津貼用):staff 員工、lead 專案負責人、manager 主管。不給任何權限。';
comment on column public.employees.year_days is '近一年出勤天數,系統上線前人工填的;null = 看出勤登記。';

insert into public.pay_items (name, kind, sort_order, is_active)
values ('預支扣回', 'deduct', 205, false)
on conflict (name) do nothing;

-- 借支改走「預支薪水」申請單,目錄裡停用(舊月份照算)。有人設成每月固定就先不動,免得那筆突然不扣
update public.pay_items i set is_active = false
 where i.name = '借支' and i.is_active
   and not exists (select 1 from public.employee_pay_items e where e.item_id = i.id);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('hr-files', 'hr-files', false, 5 * 1024 * 1024,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 操作紀錄:帶金額的表要有「薪資金額」才看得到(2.59 那一版,多一張 hr_requests)
drop policy if exists audit_logs_select_staff_owner on public.audit_logs;
create policy audit_logs_select_staff_owner on public.audit_logs
  for select to authenticated
  using ((select public.has_perm((select auth.uid()), 'reports.manage'))
    and (
      table_name not in ('employee_pay_profiles', 'employee_pay_items', 'pay_month_items',
                         'employee_insurance', 'pay_slips', 'report_bonus_rules', 'hr_requests')
      or public.has_payroll_access()
    )
    -- 預支比例、津貼門檻與金額:助理也不給看
    and (
      table_name <> 'app_settings'
      or before_values ->> 'key' is distinct from 'payroll.requests'
      or public.has_payroll_access()
    ));

-- --------------------------------------------------------------------------
-- 2. 誰簽哪一關
-- --------------------------------------------------------------------------
create or replace function public.hr_signers(p_applicant uuid, p_step text)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(case p_step
    -- 會計本人申請時,用會計的身分簽第一關(後面還有兩關)
    when 'accountant' then
      (select array_agg(s.id order by s.id)
         from public.employees e
         join public.profiles s on s.id = e.id and s.is_active and s.role <> 'site_supervisor'
        where 'accountant' = any (e.duties) and e.is_active)
    when 'deputy' then
      (select array_agg(s.id order by s.id)
         from public.employees e
         join public.profiles s on s.id = e.id and s.is_active and s.role <> 'site_supervisor'
        where 'deputy' = any (e.duties) and e.is_active and e.id <> p_applicant)
    when 'owner' then
      (select array_agg(s.id order by s.id)
         from public.profiles s
        where s.role = 'owner' and s.is_active and s.id <> p_applicant)
  end, '{}'::uuid[]);
$$;

/* p_after 之後的下一關(null = 從頭)。沒有人可以簽、已經簽過的人又輪到、或那一關就是核定人自己 → 跳過 */
create or replace function public.hr_next_step(p_applicant uuid, p_after text, p_signed uuid[])
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_steps constant text[] := array['accountant', 'deputy', 'owner'];
  v_owners uuid[] := public.hr_signers(p_applicant, 'owner');
  v_signers uuid[];
  v_step text;
begin
  foreach v_step in array v_steps loop
    if p_after is not null and array_position(v_steps, v_step) <= array_position(v_steps, p_after) then continue; end if;
    if v_step = 'owner' then return v_step; end if;
    v_signers := public.hr_signers(p_applicant, v_step);
    if cardinality(v_signers) = 0 or v_signers && coalesce(p_signed, '{}') or v_signers <@ v_owners then continue; end if;
    return v_step;
  end loop;
  return null;
end $$;

/* 現在等這個人處理的單:輪到他簽的,加上核准後等會計匯款的預支。
   那一關的人都不在了(離職、停用、取消登記)→ 交給核定人 */
create or replace function public.hr_requests_waiting(p_uid uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select r.id
    from public.hr_requests r
    cross join lateral (
      select public.hr_signers(r.applicant_id, case when r.status = 'approved' then 'accountant' else r.step end) as ids
    ) s
   where (r.status = 'pending' or (r.status = 'approved' and r.kind = 'advance'))
     and (p_uid = any (s.ids)
          or (cardinality(s.ids) = 0 and p_uid = any (public.hr_signers(r.applicant_id, 'owner'))));
$$;

/* 從 p_from 往後第一個還沒結算鎖定的薪資月份 */
create or replace function public.first_open_pay_month(p_from text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_month text := p_from;
begin
  while exists (select 1 from public.pay_runs where pay_month = v_month and status = 'closed') loop
    v_month := to_char(to_date(v_month || '-01', 'YYYY-MM-DD') + interval '1 month', 'YYYY-MM');
  end loop;
  return v_month;
end $$;

-- --------------------------------------------------------------------------
-- 3. 送出 / 簽核 / 取消
-- --------------------------------------------------------------------------
/* p_data:欄位名稱跟 hr_requests 一樣。資格、上限由伺服器先算過,這裡擋「重複申請」 */
create or replace function public.submit_hr_request(p_applicant uuid, p_kind text, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.hr_requests%rowtype;
  v_id uuid;
  v_no text;
  v_prefix text;
begin
  if not exists (select 1 from public.employees e where e.id = p_applicant and e.is_active) then
    raise exception '這個帳號不在員工名冊裡' using errcode = 'YM010';
  end if;
  d := jsonb_populate_record(null::public.hr_requests, p_data);

  v_prefix := case p_kind when 'advance' then 'ADV' else 'ALW' end || to_char(now() at time zone 'Asia/Taipei', 'YYYYMMDD') || '-';
  -- 同一個人同時送兩張、兩個人同時介紹同一位、兩個人同時拿號碼:排隊
  perform pg_advisory_xact_lock(hashtext('hr_request:' || p_kind || ':' || coalesce(d.friend_id, p_applicant)::text));
  perform pg_advisory_xact_lock(hashtext('hr_request_no:' || v_prefix));

  if p_kind = 'advance' then
    if exists (select 1 from public.hr_requests r
                where r.applicant_id = p_applicant and r.kind = 'advance' and r.status in ('pending', 'approved')) then
      raise exception '已經有一張在處理，等那張結束再申請' using errcode = 'YM010';
    end if;
  elsif exists (
    select 1 from public.hr_requests r
     where r.kind = 'allowance' and r.allowance = d.allowance and r.status in ('pending', 'approved')
       and case
         when d.allowance in ('health', 'trip', 'school') then
           r.applicant_id = p_applicant and extract(year from r.event_on) = extract(year from d.event_on)
         when d.allowance = 'sport' then
           r.applicant_id = p_applicant and to_char(r.event_on, 'YYYY-MM') = to_char(d.event_on, 'YYYY-MM')
         when d.allowance = 'refer' then
           r.friend_id = d.friend_id and (r.applicant_id <> p_applicant or r.friend_stage = d.friend_stage)
         else r.applicant_id = p_applicant and r.event_on = d.event_on
       end
  ) then
    raise exception '這一項已經申請過了' using errcode = 'YM010';
  end if;

  select v_prefix || lpad((coalesce(max(split_part(form_no, '-', 2)::int), 0) + 1)::text, 2, '0')
    into v_no
    from public.hr_requests
   where form_no like v_prefix || '%';

  insert into public.hr_requests (
    form_no, kind, applicant_id, amount, step,
    reason, per, over_limit, plan, signature_path,
    allowance, event_on, receipt, proof_path, friend_id, friend_stage, note
  ) values (
    v_no, p_kind, p_applicant, d.amount, public.hr_next_step(p_applicant, null, '{}'),
    d.reason, d.per, coalesce(d.over_limit, false), d.plan, d.signature_path,
    d.allowance, d.event_on, d.receipt, d.proof_path, d.friend_id, d.friend_stage, nullif(btrim(d.note), '')
  ) returning id into v_id;
  return v_id;
end $$;

/* 回傳:approved / rejected,或下一關 accountant / deputy / owner。
   p_amount:津貼簽核當下重算的金額,比申請時少就用少的。
   津貼核准那一刻寫進加項;預支核准後等匯款,匯了才排扣款。 */
create or replace function public.decide_hr_request(
  p_id uuid,
  p_actor uuid,
  p_step text,
  p_approve boolean,
  p_comment text,
  p_amount integer,
  p_item_name text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.hr_requests%rowtype;
  v_owner boolean;
  v_signed uuid[];
  v_next text;
  v_item uuid;
  v_kind text;
  v_month text;
  v_amount integer;
begin
  select * into r from public.hr_requests where id = p_id for update;
  if not found then raise exception '找不到這張申請單' using errcode = 'YM010'; end if;
  if r.status <> 'pending' or r.step is distinct from p_step then
    raise exception '這張單剛剛已經有人處理過了，請重新整理' using errcode = 'YM010';
  end if;
  v_owner := p_actor = any (public.hr_signers(r.applicant_id, 'owner'));
  if not (v_owner or p_actor = any (public.hr_signers(r.applicant_id, r.step))) then
    raise exception '這張單現在不是輪到你簽' using errcode = 'YM010';
  end if;
  if not p_approve and char_length(btrim(coalesce(p_comment, ''))) < 2 then
    raise exception '退回要寫原因' using errcode = 'YM010';
  end if;

  insert into public.hr_request_approvals (request_id, step, approver_id, decision, comment)
  values (p_id, case when v_owner then 'owner' else r.step end, p_actor,
          case when p_approve then 'approved' else 'rejected' end, nullif(btrim(p_comment), ''));

  if not p_approve then
    update public.hr_requests set status = 'rejected', step = null, resolved_at = now() where id = p_id;
    return 'rejected';
  end if;

  v_amount := r.amount;
  if r.kind = 'allowance' and p_amount > 0 then v_amount := least(r.amount, p_amount); end if;

  if not v_owner then
    select array_agg(approver_id) into v_signed
      from public.hr_request_approvals where request_id = p_id and approver_id is not null;
    v_next := public.hr_next_step(r.applicant_id, r.step, v_signed);
    update public.hr_requests set step = v_next, amount = v_amount where id = p_id;
    return v_next;
  end if;

  if r.kind = 'allowance' then
    if coalesce(btrim(p_item_name), '') = '' then
      raise exception '沒有指定要記成哪一個加項' using errcode = 'YM010';
    end if;
    select id, kind into v_item, v_kind from public.pay_items where name = p_item_name;
    if v_item is null then
      insert into public.pay_items (name, kind, sort_order)
      values (p_item_name, 'add', 90) returning id into v_item;
    elsif v_kind <> 'add' then
      raise exception '加減項目錄裡的「%」是扣項，請先到「加減項」改成加項', p_item_name using errcode = 'YM010';
    end if;
    v_month := public.first_open_pay_month(to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM'));
    insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by, request_id)
    values (r.applicant_id, v_month, v_item, v_amount, '申請單 ' || r.form_no || ' 核准', p_actor, p_id);
  end if;
  update public.hr_requests
     set status = 'approved', step = null, resolved_at = now(), amount = v_amount, pay_month = v_month
   where id = p_id;
  return 'approved';
end $$;

/* 本人取消。預支:還沒有人簽之前;津貼:簽核中都可以 */
create or replace function public.cancel_hr_request(p_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.hr_requests r
     set status = 'cancelled', step = null, resolved_at = now()
   where r.id = p_id and r.applicant_id = p_actor and r.status = 'pending'
     and (r.kind = 'allowance' or not exists (select 1 from public.hr_request_approvals a where a.request_id = r.id));
  if not found then
    raise exception '已經有人簽過或處理完了，不能取消，請重新整理' using errcode = 'YM010';
  end if;
end $$;

-- --------------------------------------------------------------------------
-- 4. 預支:匯款、核准後退回、改這期扣款、本人已還清
-- --------------------------------------------------------------------------
/* p_rows:[{ "month", "amount", "note" }],總和要等於預支金額 */
create or replace function public.pay_hr_advance(p_id uuid, p_actor uuid, p_paid_on date, p_rows jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.hr_requests%rowtype;
  v_item uuid;
begin
  select * into r from public.hr_requests where id = p_id for update;
  if not found or r.kind <> 'advance' or r.status <> 'approved' then
    raise exception '只有核准、還沒匯款的預支可以按已匯款，請重新整理' using errcode = 'YM010';
  end if;
  if (select coalesce(sum((x ->> 'amount')::int), 0) from jsonb_array_elements(p_rows) x) <> r.amount then
    raise exception '扣回的總額跟預支金額不一樣' using errcode = 'YM010';
  end if;
  select id into v_item from public.pay_items where name = '預支扣回' and kind = 'deduct';
  if v_item is null then raise exception '加減項目錄裡沒有「預支扣回」' using errcode = 'YM010'; end if;

  insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by, request_id)
  select r.applicant_id, x.month, v_item, x.amount, x.note, p_actor, p_id
    from jsonb_to_recordset(p_rows) as x(month text, amount integer, note text);
  update public.hr_requests set status = 'paid', paid_on = p_paid_on, resolved_at = now() where id = p_id;
end $$;

create or replace function public.return_hr_advance(p_id uuid, p_actor uuid, p_comment text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if char_length(btrim(coalesce(p_comment, ''))) < 2 then
    raise exception '退回要寫原因' using errcode = 'YM010';
  end if;
  update public.hr_requests
     set status = 'rejected', resolved_at = now()
   where id = p_id and kind = 'advance' and status = 'approved';
  if not found then
    raise exception '只有核准、還沒匯款的預支可以退回，請重新整理' using errcode = 'YM010';
  end if;
  insert into public.hr_request_approvals (request_id, step, approver_id, decision, comment)
  values (p_id, 'accountant', p_actor, 'rejected', btrim(p_comment));
end $$;

/* 重排還沒鎖定的那幾期。p_left = 畫面上看到的還沒扣的總額;對不上代表中間有人改過 */
create or replace function public.move_hr_deduction(
  p_id uuid,
  p_actor uuid,
  p_left integer,
  p_rows jsonb,
  p_due integer,
  p_log jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.hr_requests%rowtype;
  v_item uuid;
  v_left integer;
begin
  select * into r from public.hr_requests where id = p_id for update;
  if not found or r.kind <> 'advance' or r.status <> 'paid' then
    raise exception '只有匯款後、還在扣回的預支可以改' using errcode = 'YM010';
  end if;
  select coalesce(sum(i.amount), 0) into v_left
    from public.pay_month_items i
   where i.request_id = p_id
     and not exists (select 1 from public.pay_runs p where p.pay_month = i.pay_month and p.status = 'closed');
  if v_left <> p_left or v_left = 0 then
    raise exception '還沒扣的金額剛剛有變，請重新整理再改' using errcode = 'YM010';
  end if;
  if (select coalesce(sum((x ->> 'amount')::int), 0) from jsonb_array_elements(p_rows) x) + p_due <> v_left then
    raise exception '重排後的總額跟還沒扣的不一樣' using errcode = 'YM010';
  end if;
  select id into v_item from public.pay_items where name = '預支扣回' and kind = 'deduct';

  delete from public.pay_month_items i
   where i.request_id = p_id
     and not exists (select 1 from public.pay_runs p where p.pay_month = i.pay_month and p.status = 'closed');
  insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by, request_id)
  select r.applicant_id, x.month, v_item, x.amount, x.note, p_actor, p_id
    from jsonb_to_recordset(p_rows) as x(month text, amount integer, note text);
  update public.hr_requests set due = due + p_due, moves = moves || p_log where id = p_id;
end $$;

create or replace function public.clear_hr_due(p_id uuid, p_actor uuid, p_log jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.hr_requests set due = 0, moves = moves || p_log
   where id = p_id and kind = 'advance' and status = 'paid' and due > 0;
  if not found then raise exception '這張已經沒有要另外還的錢了，請重新整理' using errcode = 'YM010'; end if;
end $$;

-- --------------------------------------------------------------------------
-- 5. 津貼:取消核准 → 拿掉那筆加項,回到核定人那一關。那個月鎖定了就不行(YM001)
-- --------------------------------------------------------------------------
create or replace function public.undo_hr_allowance(p_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.hr_requests%rowtype;
begin
  select * into r from public.hr_requests where id = p_id for update;
  if not found or r.kind <> 'allowance' or r.status <> 'approved' then
    raise exception '只有已核准的津貼可以取消核准，請重新整理' using errcode = 'YM010';
  end if;
  delete from public.pay_month_items where request_id = p_id;
  update public.hr_requests
     set status = 'pending', step = 'owner', resolved_at = null, pay_month = null
   where id = p_id;
  insert into public.hr_request_approvals (request_id, step, approver_id, decision)
  values (p_id, 'owner', p_actor, 'undone');
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.hr_signers(uuid, text)',
    'public.hr_next_step(uuid, text, uuid[])',
    'public.hr_requests_waiting(uuid)',
    'public.first_open_pay_month(text)',
    'public.submit_hr_request(uuid, text, jsonb)',
    'public.decide_hr_request(uuid, uuid, text, boolean, text, integer, text)',
    'public.cancel_hr_request(uuid, uuid)',
    'public.pay_hr_advance(uuid, uuid, date, jsonb)',
    'public.return_hr_advance(uuid, uuid, text)',
    'public.move_hr_deduction(uuid, uuid, integer, jsonb, integer, jsonb)',
    'public.clear_hr_due(uuid, uuid, jsonb)',
    'public.undo_hr_allowance(uuid, uuid)'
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
  ('office_staff', 'mod.requests'),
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
  ('owner', 'mod.requests'),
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
  ('reviewer', 'mod.requests'),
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
  ('site_supervisor', 'mod.requests'),
  ('site_supervisor', 'mod.schedule')
) as v(role, perm_key)
on conflict (role, perm_key) do nothing;
-- <<< role_perm_defaults:end

notify pgrst, 'reload schema';

-- --------------------------------------------------------------------------
-- 自我檢查:任一不符就整筆 rollback。後半段實際走一張預支、一張津貼,再全部撤掉
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  v_field uuid;
  v_office uuid;
  v_owner uuid;
  v_adv uuid;
  v_alw uuid;
  v_step text;
  v_adv_data constant jsonb := '{"amount":5000,"reason":"自我檢查","per":3000,"over_limit":true,"plan":[],"signature_path":"x"}';
begin
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename in ('hr_requests', 'hr_request_approvals');
  if n <> 0 then raise exception '申請單的表不該有讀取 policy,現在 % 條', n; end if;
  select count(*) into n from public.role_perm_defaults where perm_key = 'mod.requests';
  if n <> 5 then raise exception '角色預設應該有 5 列 mod.requests,現在 % 列', n; end if;
  if not exists (select 1 from storage.buckets where id = 'hr-files' and not public) then
    raise exception '證明檔的 bucket 沒有建好或是公開的';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
              and (coalesce(qual, '') || coalesce(with_check, '')) like '%hr-files%') then
    raise exception '證明檔的 bucket 不該有給登入者的規則';
  end if;

  select p.id into v_owner from public.profiles p where p.role = 'owner' and p.is_active limit 1;
  select e.id into v_office from public.employees e
    join public.profiles p on p.id = e.id and p.is_active and p.role = 'office_staff' where e.is_active limit 1;
  select e.id into v_field from public.employees e
    join public.profiles p on p.id = e.id and p.is_active and p.role = 'field_assistant' where e.is_active limit 1;
  if v_owner is null or v_office is null or v_field is null then
    raise notice '帳號不夠,略過實際演練';
    return;
  end if;

  begin
    update public.employees set duties = '{}' where cardinality(duties) > 0;
    -- 沒有登記會計、協理 → 直接到核定人
    v_adv := public.submit_hr_request(v_field, 'advance', v_adv_data);
    select step into v_step from public.hr_requests where id = v_adv;
    if v_step is distinct from 'owner' then raise exception '沒有會計、協理時應該直接到核定人,實際 %', v_step; end if;
    begin
      perform public.submit_hr_request(v_field, 'advance', v_adv_data);
      raise exception '第二張預支沒有被擋' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.cancel_hr_request(v_adv, v_field);

    -- 登記會計之後:會計本人的申請可以自己簽第一關,但簽不到最後
    update public.employees set duties = array['accountant'] where id = v_office;
    v_adv := public.submit_hr_request(v_office, 'advance', v_adv_data);
    if not exists (select 1 from public.hr_requests_waiting(v_office) w where w = v_adv) then
      raise exception '會計看不到等他簽的單';
    end if;
    v_step := public.decide_hr_request(v_adv, v_office, 'accountant', true, null, null, null);
    if v_step is distinct from 'owner' then raise exception '會計簽完應該到核定人,實際 %', v_step; end if;
    begin
      perform public.decide_hr_request(v_adv, v_office, 'owner', true, null, null, null);
      raise exception '會計簽了核定人那一關' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    v_step := public.decide_hr_request(v_adv, v_owner, 'owner', true, null, null, null);
    if v_step is distinct from 'approved' then raise exception '核定人簽完應該是核准,實際 %', v_step; end if;
    if not exists (select 1 from public.hr_requests_waiting(v_office) w where w = v_adv) then
      raise exception '核准後會計應該看得到等匯款';
    end if;

    -- 匯款 → 排扣款;改一期;總額對不上要擋
    begin
      perform public.pay_hr_advance(v_adv, v_office, '1999-01-10', '[{"month":"1999-01","amount":1,"note":""}]');
      raise exception '總額不對沒有被擋' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.pay_hr_advance(v_adv, v_office, '1999-01-10',
      '[{"month":"1999-01","amount":3000,"note":"a"},{"month":"1999-02","amount":2000,"note":"b"}]');
    perform public.move_hr_deduction(v_adv, v_office, 5000,
      '[{"month":"1999-01","amount":1000,"note":"a"},{"month":"1999-02","amount":3000,"note":"b"}]', 1000, '[{"month":"1999-01"}]');
    select count(*) into n from public.pay_month_items where request_id = v_adv;
    if n <> 2 then raise exception '重排後應該有 2 期,現在 %', n; end if;
    if (select due from public.hr_requests where id = v_adv) <> 1000 then raise exception '要另外還的金額不對'; end if;
    perform public.clear_hr_due(v_adv, v_office, '[]');

    -- 津貼:簽核當下金額變少 → 用少的;核准進加項;取消核准要拿掉
    v_alw := public.submit_hr_request(v_field, 'allowance',
      '{"amount":800,"allowance":"sport","event_on":"1999-01-05","receipt":800}');
    begin
      perform public.submit_hr_request(v_field, 'allowance',
        '{"amount":800,"allowance":"sport","event_on":"1999-01-20","receipt":800}');
      raise exception '同一個月的運動津貼沒有被擋' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    v_step := public.decide_hr_request(v_alw, v_owner, 'accountant', true, null, 500, '自我檢查津貼');
    if v_step is distinct from 'approved' then raise exception '核定人可以直接核定,實際 %', v_step; end if;
    if (select amount from public.pay_month_items where request_id = v_alw) is distinct from 500 then
      raise exception '津貼沒有照簽核當下的金額進加項';
    end if;
    perform public.undo_hr_allowance(v_alw, v_owner);
    if exists (select 1 from public.pay_month_items where request_id = v_alw) then
      raise exception '取消核准後加項還在';
    end if;

    -- 登入者:讀不到、呼叫不到
    perform set_config('request.jwt.claims', json_build_object('sub', v_field, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      perform 1 from public.hr_requests;
      raise exception '登入者讀得到申請單' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    begin
      perform public.cancel_hr_request(v_alw, v_field);
      raise exception '登入者可以直接呼叫取消' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    reset role;

    raise exception 'rollback' using errcode = 'YM000';
  exception when sqlstate 'YM000' then
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;
end $$;
