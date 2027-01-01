-- ============================================================================
-- Migration 2.63 — 離職申請、交接、曠職列為離職
--
-- 為什麼
--   離職原本是紙本,走了之後才在人員管理改成「離職」;沒扣完的預支、沒休完的特休和補休靠人記得。
--   改成線上填單、依序簽收、各單位移交,最後上班日過了自動結清、關帳號。
--
-- 做什麼
--   1. leavings / leaving_signs:離職單與簽收紀錄。kind = apply 本人提出(或會計代登紙本)、
--      fire 曠職列為離職。**本人提出就生效,不用公司批准**;會計 → 協理 → 核定人是簽收。
--   2. 簽收的人沿用 2.62 的 hr_signers(會計、協理是登記的人,不列入工地主任)。
--   3. close_leaving:一個交易做完 — 員工標成離職、帳號停用、還沒核准或還沒匯款的申請退回、
--      沒扣完的預支集中到最後一個月、沒休完的特休與補休進加項、曠職扣薪進扣項。
--      金額由伺服器算好傳進來。undo_leaving 反過來做。
--   4. employees 多兩欄:annual_used / annual_used_from = 系統上線前這一年度已經休掉的特休。
--   5. 跟 2.62 一樣:登入者的連線完全讀不到這兩張表,函式只給 service role;操作紀錄要有「薪資金額」才看得到。
--
-- 需先跑 2.45、2.46、2.48、2.54、2.57、2.61、2.62。先套這支、再上程式(只加不改)。重跑安全。
-- 還原:drop 本檔的 function;drop table leaving_signs, leavings;employees 的兩欄可以留著;
--       audit_logs 的 policy 用 2.62 那一版重建;刪 role_perm_defaults 的 mod.leaving。
-- ============================================================================

-- --------------------------------------------------------------------------
-- 1. 資料表
-- --------------------------------------------------------------------------
create table if not exists public.leavings (
  id             uuid primary key default gen_random_uuid(),
  form_no        text not null unique,
  kind           text not null check (kind in ('apply', 'fire')),
  employee_id    uuid not null references public.employees(id) on update cascade on delete cascade,
  -- open 交接中;left 已離職;withdrawn 撤回(雙方同意)或撤銷
  status         text not null default 'open' check (status in ('open', 'left', 'withdrawn')),
  -- 等哪一關簽收;離職之後也可以補簽。null = 簽完了(或不用簽)
  step           text check (step in ('accountant', 'deputy', 'owner')),
  applied_on     date not null,
  -- 本人寫的擬離職日;last_on = 雙方講好的最後上班日
  plan_on        date not null,
  last_on        date not null,
  job            text not null default '' check (char_length(job) <= 60),
  reason         text not null check (char_length(reason) between 1 and 60),
  note           text check (char_length(note) <= 500),
  signature_path text,
  -- 照年資要幾天前提出;null = 沒有到職日,算不出來
  need_days      smallint check (need_days between 0 and 60),
  -- 不是本人在系統上送的:誰登記的
  entered_by     uuid references public.profiles(id) on delete set null,

  -- 各單位移交:{ 單位: { skip, items, note, debt, receiver, boss } }
  hand           jsonb not null default '{}' check (jsonb_typeof(hand) = 'object'),
  -- 辦完的事:{ ins 退保, slip 最後薪資單, cert 服務證明書 : 日期 }
  tasks          jsonb not null default '{}' check (jsonb_typeof(tasks) = 'object'),
  -- 未清物扣款:本人書面同意的日期、記成哪一筆扣項
  debt_ok_on     date,
  debt_item_id   uuid references public.pay_month_items(id) on delete set null,

  -- 曠職列為離職:{ days 哪幾天, how 怎麼通知 };通知日 = last_on
  fire           jsonb check (fire is null or jsonb_typeof(fire) = 'object'),
  -- 結清了什麼:{ month, annual_days, annual, comp_hours, comp, cuts, advances, items }
  settled        jsonb check (settled is null or jsonb_typeof(settled) = 'object'),
  left_at        timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint leavings_kind_fields check ((kind = 'fire') = (fire is not null)),
  constraint leavings_who check (kind = 'fire' or signature_path is not null or entered_by is not null),
  constraint leavings_dates check (last_on >= applied_on or kind = 'fire' or entered_by is not null)
);
comment on table public.leavings is
  '離職單。本人提出就生效;step = 等哪一關簽收。只有 service role 讀寫。';

