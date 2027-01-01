-- ============================================================================
-- Migration 2.69 — 線上報到、到職核定、員工基本資料、急救資料
--
-- 為什麼
--   新人的資料卡、契約、證件都是紙本,帳號、薪制、投保公司各填各的,沒有人核定過。
--   緊急聯絡人、血型這些出事時才要的資料,在工地的人手上沒有。
--
-- 做什麼
--   1. onboardings:一位錄取的人一列。產生報到連結 → 本人用手機填、上傳、看完文件簽名 → 公司審核、核薪
--      → 核定人核定(這時才開帳號)→ 人來了確認到職。沒來報到的,填的資料要刪掉。
--      open_onboarding():連結加手機末 4 碼,錯 5 次鎖住。arrive_onboarding():一次寫進名冊、薪制、職等、投保公司、證照、守則簽認。
--   2. hr_documents:勞動契約(日薪、月薪)、職務說明書、個人資料同意書的全文,一版一列。
--      ⚠ 內容不放在 repo(公開),新環境要自己從網頁貼上去。
--   3. employee_details / detail_edits:員工基本資料;本人改,會計確認才生效,舊的留著。
--   4. 身分證號碼、薪水帳戶、血型與疾病這幾欄**加密**之後才存(secret 欄位,lib/onboarding/seal.ts)。
--      金鑰在 Supabase Vault(名稱 hr_data_key),由這支建立;hr_data_key() 只有 service role 拿得到。
--      ⚠ 每日備份只備份 public schema → **備份檔裡沒有金鑰**,正式站套完要另外存一份(docs/BACKUP.md)。
--   5. private_views:誰看過別人的完整資料、急救資料。
--   6. employees 多 unit(單位)、title(職稱)。證照多放行「報到時附的,可以沒有發證日」。
--   7. 功能「報到與員工資料」(mod.onboarding):辦公室助理、審閱人、核定人;裡面看得到什麼再看是不是協理、會計。
--
-- 需先跑 2.62、2.66、2.67、2.68。先套這支、再上程式(只加不改)。重跑安全。
-- 還原:drop table private_views, detail_edits, employee_details, onboardings, hr_documents;drop 本檔的函式;
--       employees 拿掉 unit、title;刪 role_perm_defaults 的 mod.onboarding;
--       employee_certs_filed 用 2.66 那一版重建(先把沒有發證日的補上);刪 vault 的 hr_data_key。
-- ============================================================================

alter table public.employees add column if not exists unit text check (char_length(unit) <= 40);
alter table public.employees add column if not exists title text check (char_length(title) <= 40);
comment on column public.employees.unit is '單位(機電工程處、管理處…)';
comment on column public.employees.title is '職稱';

-- --------------------------------------------------------------------------
-- 1. 文件全文(勞動契約、職務說明書、個資同意書)
-- --------------------------------------------------------------------------
create table if not exists public.hr_documents (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('contract_daily', 'contract_monthly', 'job', 'privacy')),
  version       date not null,
  -- 一行一條;# 開頭的是標題。{公司} {姓名} {單位} {職稱} 會換成本人的
  body          text not null check (char_length(body) between 1 and 20000),
  published_by  uuid references public.profiles(id) on delete set null,
  published_at  timestamptz not null default now()
);
comment on table public.hr_documents is '報到時要簽的文件,一版一列、不改舊的;最新發布的那一列就是現在用的。只有 service role 讀寫。';
create index if not exists hr_documents_latest_idx on public.hr_documents (kind, published_at desc);

