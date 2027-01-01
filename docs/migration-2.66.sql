-- ============================================================================
-- Migration 2.66 — 證照、公司出錢進修、員工守則簽認
--
-- 為什麼
--   證照、結訓證書散在紙本和手機裡,到期沒人記得;公司出錢送訓沒有約定書,離職時才發現沒得談。
--   員工守則只有新人簽過,改版之後沒有辦法知道誰看過。
--
-- 做什麼
--   1. employee_certs:證照、結訓證書、體格檢查報告。本人上傳 → 會計確認才算數;公司送訓的也在這張表
--      (費用、約定服務幾年、本人簽約定書的日期與簽名)。**法定訓練、一般在職訓練不能約定服務期間**(bound = false)。
--   2. handbooks / handbook_signs:守則全文存在資料庫、在網頁上改;發布新版 = 每個人重新簽。
--      ⚠ 守則內容不放在 repo(公開),新環境要自己從網頁貼上去。
--   3. close_leaving 多一項「進修費用繳回」:沒做滿約定的服務期間,照還沒做滿的比例排進最後一個月的扣項。
--      set_leaving_train:改成這個月扣多少(其餘本人另外還)、或公司的原因離職不用繳回。
--   4. 三張新表登入者的連線完全讀不到,只有 service role;證照的操作紀錄帶費用 → 要有「薪資金額」才看得到。
--
-- 需先跑 2.62、2.63、2.65。先套這支、再上程式(只加不改;舊程式照樣能結清離職)。重跑安全。
-- 還原:drop table handbook_signs, handbooks, employee_certs;drop 本檔的 certs_todo、set_leaving_train;
--       close_leaving 與 audit_logs 的 policy 用 2.63 那一版重建;刪 role_perm_defaults 的 mod.certs。
-- ============================================================================

-- --------------------------------------------------------------------------
-- 1. 證照與送訓
-- --------------------------------------------------------------------------
create table if not exists public.employee_certs (
  id             uuid primary key default gen_random_uuid(),
  employee_id    uuid not null references public.employees(id) on update cascade on delete cascade,
  -- cert 證照 / course 結訓證書 / health 體格檢查報告(只有本人、會計、核定人看得到)
  kind           text not null check (kind in ('cert', 'course', 'health')),
  name           text not null check (char_length(name) between 1 and 60),
  cert_no        text not null default '' check (char_length(cert_no) <= 40),
  got_on         date,
  exp_on         date,
  -- hr-files 裡的路徑,最多 3 個(正面、反面…)
  files          text[] not null default '{}' check (cardinality(files) <= 3),
  -- sign 等本人簽約定書 → upload 等上傳 → review 等會計確認 → filed 已歸檔;rejected 會計退回,本人重傳
  status         text not null check (status in ('sign', 'upload', 'review', 'filed', 'rejected')),
  reject_reason  text check (char_length(reject_reason) <= 100),

  -- 公司送訓
  trained        boolean not null default false,
  due_on         date,
  cost           integer not null default 0 check (cost between 0 and 10000000),
  bound          boolean not null default false,
  years          smallint not null default 0 check (years between 0 and 20),
  agreed_on      date,
  sign_path      text,

  -- 到期提醒發過了(記那時候的到期日;改了到期日會再提醒一次)
  reminded_for   date,
  created_by     uuid references public.profiles(id) on delete set null,
  confirmed_by   uuid references public.profiles(id) on delete set null,
  confirmed_on   date,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint employee_certs_dates check (exp_on is null or got_on is null or exp_on >= got_on),
  constraint employee_certs_filed check (status not in ('review', 'filed') or (got_on is not null and cardinality(files) > 0)),
  constraint employee_certs_bound check (not bound or (trained and cost > 0 and years > 0)),
  constraint employee_certs_agreed check ((agreed_on is null) = (sign_path is null)),
  -- 有約定服務期間的,沒簽約定書不能往下走
  constraint employee_certs_sign check ((status = 'sign') = (bound and agreed_on is null))
);
comment on table public.employee_certs is
  '員工的證照與公司送訓。本人上傳、會計確認。只有 service role 讀寫。';
create index if not exists employee_certs_employee_idx on public.employee_certs (employee_id);
create index if not exists employee_certs_open_idx on public.employee_certs (status) where status <> 'filed';
create index if not exists employee_certs_exp_idx on public.employee_certs (exp_on) where status = 'filed' and exp_on is not null;