create unique index if not exists leavings_one_open on public.leavings (employee_id) where status = 'open';
create index if not exists leavings_employee_idx on public.leavings (employee_id, applied_on desc);
create index if not exists leavings_step_idx on public.leavings (step) where step is not null;

create table if not exists public.leaving_signs (
  id          uuid primary key default gen_random_uuid(),
  leaving_id  uuid not null references public.leavings(id) on delete cascade,
  step        text not null check (step in ('accountant', 'deputy', 'owner')),
  signer_id   uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists leaving_signs_leaving_idx on public.leaving_signs (leaving_id, created_at);

do $$ begin
  create trigger trg_leavings_updated_at before update on public.leavings
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;
do $$ begin
  create trigger trg_leavings_audit after update or delete on public.leavings
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

alter table public.leavings enable row level security;
alter table public.leaving_signs enable row level security;
revoke all on public.leavings, public.leaving_signs from anon, authenticated;

alter table public.employees
  add column if not exists annual_used numeric(4, 1) check (annual_used between 0 and 60),
  add column if not exists annual_used_from date;
comment on column public.employees.annual_used is
  '系統上線前,annual_used_from 起算的那個特休年度已經休掉幾天(人工填);過了那個年度就不再算。';

-- 操作紀錄:帶金額的表要有「薪資金額」才看得到(2.62 那一版,多一張 leavings)
drop policy if exists audit_logs_select_staff_owner on public.audit_logs;
create policy audit_logs_select_staff_owner on public.audit_logs
  for select to authenticated
  using ((select public.has_perm((select auth.uid()), 'reports.manage'))
    and (
      table_name not in ('employee_pay_profiles', 'employee_pay_items', 'pay_month_items',
                         'employee_insurance', 'pay_slips', 'report_bonus_rules', 'hr_requests', 'leavings')
      or public.has_payroll_access()
    )
    and (
      table_name <> 'app_settings'
      or before_values ->> 'key' is distinct from 'payroll.requests'
      or public.has_payroll_access()
    ));

-- --------------------------------------------------------------------------
-- 2. 送出、簽收
-- --------------------------------------------------------------------------
/* 等這個人簽收的離職單。那一關的人都不在了 → 交給核定人 */
create or replace function public.leavings_waiting(p_uid uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select l.id
    from public.leavings l
    cross join lateral (select public.hr_signers(l.employee_id, l.step) as ids) s
   where l.step is not null and l.status <> 'withdrawn'
     and (p_uid = any (s.ids)
          or (cardinality(s.ids) = 0 and p_uid = any (public.hr_signers(l.employee_id, 'owner'))));
$$;

/* p_data:欄位名稱跟 leavings 一樣。p_entered_by = 幫員工登記紙本的人;null = 本人送的 */
create or replace function public.submit_leaving(p_employee uuid, p_data jsonb, p_entered_by uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.leavings%rowtype;
  v_id uuid;
  v_no text;
  v_prefix text := 'LEV' || to_char(now() at time zone 'Asia/Taipei', 'YYYYMMDD') || '-';
begin
  if not exists (select 1 from public.employees e where e.id = p_employee and e.is_active) then
    raise exception '這個人不在職，或不在員工名冊裡' using errcode = 'YM010';
  end if;
  perform pg_advisory_xact_lock(hashtext('leaving:' || p_employee::text));
  perform pg_advisory_xact_lock(hashtext('leaving_no:' || v_prefix));
  if exists (select 1 from public.leavings where employee_id = p_employee and status = 'open') then
    raise exception '已經有一張離職單在處理了' using errcode = 'YM010';
  end if;
  d := jsonb_populate_record(null::public.leavings, p_data);
  select v_prefix || lpad((coalesce(max(split_part(form_no, '-', 2)::int), 0) + 1)::text, 2, '0')
    into v_no from public.leavings where substr(form_no, 4) like substr(v_prefix, 4) || '%';
  insert into public.leavings (
    form_no, kind, employee_id, step, applied_on, plan_on, last_on, job, reason, note, signature_path, need_days, entered_by
  ) values (
    v_no, 'apply', p_employee, public.hr_next_step(p_employee, null, '{}'),
    coalesce(d.applied_on, (now() at time zone 'Asia/Taipei')::date), d.plan_on, d.plan_on,
    coalesce(d.job, ''), d.reason, nullif(btrim(d.note), ''), d.signature_path, d.need_days, p_entered_by
  ) returning id into v_id;
  return v_id;
end $$;

/* 簽收。回傳下一關;null = 都簽完了。核定人可以直接簽完 */
create or replace function public.sign_leaving(p_id uuid, p_actor uuid, p_step text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.leavings%rowtype;
  v_owner boolean;
  v_signed uuid[];
  v_next text;
begin
  select * into l from public.leavings where id = p_id for update;
  if not found or l.status = 'withdrawn' or l.step is distinct from p_step then
    raise exception '這張單剛剛已經有人處理過了，請重新整理' using errcode = 'YM010';
  end if;
  v_owner := p_actor = any (public.hr_signers(l.employee_id, 'owner'));
  if not (v_owner or p_actor = any (public.hr_signers(l.employee_id, l.step))) then
    raise exception '這張單現在不是輪到你簽收' using errcode = 'YM010';
  end if;
  insert into public.leaving_signs (leaving_id, step, signer_id)
  values (p_id, case when v_owner then 'owner' else l.step end, p_actor);
  if not v_owner then
    select array_agg(signer_id) into v_signed from public.leaving_signs where leaving_id = p_id and signer_id is not null;
    v_next := public.hr_next_step(l.employee_id, l.step, v_signed);
  end if;
  update public.leavings set step = v_next where id = p_id;
  return v_next;
end $$;

-- --------------------------------------------------------------------------
-- 3. 交接
-- --------------------------------------------------------------------------
/* 改一格:hand 的某個單位、或 tasks 的某件事。p_value = null → 拿掉 */
create or replace function public.set_leaving_part(p_id uuid, p_field text, p_key text, p_value jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.leavings
     set hand = case when p_field <> 'hand' then hand when p_value is null then hand - p_key
                     else hand || jsonb_build_object(p_key, p_value) end,
         tasks = case when p_field <> 'tasks' then tasks when p_value is null then tasks - p_key
                      else tasks || jsonb_build_object(p_key, p_value) end
   where id = p_id and status <> 'withdrawn'
     -- 已經記成扣項的,金額不能再從這裡改
     and (p_field <> 'hand' or debt_item_id is null
          or coalesce((hand -> p_key ->> 'debt')::int, 0) = coalesce((p_value ->> 'debt')::int, 0));
  if not found then
    raise exception '未清物已經記成扣項，要改金額請先到「加減項」刪掉那一筆' using errcode = 'YM010';
  end if;
end $$;

/* 加減項目錄裡沒有就建一個。p_kind 對不上就擋 */
create or replace function public.pay_item_named(p_name text, p_kind text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_kind text;
begin
  insert into public.pay_items (name, kind, sort_order) values (p_name, p_kind, 210)
  on conflict (name) do nothing;
  select id, kind into v_id, v_kind from public.pay_items where name = p_name;
  if v_kind is distinct from p_kind then
    raise exception '加減項目錄裡的「%」加項扣項設反了，請先到「加減項」改', p_name using errcode = 'YM010';
  end if;
  return v_id;
end $$;

/* 未清物記成扣項(本人要先書面同意) */
create or replace function public.cut_leaving_debt(p_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.leavings%rowtype;
  v_debt integer;
  v_item uuid;
begin
  select * into l from public.leavings where id = p_id for update;
  if not found or l.status = 'withdrawn' or l.debt_item_id is not null then
    raise exception '這張單剛剛已經有人處理過了，請重新整理' using errcode = 'YM010';
  end if;
  if l.debt_ok_on is null then raise exception '要本人書面同意才能從薪水扣' using errcode = 'YM010'; end if;
  select coalesce(sum((v.value ->> 'debt')::int), 0) into v_debt from jsonb_each(l.hand) v;
  if v_debt <= 0 then raise exception '沒有要扣的未清物' using errcode = 'YM010'; end if;
  insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by)
  values (l.employee_id, public.first_open_pay_month(to_char(l.last_on, 'YYYY-MM')),
          public.pay_item_named('未清物扣款', 'deduct'), v_debt,
          to_char(l.debt_ok_on, 'YYYY/MM/DD') || ' 本人書面同意', p_actor)
  returning id into v_item;
  update public.leavings set debt_item_id = v_item where id = p_id;
end $$;

-- --------------------------------------------------------------------------
-- 4. 離職那一刻:全部一起做,少一樣就整筆不算
-- --------------------------------------------------------------------------
/* p_pay:{ annual_days, annual, comp_hours, comp, comp_lines, comp_seen, cuts: [{ month, amount, days }] } */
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

  update public.leavings
     set status = 'left', left_at = now(),
         settled = (p_pay - 'comp_lines' - 'comp_seen')
                   || jsonb_build_object('month', v_month, 'on', v_on, 'items', v_items, 'advances', v_advances)
   where id = p_id;
end $$;

/* 曠職列為離職:開單 + 離職,同一個交易。fire.days 裡還沒登記的日子補成曠職(鎖定的月份不動) */
create or replace function public.fire_employee(p_employee uuid, p_actor uuid, p_data jsonb, p_pay jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  v_id := public.submit_leaving(p_employee, p_data, p_actor);
  insert into public.attendance_days (user_id, work_date, days, note, updated_by)
  select p_employee, x.d::date, 0, '曠職', p_actor
    from jsonb_array_elements_text(p_data -> 'fire' -> 'days') as x(d)
   where not exists (select 1 from public.pay_runs p where p.pay_month = left(x.d, 7) and p.status = 'closed')
  on conflict (user_id, work_date) do nothing;
  update public.leavings
     set kind = 'fire', fire = p_data -> 'fire', step = null, form_no = 'AWL' || substr(form_no, 4)
   where id = v_id;
  perform public.close_leaving(v_id, p_actor, p_pay);
  return v_id;
end $$;

/* 撤回(還沒離職)或撤銷、恢復在職(已離職)。已經鎖定的月份不動。
   預支的每月扣款由伺服器接著用 move_hr_deduction 排回去 */
create or replace function public.undo_leaving(p_id uuid, p_actor uuid, p_note text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.leavings%rowtype;
begin
  select * into l from public.leavings where id = p_id for update;
  if not found or l.status = 'withdrawn' then
    raise exception '這張單剛剛已經有人處理過了，請重新整理' using errcode = 'YM010';
  end if;
  if l.status = 'left' then
    if exists (select 1 from public.leavings where employee_id = l.employee_id and id <> p_id and created_at > l.created_at) then
      raise exception '這個人後來又有新的離職單，不能撤銷這一張' using errcode = 'YM010';
    end if;
    delete from public.pay_month_items i
     where i.id::text in (select jsonb_array_elements_text(l.settled -> 'items'))
       and not exists (select 1 from public.pay_runs p where p.pay_month = i.pay_month and p.status = 'closed');
    -- 那幾天的「曠職」拿掉,變回還沒點名,由會計照實際情形登記
    delete from public.attendance_days a
     where a.user_id = l.employee_id and a.note = '曠職' and a.days = 0
       and to_char(a.work_date, 'YYYY-MM-DD') in (select jsonb_array_elements_text(l.fire -> 'days'))
       and not exists (select 1 from public.pay_runs p where p.pay_month = to_char(a.work_date, 'YYYY-MM') and p.status = 'closed');
    update public.employees set is_active = true, left_on = null where id = l.employee_id;
    update public.profiles set is_active = true where id = l.employee_id;
  end if;
  -- 未清物記成的扣項也拿掉:人沒有要走,東西還在他手上
  delete from public.pay_month_items i
   where i.id = l.debt_item_id
     and not exists (select 1 from public.pay_runs p where p.pay_month = i.pay_month and p.status = 'closed');
  update public.leavings
     set status = 'withdrawn', step = null, note = left(concat_ws('｜', note, '撤銷原因：' || nullif(btrim(p_note), '')), 500)
   where id = p_id;
  return l.status;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.leavings_waiting(uuid)',
    'public.submit_leaving(uuid, jsonb, uuid)',
    'public.sign_leaving(uuid, uuid, text)',
    'public.set_leaving_part(uuid, text, text, jsonb)',
    'public.pay_item_named(text, text)',
    'public.cut_leaving_debt(uuid, uuid)',
    'public.close_leaving(uuid, uuid, jsonb)',
    'public.fire_employee(uuid, uuid, jsonb, jsonb)',
    'public.undo_leaving(uuid, uuid, text)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- --------------------------------------------------------------------------
-- 5. 角色預設(由 lib/modules.ts 的 rolePermPairs() 產生;測試會比對這一段;只補不刪)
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
-- 自我檢查:任一不符就整筆 rollback。後半段實際走一張離職、一張曠職,再全部撤掉
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  v_field uuid;
  v_owner uuid;
  v_adv uuid;
  v_id uuid;
  v_step text;
  v_data constant jsonb := '{"applied_on":"1999-01-04","plan_on":"1999-01-20","job":"自我檢查","reason":"其他","need_days":10}';
  v_none constant jsonb := '{"annual":0,"comp":0}';
begin
  select count(*) into n from pg_policies where schemaname = 'public' and tablename in ('leavings', 'leaving_signs');
  if n <> 0 then raise exception '離職單的表不該有讀取 policy,現在 % 條', n; end if;
  select count(*) into n from public.role_perm_defaults where perm_key = 'mod.leaving';
  if n <> 3 then raise exception '角色預設應該有 3 列 mod.leaving,現在 % 列', n; end if;

  select p.id into v_owner from public.profiles p where p.role = 'owner' and p.is_active limit 1;
  select e.id into v_field from public.employees e
    join public.profiles p on p.id = e.id and p.is_active and p.role = 'field_assistant'
   where e.is_active and not exists (select 1 from public.leavings l where l.employee_id = e.id)
   limit 1;
  if v_owner is null or v_field is null then
    raise notice '帳號不夠,略過實際演練';
    return;
  end if;

  begin
    update public.employees set duties = '{}' where cardinality(duties) > 0;
    update public.employees set hired_on = null where id = v_field;

    -- 有一張扣到一半的預支
    v_adv := public.submit_hr_request(v_field, 'advance',
      '{"amount":5000,"reason":"自我檢查","per":3000,"over_limit":true,"plan":[],"signature_path":"x"}');
    perform public.decide_hr_request(v_adv, v_owner, 'owner', true, null, null, null);
    perform public.pay_hr_advance(v_adv, v_owner, '1999-01-10',
      '[{"month":"1999-01","amount":3000,"note":"a"},{"month":"1999-02","amount":2000,"note":"b"}]');

    v_id := public.submit_leaving(v_field, v_data || '{"signature_path":"x"}', null);
    begin
      perform public.submit_leaving(v_field, v_data || '{"signature_path":"x"}', null);
      raise exception '第二張離職單沒有被擋' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    if not exists (select 1 from public.leavings_waiting(v_owner) w where w = v_id) then
      raise exception '沒有登記會計、協理時,核定人應該看得到等簽收的離職單';
    end if;
    v_step := public.sign_leaving(v_id, v_owner, 'owner');
    if v_step is not null then raise exception '核定人簽完應該就完成,實際 %', v_step; end if;

    -- 未清物:沒有書面同意不能扣;記了扣項之後金額不能再改
    perform public.set_leaving_part(v_id, 'hand', '管理處', '{"items":"鑰匙","debt":300}');
    begin
      perform public.cut_leaving_debt(v_id, v_owner);
      raise exception '沒有書面同意也扣了' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    update public.leavings set debt_ok_on = '1999-01-15', last_on = '1999-02-10' where id = v_id;
    perform public.cut_leaving_debt(v_id, v_owner);
    begin
      perform public.set_leaving_part(v_id, 'hand', '管理處', '{"items":"鑰匙","debt":500}');
      raise exception '已經記扣項還能改金額' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;

    -- 離職:帳號關掉、預支集中成一筆、特休進加項
    -- 最後上班日改早一個月:已經記好的未清物扣款要跟著搬
    update public.leavings set last_on = '1999-01-20' where id = v_id;
    perform public.close_leaving(v_id, v_owner, '{"annual":4000,"annual_days":3,"comp":0}');
    if (select is_active from public.employees where id = v_field) or (select is_active from public.profiles where id = v_field) then
      raise exception '離職後員工或帳號還是啟用的';
    end if;
    select count(*), max(amount) into n, v_step from public.pay_month_items where request_id = v_adv;
    if n <> 1 or v_step <> '5000' then raise exception '預支應該集中成一筆 5000,現在 % 筆 %', n, v_step; end if;
    if (select count(*) from public.pay_month_items where user_id = v_field and pay_month = '1999-01') <> 3 then
      raise exception '離職那個月應該有 3 筆(預支、特休、未清物)';
    end if;

    -- 撤銷:恢復在職,特休與未清物那兩筆拿掉
    if public.undo_leaving(v_id, v_owner, '自我檢查') <> 'left' then raise exception '撤銷的回傳不對'; end if;
    if not (select is_active from public.employees where id = v_field) or not (select is_active from public.profiles where id = v_field) then
      raise exception '撤銷後沒有恢復在職';
    end if;
    if (select count(*) from public.pay_month_items where user_id = v_field and pay_month = '1999-01') <> 1 then
      raise exception '撤銷後特休或未清物還在';
    end if;

    -- 曠職列為離職:不用簽收
    v_id := public.fire_employee(v_field, v_owner,
      v_data || '{"fire":{"days":["1999-01-18","1999-01-19","1999-01-20"],"how":"LINE"}}',
      v_none || '{"cuts":[{"month":"1999-01","amount":3600,"days":3}]}');
    if (select step from public.leavings where id = v_id) is not null
       or (select status from public.leavings where id = v_id) <> 'left' then
      raise exception '曠職列為離職後狀態不對';
    end if;
    if (select count(*) from public.attendance_days where user_id = v_field and work_date between '1999-01-18' and '1999-01-20' and note = '曠職') <> 3 then
      raise exception '還沒登記的日子沒有補成曠職';
    end if;
    perform public.undo_leaving(v_id, v_owner, '自我檢查');
    if exists (select 1 from public.attendance_days where user_id = v_field and work_date between '1999-01-18' and '1999-01-20')
       or exists (select 1 from public.pay_month_items where user_id = v_field and pay_month = '1999-01' and request_id is null) then
      raise exception '撤銷後曠職或扣薪還在';
    end if;

    -- 登入者:讀不到、呼叫不到
    perform set_config('request.jwt.claims', json_build_object('sub', v_field, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      perform 1 from public.leavings;
      raise exception '登入者讀得到離職單' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    begin
      perform public.undo_leaving(v_id, v_field, 'x');
      raise exception '登入者可以直接呼叫撤銷' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    reset role;

    raise exception 'rollback' using errcode = 'YM000';
  exception when sqlstate 'YM000' then
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;
end $$;
