-- ============================================================================
-- Migration 2.65 — 請假規則、特休餘額、留職停薪
--
-- 為什麼
--   請假原本照帳號角色一關一關往上簽,只記假別和起訖時間:請超過天數、沒附證明、其實是哪一種假,
--   都要會計另外問;核准之後出勤要自己記、扣薪要自己算。
--
-- 做什麼
--   1. leave_requests 加欄位:單號、關卡、薪制、日期與時段、自己寫的假別、親屬、留停原因、電話、代理人、備註、復職日。
--   2. 簽核改成跟加班單同一套(2.61 的 overtime_signers):日薪 工地主任、月薪 直屬主管 → 協理 → 核定人。
--      寫「其他」的月薪假單,會計要先判定是哪一種假才能簽;判定後超過天數的只能退回。
--   3. 核准時把整天的假寫進 attendance_days(source = 'leave');鎖定的月份跳過。人已經記過的那天只補備註、不改天數。
--   4. leave_cuts:假單扣薪記在哪一筆加減項;刪掉那一筆,就可以重新記。
--   5. 讀取收緊:本人,或有「看全部人的假單」(leaves.all)的人;主任不再讀得到別人的假別與事由。
--      送出、簽核、取消、撤銷、復職、記扣項都走函式,只給 service role。
--
-- 需先跑 2.43、2.44、2.45、2.46、2.48、2.54、2.61、2.62、2.63、2.64。
-- ⚠ 這支收掉了登入者直接寫假單的權限:套完要馬上上新程式,中間那段時間舊程式送不出假單。重跑安全。
-- 還原:drop 本檔的 function;drop table leave_cuts;用 2.23 的 policy 與 grant 重建讀寫權限;欄位可以留著;
--       刪 role_perm_defaults 的 leaves.all。
-- ============================================================================

-- --------------------------------------------------------------------------
-- 1. 欄位
-- --------------------------------------------------------------------------
alter table public.leave_requests
  add column if not exists form_no     text unique,
  add column if not exists step        text check (step in ('lead', 'deputy', 'owner')),
  add column if not exists pay_type    text check (pay_type in ('daily', 'monthly')),
  add column if not exists date_from   date,
  add column if not exists date_to     date,
  add column if not exists part        text check (part in ('all', 'am', 'pm', 'time')),
  add column if not exists other_name  text check (char_length(other_name) between 1 and 20),
  add column if not exists kind_by     uuid references public.profiles(id) on delete set null,
  add column if not exists kind_at     timestamptz,
  add column if not exists over_limit  boolean not null default false,
  add column if not exists relative    text check (relative in ('close', 'near', 'far')),
  add column if not exists stop_reason text check (stop_reason in ('parental', 'sick', 'military', 'other')),
  add column if not exists phone       text check (char_length(phone) <= 30),
  add column if not exists note        text check (char_length(note) <= 60),
  add column if not exists agent_id    uuid references public.employees(id) on update cascade on delete set null,
  add column if not exists agent_phone text check (char_length(agent_phone) <= 30),
  add column if not exists back_on     date;

comment on column public.leave_requests.step is '等哪一關簽:lead 工地主任或直屬主管、deputy 協理、owner 核定人。null = 結束了';
comment on column public.leave_requests.other_name is '本人選「其他」時寫的假別;會計判定之後 leave_type 改成判定的那一種,這欄留著原話';
comment on column public.leave_requests.over_limit is '會計判定之後才發現超過可以請的天數 → 只能退回';
comment on column public.leave_requests.proxy_id is '工地主任請假時代送施工日誌的現場人員;跟 agent_id(職務代理人)是兩件事';
comment on column public.leave_requests.attachment_path is '證明文件(hr-files)。只有本人、會計、可處理薪資的人和簽核的人看得到';

-- 還在簽核中的舊假單接到新關卡
update public.leave_requests
   set step = case current_step::text when 'site_supervisor' then 'lead' when 'office_staff' then 'deputy' else 'owner' end
 where status = 'pending' and step is null and current_step is not null;

alter table public.leave_approvals alter column step_role drop not null;
alter table public.leave_approvals
  add column if not exists step text check (step in ('accountant', 'lead', 'deputy', 'owner'));