do $$ begin
  create trigger trg_employee_certs_updated_at before update on public.employee_certs
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;
do $$ begin
  create trigger trg_employee_certs_audit after update or delete on public.employee_certs
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

-- --------------------------------------------------------------------------
-- 2. 員工守則
-- --------------------------------------------------------------------------
/* 一版一列,不改舊的;最新發布的那一列就是現在的守則 */
create table if not exists public.handbooks (
  id            uuid primary key default gen_random_uuid(),
  version       date not null,
  -- 一行一條;# 開頭的是標題(重新編號)
  body          text not null check (char_length(body) between 1 and 20000),
  -- 這次改了什麼,員工簽之前看得到
  changes       text not null default '' check (char_length(changes) <= 300),
  published_by  uuid references public.profiles(id) on delete set null,
  published_at  timestamptz not null default now()
);
create index if not exists handbooks_latest_idx on public.handbooks (published_at desc);

create table if not exists public.handbook_signs (
  handbook_id  uuid not null references public.handbooks(id) on delete cascade,
  employee_id  uuid not null references public.employees(id) on update cascade on delete cascade,
  signed_on    date not null,
  sign_path    text,
  -- 沒有帳號的人簽紙本,會計登記
  entered_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  primary key (handbook_id, employee_id),
  constraint handbook_signs_how check (sign_path is not null or entered_by is not null)
);

alter table public.employee_certs enable row level security;
alter table public.handbooks enable row level security;
alter table public.handbook_signs enable row level security;
revoke all on public.employee_certs, public.handbooks, public.handbook_signs from anon, authenticated;

-- 操作紀錄:帶金額的表要有「薪資金額」才看得到(2.63 那一版,多一張 employee_certs)
drop policy if exists audit_logs_select_staff_owner on public.audit_logs;
create policy audit_logs_select_staff_owner on public.audit_logs
  for select to authenticated
  using ((select public.has_perm((select auth.uid()), 'reports.manage'))
    and (
      table_name not in ('employee_pay_profiles', 'employee_pay_items', 'pay_month_items',
                         'employee_insurance', 'pay_slips', 'report_bonus_rules', 'hr_requests', 'leavings',
                         'employee_certs')
      or public.has_payroll_access()
    )
    and (
      table_name <> 'app_settings'
      or coalesce(before_values ->> 'key', '') not in
         ('payroll.requests', 'payroll.training', 'payroll.leave_pay_ratios', 'payroll.leave_limits')
      or public.has_payroll_access()
    ));

/* 導覽列的數字:mine 自己要處理的(簽約定書、上傳、退回重傳),handbook 守則還沒簽,review 等我確認的。
   核定人不用簽守則。沒有登記會計時,等確認的算給核定人 */
create or replace function public.certs_todo(p_uid uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'mine', (select count(*) from public.employee_certs c
              where c.employee_id = p_uid and c.status in ('sign', 'upload', 'rejected')),
    'handbook', exists (
      select 1 from (select h.id from public.handbooks h order by h.published_at desc limit 1) h
        join public.employees e on e.id = p_uid and e.is_active and e.role <> 'owner'
       where not exists (select 1 from public.handbook_signs s where s.handbook_id = h.id and s.employee_id = p_uid)),
    'review', case when p_uid = any (
        case when cardinality(s.accountants) > 0 then s.accountants
             else public.hr_signers('00000000-0000-0000-0000-000000000000', 'owner') end)
      then (select count(*) from public.employee_certs c
              join public.employees e on e.id = c.employee_id and e.is_active
             where c.status = 'review')
      else 0 end)
  from (select public.hr_signers(p_uid, 'accountant') as accountants) s;
$$;

-- --------------------------------------------------------------------------
-- 3. 離職:進修費用繳回
-- --------------------------------------------------------------------------
-- 公司的原因離職(資遣、歇業)不用繳回
alter table public.leavings add column if not exists train_waived boolean not null default false;

/* p_pay:{ annual_days, annual, comp_hours, comp, comp_lines, comp_seen, cuts: [{ month, amount, days }],
   train: { total, rows: [{ id, name, back }] } } */