-- --------------------------------------------------------------------------
-- 2. 報到
-- --------------------------------------------------------------------------
create table if not exists public.onboardings (
  id               uuid primary key default gen_random_uuid(),
  full_name        text not null check (char_length(btrim(full_name)) between 1 and 60),
  company          text not null check (char_length(company) between 1 and 60),
  unit             text not null check (char_length(unit) between 1 and 40),
  title            text not null check (char_length(title) between 1 and 40),
  -- 員工名冊的職務(現場人員、工地主任、辦公室),不是帳號的角色
  job_role         public.user_role not null check (job_role in ('field_assistant', 'site_supervisor', 'office_staff')),
  rank             text not null default 'staff' check (rank in ('staff', 'lead', 'manager')),
  employment_type  text not null check (employment_type in ('daily', 'monthly')),
  phone            text not null check (phone ~ '^[0-9]{8,15}$'),
  plan_on          date not null,
  -- fill 等本人填 → review 等公司審核 → approve 等核定人核定 → arrive 等到職 → done 已到職
  -- returned 退回給本人改;no_show 沒來報到
  status           text not null default 'fill'
                   check (status in ('fill', 'returned', 'review', 'approve', 'arrive', 'done', 'no_show')),
  return_reason    text check (char_length(return_reason) <= 200),

  -- 報到連結。pass:輸對手機末 4 碼之後發給那台手機的;換連結就一起換
  token            text not null unique check (char_length(token) >= 32),
  link_to          date not null,
  tries            smallint not null default 0,
  pass             text,

  -- 本人填的。form 一般欄位;secret 加密過的(身分證、帳戶、血型疾病);files 檔案路徑
  form             jsonb not null default '{}' check (jsonb_typeof(form) = 'object'),
  secret           text,
  files            jsonb not null default '{}' check (jsonb_typeof(files) = 'object'),
  -- 看完的文件:[{ kind, id, version, read_at }]
  docs             jsonb not null default '[]' check (jsonb_typeof(docs) = 'array'),
  handbook_id      uuid references public.handbooks(id) on delete set null,
  sign_path        text,
  signed_on        date,

  -- 公司核定
  amount           integer check (amount between 1 and 10000000),
  role             public.user_role check (role <> 'owner'),
  grade            smallint check (grade between 1 and 8),
  insured_company  text check (char_length(insured_company) between 1 and 60),
  username         text,
  proposed_by      uuid references public.profiles(id) on delete set null,
  proposed_on      date,
  approved_by      uuid references public.profiles(id) on delete set null,
  approved_on      date,

  account_id       uuid references public.profiles(id) on delete set null,
  employee_id      uuid references public.employees(id) on update cascade on delete set null,
  hired_on         date,
  -- 加保辦好的日期 { labor, health, pension }
  insurance        jsonb not null default '{}' check (jsonb_typeof(insurance) = 'object'),

  created_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint onboardings_signed check (status in ('fill', 'returned', 'no_show') or (signed_on is not null and sign_path is not null)),
  constraint onboardings_proposed check (status not in ('approve', 'arrive', 'done')
    or (amount is not null and role is not null and insured_company is not null and username is not null and proposed_on is not null
        and (employment_type = 'monthly' or grade is not null))),
  constraint onboardings_approved check (status not in ('arrive', 'done') or approved_on is not null),
  constraint onboardings_done check ((status = 'done') = (hired_on is not null))
);
comment on table public.onboardings is '錄取到到職。有證件、薪水 → 只有 service role 讀寫。';
create index if not exists onboardings_open_idx on public.onboardings (status) where status not in ('done', 'no_show');
create index if not exists onboardings_employee_idx on public.onboardings (employee_id);
create index if not exists onboardings_account_idx on public.onboardings (account_id) where status = 'arrive';
do $$ begin
  create trigger trg_onboardings_updated_at before update on public.onboardings
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;

-- --------------------------------------------------------------------------
-- 3. 員工基本資料、本人送的更新、看過的紀錄
-- --------------------------------------------------------------------------
create table if not exists public.employee_details (
  employee_id  uuid primary key references public.employees(id) on update cascade on delete cascade,
  form         jsonb not null default '{}' check (jsonb_typeof(form) = 'object'),
  secret       text,
  files        jsonb not null default '{}' check (jsonb_typeof(files) = 'object'),
  updated_at   timestamptz not null default now()
);
comment on table public.employee_details is '員工基本資料。secret 是加密過的。只有 service role 讀寫;改的人走 detail_edits。';