alter table public.attendance_days drop constraint if exists attendance_days_source_check;
alter table public.attendance_days add constraint attendance_days_source_check
  check (source in ('manual', 'log', 'leave'));

create table if not exists public.leave_cuts (
  id            uuid primary key default gen_random_uuid(),
  leave_id      uuid not null references public.leave_requests(id) on delete cascade,
  pay_month     text not null check (pay_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  -- 那一筆「請假／遲到」;刪掉它,這一列跟著消失
  month_item_id uuid not null unique references public.pay_month_items(id) on delete cascade,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  constraint leave_cuts_one_per_month unique (leave_id, pay_month)
);
comment on table public.leave_cuts is '假單扣薪記在哪個月的哪一筆加減項。金額在 pay_month_items。';

-- --------------------------------------------------------------------------
-- 2. 讀取與寫入
-- --------------------------------------------------------------------------
alter table public.leave_cuts enable row level security;
revoke all on public.leave_cuts from anon, authenticated;

revoke all on public.leave_requests, public.leave_approvals from anon;
revoke insert, update, delete, truncate on public.leave_requests, public.leave_approvals from authenticated;

drop policy if exists leave_requests_insert_self on public.leave_requests;
drop policy if exists leave_requests_update on public.leave_requests;
drop policy if exists leave_approvals_insert on public.leave_approvals;

drop policy if exists leave_requests_read on public.leave_requests;
create policy leave_requests_read on public.leave_requests
  for select to authenticated
  using (
    applicant_id = (select auth.uid())
    or (select public.has_perm(auth.uid(), 'leaves.all'))
  );

-- 看得到那張假單的人才看得到簽核意見
drop policy if exists leave_approvals_read on public.leave_approvals;
create policy leave_approvals_read on public.leave_approvals
  for select to authenticated
  using (exists (select 1 from public.leave_requests r where r.id = request_id));

-- --------------------------------------------------------------------------
-- 3. 現在等誰
-- --------------------------------------------------------------------------
/* 現在可以處理這張單的人。還沒判定假別 → 會計;不然就是那一關的人。沒有人 → 核定人 */
create or replace function public.leave_signers(p_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select case when cardinality(s.ids) > 0 then s.ids else public.overtime_signers(r.applicant_id, 'owner') end
    from public.leave_requests r
    cross join lateral (
      select case when r.leave_type::text = 'other' and r.pay_type = 'monthly'
                  then public.hr_signers(r.applicant_id, 'accountant')
                  else public.overtime_signers(r.applicant_id, r.step) end as ids
    ) s
   where r.id = p_id and r.status = 'pending';
$$;

create or replace function public.leaves_waiting(p_uid uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select r.id from public.leave_requests r
   where r.status = 'pending' and p_uid = any (public.leave_signers(r.id));
$$;

/* 這段日期裡有沒有鎖定的月份;回傳最早的那一個 */
create or replace function public.closed_month_in(p_from date, p_to date)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select min(pay_month) from public.pay_runs
   where status = 'closed' and pay_month between to_char(p_from, 'YYYY-MM') and to_char(p_to, 'YYYY-MM');
$$;

-- --------------------------------------------------------------------------
-- 4. 送出、判定、簽核、取消
-- --------------------------------------------------------------------------
create or replace function public.submit_leave(p_applicant uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_role public.user_role;
  v_no text;
  v_day text := to_char(now() at time zone 'Asia/Taipei', 'YYYYMMDD');
  v_start timestamptz := (p_data ->> 'start_at')::timestamptz;
  v_end timestamptz := (p_data ->> 'end_at')::timestamptz;
begin
  select p.role into v_role
    from public.employees e join public.profiles p on p.id = e.id and p.is_active
   where e.id = p_applicant and e.is_active;
  if v_role is null then raise exception '你的帳號不在員工名冊裡' using errcode = 'YM010'; end if;

  -- 同一個人同時送兩張、兩個人同時拿號碼:排隊
  perform pg_advisory_xact_lock(hashtext('leave:' || p_applicant::text));
  perform pg_advisory_xact_lock(hashtext('leave_no:' || v_day));

  if exists (
    select 1 from public.leave_requests r
     where r.applicant_id = p_applicant and r.status in ('pending', 'approved')
       and r.start_at < v_end and r.end_at > v_start
  ) then
    raise exception '這段時間已經請過假了' using errcode = 'YM010';
  end if;

  select 'LV' || v_day || '-' || lpad((coalesce(max(split_part(form_no, '-', 2)::int), 0) + 1)::text, 2, '0')
    into v_no
    from public.leave_requests
   where form_no like 'LV' || v_day || '-%';

  insert into public.leave_requests (
    form_no, applicant_id, applicant_role, leave_type, pay_type, date_from, date_to, part,
    start_at, end_at, total_hours, other_name, relative, stop_reason, reason, phone, note,
    agent_id, agent_phone, attachment_path, proxy_id, approval_chain, step
  ) values (
    v_no, p_applicant, v_role, (p_data ->> 'leave_type')::public.leave_type, p_data ->> 'pay_type',
    (p_data ->> 'date_from')::date, (p_data ->> 'date_to')::date, p_data ->> 'part',
    v_start, v_end, (p_data ->> 'hours')::numeric, nullif(btrim(p_data ->> 'other_name'), ''),
    p_data ->> 'relative', p_data ->> 'stop_reason', btrim(p_data ->> 'reason'),
    nullif(btrim(p_data ->> 'phone'), ''), nullif(btrim(p_data ->> 'note'), ''),
    (p_data ->> 'agent_id')::uuid, nullif(btrim(p_data ->> 'agent_phone'), ''),
    p_data ->> 'attachment_path', (p_data ->> 'proxy_id')::uuid,
    '{owner}', public.overtime_next_step(p_applicant, null, '{}')
  ) returning id into v_id;
  return v_id;
end $$;

/* 會計判定「其他」其實是哪一種假。還沒有人簽之前可以改判 */
create or replace function public.classify_leave(p_id uuid, p_actor uuid, p_kind text, p_over boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.leave_requests%rowtype;
begin
  select * into r from public.leave_requests where id = p_id for update;
  if not found or r.status <> 'pending' or r.other_name is null then
    raise exception '這張假單現在不用判定假別' using errcode = 'YM010';
  end if;
  if exists (select 1 from public.leave_approvals a where a.request_id = p_id) then
    raise exception '已經有人簽了，不能再改判假別' using errcode = 'YM010';
  end if;
  if not (p_actor = any (public.hr_signers(r.applicant_id, 'accountant'))
          or p_actor = any (public.hr_signers(r.applicant_id, 'owner'))
          or public.has_perm(p_actor, 'payroll.money')) then
    raise exception '假別由會計判定' using errcode = 'YM010';
  end if;
  if p_kind not in ('official', 'family_care', 'menstrual', 'prenatal', 'paternity', 'injury', 'personal', 'sick') then
    raise exception '要選一種假別' using errcode = 'YM010';
  end if;
  update public.leave_requests
     set leave_type = p_kind::public.leave_type, over_limit = coalesce(p_over, false), kind_by = p_actor, kind_at = now()
   where id = p_id;
end $$;

/*
 * 通過或退回。回傳 approved / rejected,或下一關 lead / deputy / owner。
 * p_days = 核准時要寫進出勤的整天:[{ "date": "2027-01-05", "note": "特休" }]
 */
create or replace function public.decide_leave(
  p_id uuid,
  p_actor uuid,
  p_step text,
  p_approve boolean,
  p_comment text,
  p_days jsonb
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.leave_requests%rowtype;
  v_owner boolean;
  v_signed uuid[];
  v_next text;
begin
  select * into r from public.leave_requests where id = p_id for update;
  if not found then raise exception '找不到這張假單' using errcode = 'YM010'; end if;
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
  if p_approve and r.leave_type::text = 'other' and r.pay_type = 'monthly' then
    raise exception '先請會計判定這張是哪一種假，再簽核' using errcode = 'YM010';
  end if;
  if p_approve and r.over_limit then
    raise exception '判定的假別已經超過可以請的天數，請退回' using errcode = 'YM010';
  end if;

  insert into public.leave_approvals (request_id, step, approver_id, decision, comment)
  values (p_id, case when v_owner then 'owner' else r.step end, p_actor,
          (case when p_approve then 'approved' else 'rejected' end)::public.leave_decision, nullif(btrim(p_comment), ''));

  if not p_approve then
    update public.leave_requests
       set status = 'rejected', step = null, current_step = null, resolved_at = now() where id = p_id;
    return 'rejected';
  end if;
  if not v_owner then
    select array_agg(approver_id) into v_signed
      from public.leave_approvals where request_id = p_id and approver_id is not null;
    v_next := public.overtime_next_step(r.applicant_id, r.step, v_signed);
    update public.leave_requests set step = v_next, current_step = null where id = p_id;
    return v_next;
  end if;

  update public.leave_requests
     set status = 'approved', step = null, current_step = null, resolved_at = now() where id = p_id;

  -- 整天的假寫進出勤。鎖定的月份跳過(畫面上會列出來);人已經記過的那天,天數不動、只補備註
  insert into public.attendance_days as t (user_id, work_date, days, note, source, updated_by)
  select r.applicant_id, d.date, 0, d.note, 'leave', p_actor
    from jsonb_to_recordset(coalesce(p_days, '[]')) as d(date date, note text)
   where not exists (select 1 from public.pay_runs m where m.status = 'closed' and m.pay_month = to_char(d.date, 'YYYY-MM'))
  on conflict (user_id, work_date) do update
    set note = case
          when coalesce(t.note, '') in ('', '曠職', '沒來', '沒排班') and t.days = 0 then excluded.note
          when position(excluded.note in coalesce(t.note, '')) > 0 then t.note
          else concat_ws('、', nullif(t.note, ''), excluded.note || case when t.days > 0 then '（登記有來，請核對）' else '' end)
        end;
  return 'approved';
end $$;

/* 本人取消:還沒有人簽之前 */
create or replace function public.cancel_leave(p_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.leave_requests%rowtype;
begin
  select * into r from public.leave_requests where id = p_id for update;
  if not found or r.applicant_id <> p_actor then raise exception '只能取消自己送出的假單' using errcode = 'YM010'; end if;
  if r.status <> 'pending' then raise exception '這張假單已經結束了，不能取消' using errcode = 'YM010'; end if;
  if exists (select 1 from public.leave_approvals a where a.request_id = p_id) then
    raise exception '已經有人簽了，要取消請找主管退回' using errcode = 'YM010';
  end if;
  update public.leave_requests
     set status = 'cancelled', step = null, current_step = null, cancelled_at = now() where id = p_id;
end $$;

-- --------------------------------------------------------------------------
-- 5. 核准之後:撤銷、提前復職、記扣項(誰能做由伺服器驗過再呼叫)
-- --------------------------------------------------------------------------
create or replace function public.undo_leave(p_id uuid, p_actor uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.leave_requests%rowtype;
  v_month text;
begin
  select * into r from public.leave_requests where id = p_id for update;
  if not found or r.status <> 'approved' then raise exception '只有已核准的假單可以撤銷' using errcode = 'YM010'; end if;
  if char_length(btrim(coalesce(p_note, ''))) < 2 then raise exception '撤銷要寫原因' using errcode = 'YM010'; end if;

  -- 已經算進鎖定月份的薪水 → 要先重新開啟
  select min(m) into v_month from (
    select c.pay_month as m from public.leave_cuts c where c.leave_id = p_id
    union all
    select to_char(a.work_date, 'YYYY-MM') from public.attendance_days a
     where a.user_id = r.applicant_id and a.source = 'leave' and a.work_date between r.date_from and r.date_to
  ) x
  join public.pay_runs p on p.pay_month = x.m and p.status = 'closed';
  if v_month is not null then
    raise exception '% 月的薪水已經鎖定，要先到月結重新開啟', ltrim(right(v_month, 2), '0') using errcode = 'YM010';
  end if;

  delete from public.pay_month_items i using public.leave_cuts c where c.leave_id = p_id and i.id = c.month_item_id;
  delete from public.attendance_days
   where user_id = r.applicant_id and source = 'leave' and work_date between r.date_from and r.date_to;
  insert into public.leave_approvals (request_id, step, approver_id, decision, comment)
  values (p_id, 'accountant', p_actor, 'undone', btrim(p_note));
  update public.leave_requests set status = 'cancelled', cancelled_at = now() where id = p_id;
end $$;

/* 留職停薪提前復職:p_back 那天起回來上班 */
create or replace function public.return_leave(p_id uuid, p_actor uuid, p_back date, p_end timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.leave_requests%rowtype;
  v_month text;
begin
  select * into r from public.leave_requests where id = p_id for update;
  if not found or r.status <> 'approved' or r.leave_type::text <> 'unpaid' then
    raise exception '只有已核准的留職停薪可以填復職日' using errcode = 'YM010';
  end if;
  if p_back is null or p_back <= r.date_from or p_back > r.date_to then
    raise exception '復職日要在留職停薪的期間裡（%/% 之後、%/% 以前）',
      extract(month from r.date_from), extract(day from r.date_from),
      extract(month from r.date_to), extract(day from r.date_to) using errcode = 'YM010';
  end if;
  v_month := public.closed_month_in(p_back, r.date_to);
  if v_month is not null then
    raise exception '% 月的薪水已經鎖定，要先到月結重新開啟', ltrim(right(v_month, 2), '0') using errcode = 'YM010';
  end if;
  delete from public.attendance_days
   where user_id = r.applicant_id and source = 'leave' and work_date between p_back and r.date_to;
  update public.leave_requests
     set date_to = p_back - 1, end_at = p_end, back_on = p_back, total_hours = (p_back - r.date_from) * 8
   where id = p_id;
  insert into public.leave_approvals (request_id, step, approver_id, decision, comment)
  values (p_id, 'accountant', p_actor, 'approved', to_char(p_back, 'FMMM/FMDD') || ' 起復職');
end $$;

/* 月薪人員的請假扣薪。p_rows:[{ "month": "2027-01", "amount": 1200, "note": "…" }] */
create or replace function public.cut_leave(p_id uuid, p_actor uuid, p_rows jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.leave_requests%rowtype;
  v_item uuid;
  v_month_item uuid;
  v record;
begin
  select * into r from public.leave_requests where id = p_id for update;
  if not found or r.status <> 'approved' then raise exception '假單核准之後才能記扣項' using errcode = 'YM010'; end if;
  v_item := public.pay_item_named('請假／遲到', 'deduct');
  for v in
    select x.month, x.amount, x.note from jsonb_to_recordset(p_rows) as x(month text, amount integer, note text) order by x.month
  loop
    if exists (select 1 from public.pay_runs where pay_month = v.month and status = 'closed') then
      raise exception '% 月已經鎖定，要先重新開啟', ltrim(right(v.month, 2), '0') using errcode = 'YM010';
    end if;
    if exists (select 1 from public.leave_cuts where leave_id = p_id and pay_month = v.month) then
      raise exception '% 月已經記過扣項了', ltrim(right(v.month, 2), '0') using errcode = 'YM010';
    end if;
    insert into public.pay_month_items (user_id, pay_month, item_id, amount, note, created_by)
    values (r.applicant_id, v.month, v_item, v.amount, v.note, p_actor) returning id into v_month_item;
    insert into public.leave_cuts (leave_id, pay_month, month_item_id, created_by)
    values (p_id, v.month, v_month_item, p_actor);
  end loop;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.leave_signers(uuid)',
    'public.leaves_waiting(uuid)',
    'public.closed_month_in(date, date)',
    'public.submit_leave(uuid, jsonb)',
    'public.classify_leave(uuid, uuid, text, boolean)',
    'public.decide_leave(uuid, uuid, text, boolean, text, jsonb)',
    'public.cancel_leave(uuid, uuid)',
    'public.undo_leave(uuid, uuid, text)',
    'public.return_leave(uuid, uuid, date, timestamptz)',
    'public.cut_leave(uuid, uuid, jsonb)'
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
  ('office_staff', 'leaves.all'),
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
  ('owner', 'leaves.all'),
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

-- --------------------------------------------------------------------------
-- 自我檢查:任何一項不符合就整份 rollback
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  t text;
  v_field uuid;
  v_other uuid;
  v_owner uuid;
  v_id uuid;
  v_base constant jsonb := '{"part":"all","reason":"自我檢查","phone":"0","hours":16}';
begin
  select count(*) into n from pg_policies where schemaname = 'public' and tablename in ('leave_requests', 'leave_approvals');
  if n <> 2 then raise exception '假單的 policy 應該只有 2 條讀取,現在 % 條', n; end if;
  select count(*) into n from public.role_perm_defaults where perm_key = 'leaves.all';
  if n <> 2 then raise exception '角色預設應該有 2 列 leaves.all,現在 % 列', n; end if;
  if has_table_privilege('authenticated', 'public.leave_requests', 'INSERT')
     or has_table_privilege('authenticated', 'public.leave_requests', 'UPDATE')
     or has_table_privilege('authenticated', 'public.leave_approvals', 'INSERT')
     or has_table_privilege('authenticated', 'public.leave_cuts', 'SELECT') then
    raise exception '登入者還能直接寫假單,或讀得到扣薪';
  end if;
  if exists (select 1 from public.leave_requests where status = 'pending' and step is null) then
    raise exception '還有簽核中的舊假單沒接到新關卡';
  end if;

  select p.id into v_owner from public.profiles p where p.role = 'owner' and p.is_active limit 1;
  select e.id into v_field from public.employees e
    join public.profiles p on p.id = e.id and p.is_active and p.role = 'field_assistant'
   where e.is_active limit 1;
  select p.id into v_other from public.profiles p where p.role = 'site_supervisor' and p.is_active limit 1;
  if v_owner is null or v_field is null or v_other is null then
    raise notice '帳號不夠,略過實際演練';
    return;
  end if;

  begin
    update public.employees set duties = '{}' where cardinality(duties) > 0;
    update public.employees set supervisor_id = null where id = v_field;

    -- 送出、重複、輪到誰
    v_id := public.submit_leave(v_field, v_base || '{"leave_type":"annual","pay_type":"daily","date_from":"1999-01-04","date_to":"1999-01-05","start_at":"1999-01-04T08:00+08","end_at":"1999-01-05T17:00+08"}');
    begin
      perform public.submit_leave(v_field, v_base || '{"leave_type":"sick","pay_type":"daily","date_from":"1999-01-05","date_to":"1999-01-05","start_at":"1999-01-05T13:00+08","end_at":"1999-01-05T17:00+08"}');
      raise exception '同一段時間請了兩次沒有被擋' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    if not exists (select 1 from public.leaves_waiting(v_other) w where w = v_id) then
      raise exception '現場人員沒登記直屬主管時,應該等工地主任簽';
    end if;
    begin
      perform public.decide_leave(v_id, v_field, 'lead', true, null, '[]');
      raise exception '本人可以簽自己的假' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    t := public.decide_leave(v_id, v_other, 'lead', true, null, '[]');
    if t <> 'owner' then raise exception '主任簽完應該輪到核定人,實際 %', t; end if;
    begin
      perform public.cancel_leave(v_id, v_field);
      raise exception '有人簽過了還能取消' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;

    -- 核准 → 寫出勤;人記過的那天不改天數
    insert into public.attendance_days (user_id, work_date, days, source) values (v_field, '1999-01-05', 1, 'manual');
    t := public.decide_leave(v_id, v_owner, 'owner', true, null, '[{"date":"1999-01-04","note":"特休"},{"date":"1999-01-05","note":"特休"}]');
    if t <> 'approved' then raise exception '核定人簽完應該核准,實際 %', t; end if;
    if not exists (select 1 from public.attendance_days where user_id = v_field and work_date = '1999-01-04' and days = 0 and note = '特休' and source = 'leave')
       or not exists (select 1 from public.attendance_days where user_id = v_field and work_date = '1999-01-05' and days = 1 and note like '特休%核對%' and source = 'manual') then
      raise exception '核准後出勤沒有寫對';
    end if;

    -- 記扣項、重複、撤銷
    perform public.cut_leave(v_id, v_owner, '[{"month":"1999-01","amount":100,"note":"自我檢查"}]');
    begin
      perform public.cut_leave(v_id, v_owner, '[{"month":"1999-01","amount":100,"note":"自我檢查"}]');
      raise exception '同一個月扣了兩次' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    insert into public.pay_runs (pay_month, status) values ('1999-01', 'closed');
    begin
      perform public.undo_leave(v_id, v_owner, '自我檢查');
      raise exception '鎖定的月份還能撤銷' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    delete from public.pay_runs where pay_month = '1999-01';
    perform public.undo_leave(v_id, v_owner, '自我檢查');
    if exists (select 1 from public.attendance_days where user_id = v_field and work_date = '1999-01-04')
       or exists (select 1 from public.leave_cuts where leave_id = v_id)
       or exists (select 1 from public.pay_month_items where user_id = v_field and pay_month = '1999-01') then
      raise exception '撤銷後出勤或扣項還在';
    end if;

    -- 月薪的「其他」:沒判定不能簽、超過天數只能退回、改判之後可以核准
    v_id := public.submit_leave(v_field, v_base || '{"leave_type":"other","other_name":"開庭","pay_type":"monthly","date_from":"1999-02-01","date_to":"1999-02-02","start_at":"1999-02-01T08:00+08","end_at":"1999-02-02T17:00+08"}');
    if exists (select 1 from public.leaves_waiting(v_other) w where w = v_id)
       or not exists (select 1 from public.leaves_waiting(v_owner) w where w = v_id) then
      raise exception '還沒判定的假單應該等會計(沒有會計就等核定人)';
    end if;
    begin
      perform public.decide_leave(v_id, v_owner, 'lead', true, null, '[]');
      raise exception '沒判定假別也核准了' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    begin
      perform public.classify_leave(v_id, v_other, 'personal', false);
      raise exception '工地主任可以判定假別' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.classify_leave(v_id, v_owner, 'personal', true);
    begin
      perform public.decide_leave(v_id, v_owner, 'lead', true, null, '[]');
      raise exception '超過天數也核准了' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.classify_leave(v_id, v_owner, 'official', false);
    if public.decide_leave(v_id, v_owner, 'lead', true, null, '[]') <> 'approved' then raise exception '改判後不能核准'; end if;

    -- 留職停薪、提前復職
    v_id := public.submit_leave(v_field, v_base || '{"leave_type":"unpaid","stop_reason":"parental","pay_type":"daily","date_from":"1999-03-01","date_to":"1999-03-04","start_at":"1999-03-01T08:00+08","end_at":"1999-03-04T17:00+08"}');
    perform public.decide_leave(v_id, v_owner, 'lead', true, null,
      '[{"date":"1999-03-01","note":"留職停薪"},{"date":"1999-03-02","note":"留職停薪"},{"date":"1999-03-03","note":"留職停薪"},{"date":"1999-03-04","note":"留職停薪"}]');
    begin
      perform public.return_leave(v_id, v_owner, '1999-03-01', '1999-02-28T17:00+08');
      raise exception '復職日可以填在第一天' using errcode = 'YM099';
    exception when sqlstate 'YM010' then null; end;
    perform public.return_leave(v_id, v_owner, '1999-03-03', '1999-03-02T17:00+08');
    select count(*) into n from public.attendance_days where user_id = v_field and note = '留職停薪';
    if n <> 2 or (select total_hours from public.leave_requests where id = v_id) <> 16 then
      raise exception '提前復職後天數不對,現在 % 天', n;
    end if;

    -- 讀取:本人看得到,主任看不到別人的;都不能直接呼叫函式
    perform set_config('request.jwt.claims', json_build_object('sub', v_field, 'role', 'authenticated')::text, true);
    set local role authenticated;
    if not exists (select 1 from public.leave_requests where id = v_id) then raise exception '本人讀不到自己的假單'; end if;
    begin
      perform public.undo_leave(v_id, v_field, '自我檢查');
      raise exception '登入者可以直接呼叫撤銷' using errcode = 'YM099';
    exception when insufficient_privilege then null; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
    set local role authenticated;
    if exists (select 1 from public.leave_requests where id = v_id) or exists (select 1 from public.leave_approvals where request_id = v_id) then
      raise exception '主任讀得到別人的假單';
    end if;
    reset role;

    raise exception 'rollback' using errcode = 'YM000';
  exception when sqlstate 'YM000' then
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;
end $$;