create or replace function public.close_leaving(p_id uuid, p_actor uuid, p_pay jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.leavings%rowtype;
  r record;
  v_month text;
  v_left integer;
  v_item uuid;
  v_items jsonb := '[]';
  v_advances jsonb := '[]';
  v_on text := to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM-DD');
  v_note text;
  v_train jsonb := case when jsonb_typeof(p_pay -> 'train') = 'object' then p_pay -> 'train' end;
begin
  select * into l from public.leavings where id = p_id for update;
  if not found or l.status <> 'open' then
    raise exception '這張單剛剛已經有人處理過了，請重新整理' using errcode = 'YM010';
  end if;
  v_month := public.first_open_pay_month(to_char(l.last_on, 'YYYY-MM'));
  v_note := '離職結清 ' || l.form_no;

  update public.employees set is_active = false, left_on = l.last_on where id = l.employee_id;
  -- 核定人的帳號不在這裡關
  update public.profiles set is_active = false where id = l.employee_id and role <> 'owner';

  -- 還在簽核、還沒匯款的申請:退回
  for r in
    update public.hr_requests set status = 'rejected', step = null, resolved_at = now()
     where applicant_id = l.employee_id and (status = 'pending' or (status = 'approved' and kind = 'advance'))
    returning id
  loop
    insert into public.hr_request_approvals (request_id, step, approver_id, decision, comment)
    values (r.id, 'accountant', p_actor, 'rejected', '已離職');
  end loop;

  -- 還在簽核、離職之後才開始的假單不用簽了
  update public.leave_requests set status = 'cancelled', current_step = null, cancelled_at = now()
   where applicant_id = l.employee_id and status = 'pending'
     and (start_at at time zone 'Asia/Taipei')::date > l.last_on;

  -- 沒扣完的預支:集中到最後一個月一次扣
  for r in select h.id from public.hr_requests h
            where h.applicant_id = l.employee_id and h.kind = 'advance' and h.status = 'paid' for update
  loop
    with gone as (
      delete from public.pay_month_items i
       where i.request_id = r.id
         and not exists (select 1 from public.pay_runs p where p.pay_month = i.pay_month and p.status = 'closed')
      returning i.amount
    ) select coalesce(sum(amount), 0) into v_left from gone;
    continue when v_left = 0;
    insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by, request_id)
    values (l.employee_id, v_month, public.pay_item_named('預支扣回', 'deduct'), v_left, '離職，剩下的一次扣回', p_actor, r.id);
    v_advances := v_advances || jsonb_build_object('id', r.id, 'amount', v_left);
  end loop;

  -- 未清物的扣款跟著最後一個月走(記了之後又改最後上班日的話)
  update public.pay_month_items i set pay_month = v_month
   where i.id = l.debt_item_id and i.pay_month <> v_month
     and not exists (select 1 from public.pay_runs p where p.pay_month = i.pay_month and p.status = 'closed');

  if (p_pay ->> 'annual')::int > 0 then
    insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by)
    values (l.employee_id, v_month, public.pay_item_named('未休特休工資', 'add'), (p_pay ->> 'annual')::int,
            (p_pay ->> 'annual_days') || ' 天，' || v_note, p_actor)
    returning id into v_item;
    v_items := v_items || to_jsonb(v_item);
  end if;
  if (p_pay ->> 'comp')::int > 0 then
    v_item := public.settle_comp(l.employee_id, v_month, (p_pay ->> 'comp')::int,
      '補休 ' || (p_pay ->> 'comp_hours') || ' 小時，照加班那天的標準，' || v_note,
      p_pay -> 'comp_lines', (p_pay ->> 'comp_hours')::numeric, p_actor, (p_pay ->> 'comp_seen')::int);
    v_items := v_items || to_jsonb(v_item);
  end if;
  for r in select * from jsonb_to_recordset(coalesce(p_pay -> 'cuts', '[]')) as x(month text, amount integer, days numeric) loop
    insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by)
    values (l.employee_id, r.month, public.pay_item_named('曠職扣薪', 'deduct'), r.amount, '曠職 ' || r.days || ' 天', p_actor)
    returning id into v_item;
    v_items := v_items || to_jsonb(v_item);
  end loop;

  -- 公司出錢進修,約定的服務期間還沒做滿(本人簽過約定書才會有)
  if (v_train ->> 'total')::int > 0 then
    insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by)
    values (l.employee_id, v_month, public.pay_item_named('進修費用繳回', 'deduct'), (v_train ->> 'total')::int,
            left((select string_agg(x ->> 'name', '、') from jsonb_array_elements(v_train -> 'rows') x), 100), p_actor)
    returning id into v_item;
    v_items := v_items || to_jsonb(v_item);
    v_train := v_train || jsonb_build_object('cut', (v_train ->> 'total')::int, 'item', v_item);
  end if;

  update public.leavings
     set status = 'left', left_at = now(),
         settled = (p_pay - 'comp_lines' - 'comp_seen' - 'train')
                   || jsonb_build_object('month', v_month, 'on', v_on, 'items', v_items, 'advances', v_advances, 'train', v_train)
   where id = p_id;