create table if not exists public.detail_edits (
  id            uuid primary key default gen_random_uuid(),
  employee_id   uuid not null references public.employees(id) on update cascade on delete cascade,
  -- 只放有改的欄位;old_* 是改之前的
  next_form     jsonb not null default '{}',
  next_secret   text,
  old_form      jsonb not null default '{}',
  old_secret    text,
  -- 哪幾個加密欄位有改(畫面只寫「有更新」)
  secret_keys   text[] not null default '{}',
  files         jsonb not null default '{}',
  status        text not null default 'review' check (status in ('review', 'done', 'rejected')),
  reason        text check (char_length(reason) <= 100),
  submitted_on  date not null,
  decided_by    uuid references public.profiles(id) on delete set null,
  decided_on    date,
  created_at    timestamptz not null default now(),
  constraint detail_edits_decided check ((status = 'review') = (decided_on is null))
);
create unique index if not exists detail_edits_one_open_idx on public.detail_edits (employee_id) where status = 'review';
create index if not exists detail_edits_employee_idx on public.detail_edits (employee_id, created_at desc);

create table if not exists public.private_views (
  id             uuid primary key default gen_random_uuid(),
  viewer_id      uuid references public.profiles(id) on delete set null,
  employee_id    uuid references public.employees(id) on update cascade on delete cascade,
  onboarding_id  uuid references public.onboardings(id) on delete cascade,
  -- sos 急救資料、card 完整號碼與證件
  what           text not null check (what in ('sos', 'card')),
  viewed_at      timestamptz not null default now(),
  constraint private_views_whose check (num_nonnulls(employee_id, onboarding_id) = 1)
);
create index if not exists private_views_employee_idx on public.private_views (employee_id, viewed_at desc);
create index if not exists private_views_onboarding_idx on public.private_views (onboarding_id, viewed_at desc);

alter table public.hr_documents enable row level security;
alter table public.onboardings enable row level security;
alter table public.employee_details enable row level security;
alter table public.detail_edits enable row level security;
alter table public.private_views enable row level security;
revoke all on public.hr_documents, public.onboardings, public.employee_details, public.detail_edits, public.private_views
  from anon, authenticated;

-- 報到時附的證照、職安卡只有檔案和有效期限,沒有發證日
alter table public.employee_certs drop constraint if exists employee_certs_filed;
alter table public.employee_certs add constraint employee_certs_filed check (
  status not in ('review', 'filed') or (cardinality(files) > 0 and (got_on is not null or (not trained and status = 'filed'))));