end $$;

/* 還沒離職:只記要不要繳回。已經離職:改這個月扣多少(其餘本人另外還)、記另外還清的日期。
   那個月已經鎖定 → 改不了(guard_closed_pay_month 會擋) */
create or replace function public.set_leaving_train(p_id uuid, p_actor uuid, p_waived boolean, p_cut integer, p_repaid_on date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.leavings%rowtype;
  t jsonb;
  v_cut integer := case when p_waived then 0 else p_cut end;
  v_item uuid;
  v_items jsonb;
begin
  select * into l from public.leavings where id = p_id for update;
  if not found or l.status = 'withdrawn' then
    raise exception '這張單剛剛已經有人處理過了，請重新整理' using errcode = 'YM010';
  end if;
  if l.status = 'open' then
    update public.leavings set train_waived = p_waived where id = p_id;
    return;
  end if;
  t := l.settled -> 'train';
  if jsonb_typeof(t) is distinct from 'object' then
    raise exception '這個人沒有要繳回的進修費用' using errcode = 'YM010';
  end if;
  if v_cut is null or v_cut < 0 or v_cut > (t ->> 'total')::int then
    raise exception '扣的金額要在 0 到 % 之間', t ->> 'total' using errcode = 'YM010';
  end if;
  v_items := l.settled -> 'items';
  v_item := (t ->> 'item')::uuid;
  if v_cut <> (t ->> 'cut')::int then
    delete from public.pay_month_items where id = v_item;
    v_items := v_items - coalesce(v_item::text, '');
    v_item := null;
    if v_cut > 0 then
      insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by)
      values (l.employee_id, l.settled ->> 'month', public.pay_item_named('進修費用繳回', 'deduct'), v_cut,
              '共 ' || (t ->> 'total') || ' 元，其餘本人另外還', p_actor)
      returning id into v_item;
      v_items := v_items || to_jsonb(v_item);
    end if;
  end if;
  update public.leavings
     set train_waived = p_waived,
         settled = l.settled || jsonb_build_object('items', v_items,
           'train', t || jsonb_build_object('cut', v_cut, 'item', v_item, 'repaid_on', p_repaid_on))
   where id = p_id;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.certs_todo(uuid)',
    'public.close_leaving(uuid, uuid, jsonb)',
    'public.set_leaving_train(uuid, uuid, boolean, integer, date)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- --------------------------------------------------------------------------
-- 4. 角色預設(由 lib/modules.ts 的 rolePermPairs() 產生;測試會比對這一段;只補不刪)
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
-- 自我檢查:任一不符就整筆 rollback。後半段實際走一張送訓與一張離職,再全部撤掉
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  v_owner uuid;
  v_field uuid;
  v_cert uuid;
  v_id uuid;
  v_book uuid;
  v_text text;
begin
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename in ('employee_certs', 'handbooks', 'handbook_signs');
  if n <> 0 then raise exception '證照與守則的表不該有讀取 policy,現在 % 條', n; end if;
  select count(*) into n from public.role_perm_defaults where perm_key = 'mod.certs';
  if n <> 5 then raise exception '角色預設應該有 5 列 mod.certs,現在 % 列', n; end if;

  select p.id into v_owner from public.profiles p where p.role = 'owner' and p.is_active limit 1;
  select e.id into v_field from public.employees e
    join public.profiles p on p.id = e.id and p.is_active and p.role = 'field_assistant'
   where e.is_active and not exists (select 1 from public.leavings l where l.employee_id = e.id)
     and not exists (select 1 from public.employee_certs c where c.employee_id = e.id)
   limit 1;
  if v_owner is null or v_field is null then
    raise notice '帳號不夠,略過實際演練';
    return;
  end if;

  begin
    update public.employees set duties = '{}' where cardinality(duties) > 0;
    delete from public.handbooks;

    -- 有約定服務期間的送訓:沒簽約定書不能直接上傳
    insert into public.employee_certs (employee_id, kind, name, status, trained, due_on, cost, bound, years)
    values (v_field, 'cert', '自我檢查', 'sign', true, '1999-06-01', 1000, true, 2) returning id into v_cert;
    begin
      update public.employee_certs set status = 'upload' where id = v_cert;
      raise exception '沒簽約定書也能往下走' using errcode = 'YM099';
    exception when check_violation then null; end;
    update public.employee_certs set status = 'upload', agreed_on = '1999-01-04', sign_path = 'x' where id = v_cert;
    begin
      update public.employee_certs set status = 'review' where id = v_cert;
      raise exception '沒附檔也能送確認' using errcode = 'YM099';
    exception when check_violation then null; end;

    insert into public.handbooks (version, body) values ('1999-01-04', '自我檢查') returning id into v_book;
    if public.certs_todo(v_field) <> '{"mine":1,"handbook":true,"review":0}'::jsonb then
      raise exception '本人的待辦數字不對:%', public.certs_todo(v_field);
    end if;
    update public.employee_certs set status = 'review', files = '{x}', got_on = '1999-01-10' where id = v_cert;
    insert into public.handbook_signs (handbook_id, employee_id, signed_on, sign_path) values (v_book, v_field, '1999-01-04', 'x');
    if public.certs_todo(v_field) <> '{"mine":0,"handbook":false,"review":0}'::jsonb
       or (public.certs_todo(v_owner) ->> 'review')::int < 1 or (public.certs_todo(v_owner) ->> 'handbook')::boolean then
      raise exception '簽完、送出後的待辦數字不對:% / %', public.certs_todo(v_field), public.certs_todo(v_owner);
    end if;

    -- 離職:繳回的錢進扣項;改金額、不用繳回、撤銷都會跟著動
    v_id := public.submit_leaving(v_field,
      '{"applied_on":"1999-01-04","plan_on":"1999-01-20","reason":"其他","signature_path":"x"}', null);
    perform public.set_leaving_train(v_id, v_owner, true, null, null);
    if not (select train_waived from public.leavings where id = v_id) then raise exception '不用繳回沒有記下來'; end if;
    perform public.set_leaving_train(v_id, v_owner, false, null, null);
    perform public.close_leaving(v_id, v_owner,
      '{"annual":0,"comp":0,"train":{"total":900,"rows":[{"id":"x","name":"自我檢查","back":900}]}}');
    select string_agg(i.amount::text, ',') into v_text from public.pay_month_items i
      join public.pay_items p on p.id = i.item_id and p.name = '進修費用繳回' where i.user_id = v_field;
    if v_text is distinct from '900' then raise exception '進修費用應該扣一筆 900,現在 %', v_text; end if;
    begin
      perform public.set_leaving_train(v_id, v_owner, false, 901, null);
      raise exception '扣的比要繳回的多' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.set_leaving_train(v_id, v_owner, false, 300, '1999-01-31');
    select string_agg(i.amount::text, ',') into v_text from public.pay_month_items i
      join public.pay_items p on p.id = i.item_id and p.name = '進修費用繳回' where i.user_id = v_field;
    if v_text is distinct from '300'
       or (select settled -> 'train' ->> 'repaid_on' from public.leavings where id = v_id) <> '1999-01-31' then
      raise exception '改扣 300 之後不對:%', v_text;
    end if;
    perform public.undo_leaving(v_id, v_owner, '自我檢查');
    if exists (select 1 from public.pay_month_items i join public.pay_items p on p.id = i.item_id and p.name = '進修費用繳回'
                where i.user_id = v_field) then
      raise exception '撤銷離職後進修扣款還在';
    end if;

    -- 登入者:讀不到、呼叫不到
    perform set_config('request.jwt.claims', json_build_object('sub', v_field, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      perform 1 from public.employee_certs;
      raise exception '登入者讀得到證照' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    begin
      perform public.certs_todo(v_owner);
      raise exception '登入者可以直接呼叫 certs_todo' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    reset role;

    raise exception 'rollback' using errcode = 'YM000';
  exception when sqlstate 'YM000' then
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;
end $$;