-- --------------------------------------------------------------------------
-- 4. 加密用的金鑰(已經有就不動)
-- --------------------------------------------------------------------------
do $$ begin
  if not exists (select 1 from vault.secrets where name = 'hr_data_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'base64'), 'hr_data_key', '員工個資加密用');
  end if;
end $$;

create or replace function public.hr_data_key()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'hr_data_key';
$$;

-- --------------------------------------------------------------------------
-- 5. 報到的動作
-- --------------------------------------------------------------------------
/* 打開報到連結:{ id, pass } 或 { error: 'gone' | 'sent' | 'locked' | 'wrong', left }。
   錯的次數在這裡加(同一列先鎖住),換手機、同時試都一起算 */
create or replace function public.open_onboarding(p_token text, p_last4 text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.onboardings%rowtype;
begin
  select * into o from public.onboardings where token = p_token for update;
  if not found or o.link_to < (now() at time zone 'Asia/Taipei')::date then return '{"error":"gone"}'; end if;
  if o.status not in ('fill', 'returned') then return '{"error":"sent"}'; end if;
  if o.tries >= 5 then return '{"error":"locked"}'; end if;
  if p_last4 is distinct from right(o.phone, 4) then
    update public.onboardings set tries = tries + 1 where id = o.id;
    return jsonb_build_object('error', case when o.tries >= 4 then 'locked' else 'wrong' end, 'left', 4 - o.tries);
  end if;
  update public.onboardings
     set tries = 0, pass = coalesce(pass, encode(extensions.gen_random_bytes(24), 'hex'))
   where id = o.id returning pass into o.pass;
  return jsonb_build_object('id', o.id, 'pass', o.pass);
end $$;

/* 確認到職:一次寫進名冊、薪制、職等、投保公司、基本資料、證照、守則簽認。
   p_certs:[{ kind, name, exp_on, files }](程式照本人附的檔案組好)*/
create or replace function public.arrive_onboarding(p_id uuid, p_actor uuid, p_hired_on date, p_certs jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.onboardings%rowtype;
begin
  select * into o from public.onboardings where id = p_id for update;
  if not found or o.status <> 'arrive' then
    raise exception '這一筆剛剛已經有人處理過了，請重新整理' using errcode = 'YM010';
  end if;
  if p_hired_on > (now() at time zone 'Asia/Taipei')::date then
    raise exception '人來了才能確認到職' using errcode = 'YM010';
  end if;
  if public.closed_month_in(p_hired_on, p_hired_on) is not null then
    raise exception '% 月的薪水已經鎖定，到職日要在還沒鎖定的月份', extract(month from p_hired_on) using errcode = 'YM010';
  end if;
  if o.account_id is null then
    raise exception '這個人的帳號已經不在了，請退回重新核定' using errcode = 'YM010';
  end if;
  if exists (select 1 from public.employees where id = o.account_id) then
    raise exception '這個帳號已經連到別的員工' using errcode = 'YM010';
  end if;

  insert into public.employees (id, full_name, role, company, phone, hired_on, rank, unit, title)
  values (o.account_id, o.full_name, o.job_role, o.company, coalesce(nullif(o.form ->> 'phone', ''), o.phone), p_hired_on, o.rank, o.unit, o.title);
  insert into public.employee_pay_profiles (user_id, employment_type, amount, effective_from, note, created_by)
  values (o.account_id, o.employment_type, o.amount, p_hired_on, '到職', p_actor);
  insert into public.insured_companies (employee_id, from_on, company, created_by)
  values (o.account_id, p_hired_on, o.insured_company, p_actor);
  if o.employment_type = 'daily' then
    insert into public.grade_changes (employee_id, from_grade, to_grade, reason, status, proposed_by, proposed_on, decided_by, decided_on)
    values (o.account_id, null, o.grade, '到職時核定', 'approved', o.proposed_by, o.proposed_on, o.approved_by, o.approved_on);
  end if;
  insert into public.employee_details (employee_id, form, secret, files)
  values (o.account_id, o.form - 'certs', o.secret,
          jsonb_strip_nulls(jsonb_build_object('photo', o.files -> 'photo', 'id1', o.files -> 'id1', 'id2', o.files -> 'id2',
                                               'id3', o.files -> 'id3', 'book', o.files -> 'book')));
  insert into public.employee_certs (employee_id, kind, name, exp_on, files, status, created_by, confirmed_by, confirmed_on)
  select o.account_id, c ->> 'kind', c ->> 'name', (c ->> 'exp_on')::date,
         array(select jsonb_array_elements_text(c -> 'files')), 'filed', o.account_id, p_actor, (now() at time zone 'Asia/Taipei')::date
    from jsonb_array_elements(coalesce(p_certs, '[]')) as c;
  if o.handbook_id is not null then
    insert into public.handbook_signs (handbook_id, employee_id, signed_on, sign_path)
    values (o.handbook_id, o.account_id, o.signed_on, o.sign_path)
    on conflict do nothing;
  end if;
  -- 個資搬到員工基本資料了,報到這邊不留第二份
  update public.onboardings
     set status = 'done', hired_on = p_hired_on, employee_id = o.account_id, pass = null, form = '{}', secret = null, files = '{}'
   where id = p_id;
  return o.account_id;
end $$;

/* 本人送的更新生效。加密欄位由程式解開、合併、再加密之後傳進來(資料庫不碰明文)。
   p_seen:程式讀到的那一版;中間有人改過就不寫 */
create or replace function public.confirm_detail_edit(p_id uuid, p_actor uuid, p_secret text, p_seen timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.detail_edits%rowtype;
  v_at timestamptz;
  v_today date := (now() at time zone 'Asia/Taipei')::date;
  v_phone text;
begin
  select * into e from public.detail_edits where id = p_id for update;
  if not found or e.status <> 'review' then
    raise exception '這一筆剛剛已經有人處理過了，請重新整理' using errcode = 'YM010';
  end if;
  select updated_at into v_at from public.employee_details where employee_id = e.employee_id for update;
  if v_at is distinct from p_seen then
    raise exception '這個人的資料剛剛有變動，請重新整理再確認' using errcode = 'YM010';
  end if;
  insert into public.employee_details (employee_id, form, secret, files)
  values (e.employee_id, e.next_form, p_secret, e.files - 'osh')
  on conflict (employee_id) do update
     set form = employee_details.form || excluded.form, secret = excluded.secret,
         files = employee_details.files || excluded.files, updated_at = clock_timestamp();
  v_phone := nullif(e.next_form ->> 'phone', '');
  if v_phone is not null then
    update public.employees set phone = v_phone where id = e.employee_id;
    update public.profiles set phone = v_phone where id = e.employee_id;
  end if;
  if e.files ? 'osh' then
    insert into public.employee_certs (employee_id, kind, name, files, status, created_by, confirmed_by, confirmed_on)
    values (e.employee_id, 'cert', left(e.next_form ->> 'osh', 40) || '（一般安全衛生訓練 6 小時）', array[e.files ->> 'osh'],
            'filed', e.employee_id, p_actor, v_today);
  end if;
  update public.detail_edits set status = 'done', decided_by = p_actor, decided_on = v_today where id = p_id;
end $$;

/* 導覽列的數字。review 等審核的報到(有登記協理算協理的,沒有才算會計);approve 等核定;
   arrive 預定到職日到了還沒確認;insurance 到職了還沒辦完加保;edits 員工送的資料更新。
   沒有登記會計時,會計的事算給核定人 */
create or replace function public.onboarding_todo(p_uid uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with who as (
    select public.hr_signers('00000000-0000-0000-0000-000000000000', 'deputy') as deputies,
           public.hr_signers('00000000-0000-0000-0000-000000000000', 'accountant') as accountants,
           public.hr_signers('00000000-0000-0000-0000-000000000000', 'owner') as owners
  ), me as (
    select p_uid = any (w.owners) as owner,
           p_uid = any (case when cardinality(w.accountants) > 0 then w.accountants else w.owners end) as office,
           p_uid = any (case when cardinality(w.deputies) > 0 then w.deputies
                             when cardinality(w.accountants) > 0 then w.accountants else w.owners end) as reviewer
      from who w
  )
  select jsonb_build_object(
    'review', case when me.reviewer then (select count(*) from public.onboardings where status = 'review') else 0 end,
    'approve', case when me.owner then (select count(*) from public.onboardings where status = 'approve') else 0 end,
    'arrive', case when me.office then (select count(*) from public.onboardings
        where status = 'arrive' and plan_on <= (now() at time zone 'Asia/Taipei')::date) else 0 end,
    'insurance', case when me.office then (select count(*) from public.onboardings o
        join public.employees e on e.id = o.employee_id and e.is_active
       where o.status = 'done' and not (o.insurance ?& array['labor', 'health', 'pension'])) else 0 end,
    'edits', case when me.office then (select count(*) from public.detail_edits d
        join public.employees e on e.id = d.employee_id and e.is_active where d.status = 'review') else 0 end)
  from me;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.hr_data_key()',
    'public.open_onboarding(text, text)',
    'public.arrive_onboarding(uuid, uuid, date, jsonb)',
    'public.confirm_detail_edit(uuid, uuid, text, timestamptz)',
    'public.onboarding_todo(uuid)'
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
  ('office_staff', 'mod.day-check'),
  ('office_staff', 'mod.field-reports'),
  ('office_staff', 'mod.leaves'),
  ('office_staff', 'mod.leaving'),
  ('office_staff', 'mod.logs'),
  ('office_staff', 'mod.me'),
  ('office_staff', 'mod.messages'),
  ('office_staff', 'mod.onboarding'),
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
  ('owner', 'mod.onboarding'),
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
  ('reviewer', 'mod.onboarding'),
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
-- 自我檢查:任一不符就整筆 rollback。後半段實際走一位新人,再全部撤掉
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  v_owner uuid;
  v_new uuid;
  v_id uuid;
  v_edit uuid;
  r jsonb;
  v_today date := (now() at time zone 'Asia/Taipei')::date;
begin
  select count(*) into n from pg_policies where schemaname = 'public'
    and tablename in ('hr_documents', 'onboardings', 'employee_details', 'detail_edits', 'private_views');
  if n <> 0 then raise exception '報到與個資的表不該有讀取 policy,現在 % 條', n; end if;
  select count(*) into n from public.role_perm_defaults where perm_key = 'mod.onboarding';
  if n <> 3 then raise exception '角色預設應該有 3 列 mod.onboarding,現在 % 列', n; end if;
  if char_length(public.hr_data_key()) <> 44 then raise exception '加密金鑰沒有建好'; end if;

  select p.id into v_owner from public.profiles p where p.role = 'owner' and p.is_active limit 1;
  -- 借一個不在員工名冊裡的帳號當新人
  select p.id into v_new from public.profiles p
   where p.role = 'reviewer' and not exists (select 1 from public.employees e where e.id = p.id) limit 1;
  if v_owner is null or v_new is null then
    raise notice '帳號不夠,略過實際演練';
    return;
  end if;

  begin
    insert into public.onboardings (full_name, company, unit, title, job_role, employment_type, phone, plan_on, token, link_to)
    values ('自我檢查', '甲', '乙', '丙', 'field_assistant', 'daily', '0900001234', v_today, repeat('x', 48), v_today) returning id into v_id;
    for i in 1..4 loop
      r := public.open_onboarding(repeat('x', 48), '0000');
      if r ->> 'error' <> 'wrong' or (r ->> 'left')::int <> 5 - i then raise exception '第 % 次打錯的結果不對:%', i, r; end if;
    end loop;
    if public.open_onboarding(repeat('x', 48), '0000') ->> 'error' <> 'locked'
       or public.open_onboarding(repeat('x', 48), '1234') ->> 'error' <> 'locked' then
      raise exception '錯 5 次沒有鎖住';
    end if;
    update public.onboardings set tries = 0 where id = v_id;
    r := public.open_onboarding(repeat('x', 48), '1234');
    if r ->> 'id' <> v_id::text or char_length(r ->> 'pass') <> 48
       or public.open_onboarding(repeat('x', 48), '1234') ->> 'pass' <> r ->> 'pass' then
      raise exception '輸對了卻打不開:%', r;
    end if;
    begin
      update public.onboardings set status = 'review' where id = v_id;
      raise exception '沒簽名也能送出' using errcode = 'YM099';
    exception when check_violation then null; end;
    update public.onboardings set status = 'review', signed_on = v_today, sign_path = 'x',
           form = '{"phone":"0911222333","addr":"某地","certs":[]}', secret = 's1', files = '{"photo":"p","osh":"o"}' where id = v_id;
    if public.open_onboarding(repeat('x', 48), '1234') ->> 'error' <> 'sent' then raise exception '送出之後連結還能用'; end if;
    begin
      update public.onboardings set status = 'approve', amount = 1, role = 'field_assistant', insured_company = '甲',
             username = 'x', proposed_on = v_today where id = v_id;
      raise exception '日薪沒選職等也能送核定' using errcode = 'YM099';
    exception when check_violation then null; end;
    update public.onboardings set status = 'approve', amount = 1, role = 'field_assistant', insured_company = '甲', grade = 2,
           username = 'x', proposed_on = v_today where id = v_id;
    if (public.onboarding_todo(v_owner) ->> 'approve')::int < 1 then raise exception '核定人看不到等核定的'; end if;
    begin
      perform public.arrive_onboarding(v_id, v_owner, v_today, '[]');
      raise exception '還沒核定就能到職' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    update public.onboardings set status = 'arrive', approved_on = v_today, approved_by = v_owner, account_id = v_new where id = v_id;
    begin
      perform public.arrive_onboarding(v_id, v_owner, v_today + 1, '[]');
      raise exception '明天才來的也能確認到職' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    if public.closed_month_in(v_today, v_today) is null then
      perform public.arrive_onboarding(v_id, v_owner, v_today,
        '[{"kind":"cert","name":"自我檢查","exp_on":null,"files":["o"]}]');
      if not exists (select 1 from public.employees e where e.id = v_new and e.hired_on = v_today and e.phone = '0911222333' and e.title = '丙')
         or not exists (select 1 from public.employee_pay_profiles p where p.user_id = v_new and p.amount = 1 and p.effective_from = v_today)
         or not exists (select 1 from public.grade_changes g where g.employee_id = v_new and g.to_grade = 2 and g.status = 'approved')
         or not exists (select 1 from public.insured_companies c where c.employee_id = v_new and c.company = '甲')
         or not exists (select 1 from public.employee_certs c where c.employee_id = v_new and c.status = 'filed')
         or not exists (select 1 from public.employee_details d where d.employee_id = v_new and d.secret = 's1' and d.files = '{"photo":"p"}') then
        raise exception '到職之後有資料沒寫進去';
      end if;
      if not exists (select 1 from public.onboardings o where o.id = v_id and o.status = 'done' and o.form = '{}' and o.secret is null and o.files = '{}') then
        raise exception '到職之後報到單上還留著個資';
      end if;
      begin
        perform public.arrive_onboarding(v_id, v_owner, v_today, '[]');
        raise exception '同一筆到職了兩次' using errcode = 'YM099';
      exception when sqlstate 'YM010' then null; end;

      -- 本人改資料 → 會計確認
      insert into public.detail_edits (employee_id, next_form, secret_keys, files, submitted_on)
      values (v_new, '{"phone":"0922333444","osh":"台灣職安卡"}', '{account}', '{"book":"b2","osh":"o2"}', v_today) returning id into v_edit;
      begin
        insert into public.detail_edits (employee_id, submitted_on) values (v_new, v_today);
        raise exception '一個人可以同時送兩份更新' using errcode = 'YM099';
      exception when unique_violation then null; end;
      begin
        perform public.confirm_detail_edit(v_edit, v_owner, 's2', now() - interval '1 day');
        raise exception '拿舊的資料也能確認' using errcode = 'YM099';
      exception when sqlstate 'YM010' then null; end;
      perform public.confirm_detail_edit(v_edit, v_owner, 's2', (select updated_at from public.employee_details where employee_id = v_new));
      if not exists (select 1 from public.employee_details d where d.employee_id = v_new and d.secret = 's2'
                       and d.form ->> 'addr' = '某地' and d.form ->> 'phone' = '0922333444' and d.files = '{"photo":"p","book":"b2"}')
         or not exists (select 1 from public.employees e where e.id = v_new and e.phone = '0922333444')
         or (select count(*) from public.employee_certs c where c.employee_id = v_new) <> 2 then
        raise exception '確認之後資料沒有更新';
      end if;
    end if;

    -- 登入者:讀不到、呼叫不到
    perform set_config('request.jwt.claims', json_build_object('sub', v_new, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      perform 1 from public.onboardings;
      raise exception '登入者讀得到報到資料' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    begin
      perform 1 from public.employee_details;
      raise exception '登入者讀得到員工基本資料' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    begin
      perform public.hr_data_key();
      raise exception '登入者拿得到金鑰' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    begin
      perform public.open_onboarding('x', 'x');
      raise exception '登入者可以直接試報到連結' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    reset role;

    raise exception 'rollback' using errcode = 'YM000';
  exception when sqlstate 'YM000' then
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;
end $$;
