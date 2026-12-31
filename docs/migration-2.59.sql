-- ============================================================================
-- Migration 2.59 — 每項功能都可以對個人單獨打開 / 關掉(資料庫這一層)
--
-- 做什麼
--   1. 寫入與人事資料的 RLS 從「看角色」改成「看有效權限」has_perm()
--      = 角色預設 ∪ 個人打開 − 個人關掉。簽核、寫日誌仍然要角色對(那是流程),再加「沒有被關掉」。
--   2. 角色預設補 辦公室助理的 mod.attendance(打卡;他們本來打網址就能打,固定地點「辦公室」)。只補不刪
--   3. trg_profiles_payroll_perm 只在「可處理薪資」這一欄真的被改到時才動:
--      薪資金額改在帳號的權限頁直接開關,換角色不能再把它悄悄洗掉
--
-- 沒有個人設定的人,能做的事跟以前一樣(角色預設就是原本的角色檢查);例外只有一個:
-- 審閱人與核定人預設不能打卡(以前打網址可以,選單上沒有)。
-- 案件、工項、日誌、回報、打卡紀錄的「讀」維持登入者都能讀(主任跨案件是既定設計),這支不動。
--
-- 需先跑 2.48、2.54、2.55、2.57。跟 2.56 沒有先後關係。
-- 新舊程式都能跑:舊程式的角色檢查跟角色預設一致。
-- 跑法:Supabase SQL Editor 貼上執行,或 MCP apply_migration。重跑安全。
--
-- 還原:重跑 2.10、2.14、2.15、2.18、2.35、2.41、2.42、2.44、2.46、2.54 裡對應的 policy 段落與
--   2.48 的 trg_profiles_payroll_perm;user_perm_overrides 的資料不用動。
-- ============================================================================

-- --------------------------------------------------------------------------
-- 1. 案件、工項、追加合約、標單匯入:「開案與修改案件」
-- --------------------------------------------------------------------------

drop policy if exists cases_write_office on public.cases;
create policy cases_write_office on public.cases
  for all to authenticated
  using ((select public.has_perm((select auth.uid()), 'cases.manage')))
  with check ((select public.has_perm((select auth.uid()), 'cases.manage')));

drop policy if exists work_items_write_office on public.case_work_items;
create policy work_items_write_office on public.case_work_items
  for all to authenticated
  using ((select public.has_perm((select auth.uid()), 'cases.manage')))
  with check ((select public.has_perm((select auth.uid()), 'cases.manage')));

drop policy if exists extra_contracts_write_office on public.extra_contracts;
create policy extra_contracts_write_office on public.extra_contracts
  for all to authenticated
  using ((select public.has_perm((select auth.uid()), 'cases.manage')))
  with check ((select public.has_perm((select auth.uid()), 'cases.manage')));

drop policy if exists tender_imports_write_office on public.tender_imports;
create policy tender_imports_write_office on public.tender_imports
  for all to authenticated
  using ((select public.has_perm((select auth.uid()), 'cases.manage')))
  with check ((select public.has_perm((select auth.uid()), 'cases.manage')));


-- 寫日誌的人只能加「合約外 / 未簽約」的工項(請假代理人的那條 policy 不動)

drop policy if exists work_items_supervisor_insert_extra on public.case_work_items;
create policy work_items_supervisor_insert_extra on public.case_work_items
  for insert to authenticated
  with check ((select public.has_perm((select auth.uid()), 'logs.write'))
    and item_type in ('extra', 'unsigned'));


-- --------------------------------------------------------------------------
-- 2. 施工日誌:主任、核定人看「寫施工日誌」;辦公室改送出後的日誌看「簽核」
--    (請假代理人的三條 policy 不動;誰能核定、什麼狀態能改仍由 trg_daily_logs_guard 守)
-- --------------------------------------------------------------------------

drop policy if exists logs_office_write on public.daily_logs;
create policy logs_office_write on public.daily_logs
  for all to authenticated
  using ((select public.current_user_role()) in ('office_staff', 'owner')
    and ((select public.has_perm((select auth.uid()), 'mod.approvals'))
      or (select public.has_perm((select auth.uid()), 'logs.write'))))
  with check ((select public.current_user_role()) in ('office_staff', 'owner')
    and ((select public.has_perm((select auth.uid()), 'mod.approvals'))
      or (select public.has_perm((select auth.uid()), 'logs.write'))));

drop policy if exists logs_supervisor_write on public.daily_logs;
create policy logs_supervisor_write on public.daily_logs
  for all to authenticated
  using ((select public.current_user_role()) = 'site_supervisor'
    and supervisor_id = (select auth.uid())
    and (select public.has_perm((select auth.uid()), 'logs.write')))
  with check ((select public.current_user_role()) = 'site_supervisor'
    and supervisor_id = (select auth.uid())
    and (select public.has_perm((select auth.uid()), 'logs.write')));


-- --------------------------------------------------------------------------
-- 3. 簽核紀錄:角色照舊,再加「簽核 / 寫施工日誌」沒有被關掉
-- --------------------------------------------------------------------------

drop policy if exists approvals_audit_insert on public.log_approvals;
create policy approvals_audit_insert on public.log_approvals
  for insert to authenticated
  with check (stage = 'audit' and approver_id = (select auth.uid())
    and (select public.current_user_role()) = 'office_staff'
    and (select public.has_perm((select auth.uid()), 'mod.approvals')));

drop policy if exists approvals_approve_insert on public.log_approvals;
create policy approvals_approve_insert on public.log_approvals
  for insert to authenticated
  with check (stage = 'approve' and approver_id = (select auth.uid())
    and (select public.current_user_role()) = 'owner'
    and (select public.has_perm((select auth.uid()), 'mod.approvals')));

drop policy if exists approvals_review_insert on public.log_approvals;
create policy approvals_review_insert on public.log_approvals
  for insert to authenticated
  with check (stage = 'review' and approver_id = (select auth.uid())
    and (select public.current_user_role()) = 'reviewer'
    and (select public.has_perm((select auth.uid()), 'mod.approvals')));

drop policy if exists approvals_revoke_insert on public.log_approvals;
create policy approvals_revoke_insert on public.log_approvals
  for insert to authenticated
  with check (stage = 'approve' and decision = 'rejected' and approver_id = (select auth.uid())
    and (select public.current_user_role()) in ('office_staff', 'owner')
    and (select public.has_perm((select auth.uid()), 'mod.approvals')));

drop policy if exists approvals_fill_insert on public.log_approvals;
create policy approvals_fill_insert on public.log_approvals
  for insert to authenticated
  with check (stage = 'fill' and approver_id = (select auth.uid())
    and (select public.current_user_role()) in ('site_supervisor', 'owner')
    and (select public.has_perm((select auth.uid()), 'logs.write')));


-- --------------------------------------------------------------------------
-- 4. 現場回報、打卡、排休
-- --------------------------------------------------------------------------
-- 自己送的回報照舊能改、能刪;新增要有「新增現場回報」(限制型:跟其他 policy 是「而且」)

drop policy if exists reports_create_perm on public.field_reports;
create policy reports_create_perm on public.field_reports
  as restrictive for insert to authenticated
  with check ((select public.has_perm((select auth.uid()), 'field-reports.create')));

drop policy if exists reports_office_delete on public.field_reports;
create policy reports_office_delete on public.field_reports
  for delete to authenticated
  using ((select public.current_user_role()) in ('office_staff', 'owner')
    and (select public.has_perm((select auth.uid()), 'mod.field-reports'))
    and status in ('pending', 'archived'));

drop policy if exists reports_office_merge on public.field_reports;
create policy reports_office_merge on public.field_reports
  for update to authenticated
  using ((select public.current_user_role()) in ('site_supervisor', 'office_staff', 'owner')
    and ((select public.has_perm((select auth.uid()), 'mod.field-reports'))
      or (select public.has_perm((select auth.uid()), 'logs.write'))
      or (select public.has_perm((select auth.uid()), 'mod.approvals'))))
  with check ((select public.current_user_role()) in ('site_supervisor', 'office_staff', 'owner')
    and ((select public.has_perm((select auth.uid()), 'mod.field-reports'))
      or (select public.has_perm((select auth.uid()), 'logs.write'))
      or (select public.has_perm((select auth.uid()), 'mod.approvals'))));

drop policy if exists attendance_insert_own on public.attendance_events;
create policy attendance_insert_own on public.attendance_events
  for insert to authenticated
  with check (user_id = (select auth.uid())
    and (select public.has_perm((select auth.uid()), 'mod.attendance')));

drop policy if exists day_off_insert_own on public.day_off_requests;
create policy day_off_insert_own on public.day_off_requests
  for insert to authenticated
  with check (user_id = (select auth.uid())
    and (select public.has_perm((select auth.uid()), 'mod.attendance')));


-- --------------------------------------------------------------------------
-- 5. 人事資料誰讀得到(自己的那幾列照舊讀得到;薪資金額的表本來就看 payroll.money)
-- --------------------------------------------------------------------------

drop policy if exists employees_read on public.employees;
create policy employees_read on public.employees
  for select to authenticated
  using ((select public.has_perm((select auth.uid()), 'mod.staff'))
    or (select public.has_perm((select auth.uid()), 'mod.accounts'))
    or (select public.has_perm((select auth.uid()), 'mod.payroll-attendance'))
    or (select public.has_perm((select auth.uid()), 'mod.payroll'))
    or (select public.has_perm((select auth.uid()), 'payroll.money')));

drop policy if exists attendance_days_read on public.attendance_days;
create policy attendance_days_read on public.attendance_days
  for select to authenticated
  using (user_id = (select auth.uid())
    or (select public.has_perm((select auth.uid()), 'mod.payroll-attendance'))
    or (select public.has_perm((select auth.uid()), 'payroll.money')));

drop policy if exists pay_runs_read on public.pay_runs;
create policy pay_runs_read on public.pay_runs
  for select to authenticated
  using ((select public.has_perm((select auth.uid()), 'mod.payroll-attendance'))
    or (select public.has_perm((select auth.uid()), 'mod.payroll'))
    or (select public.has_perm((select auth.uid()), 'payroll.money')));

drop policy if exists schedule_entries_read on public.schedule_entries;
create policy schedule_entries_read on public.schedule_entries
  for select to authenticated
  using (user_id = (select auth.uid())
    or (select public.has_perm((select auth.uid()), 'mod.schedule'))
    or (select public.has_perm((select auth.uid()), 'reports.manage')));

drop policy if exists day_off_read on public.day_off_requests;
create policy day_off_read on public.day_off_requests
  for select to authenticated
  using (user_id = (select auth.uid())
    or (select public.has_perm((select auth.uid()), 'mod.schedule'))
    or (select public.has_perm((select auth.uid()), 'reports.manage')));


-- 操作紀錄:「管理用報表」;薪資類的表仍要有薪資金額

drop policy if exists audit_logs_select_staff_owner on public.audit_logs;
create policy audit_logs_select_staff_owner on public.audit_logs
  for select to authenticated
  using ((select public.has_perm((select auth.uid()), 'reports.manage'))
    and (
      table_name not in ('employee_pay_profiles', 'employee_pay_items', 'pay_month_items',
                         'employee_insurance', 'pay_slips', 'report_bonus_rules')
      or public.has_payroll_access()
    ));

-- --------------------------------------------------------------------------
-- 6. 舊欄位「可處理薪資」→ 個人權限的同步:只在那一欄真的改了才動
-- --------------------------------------------------------------------------
drop trigger if exists trg_profiles_payroll_perm on public.profiles;
create trigger trg_profiles_payroll_perm
  after update of can_manage_payroll on public.profiles
  for each row when (old.can_manage_payroll is distinct from new.can_manage_payroll)
  execute function public.sync_payroll_perm_from_profile();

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
    ('site_supervisor', 'mod.me'),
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
-- 自我檢查:任一不符就整筆 rollback。後半段拿現有帳號實際試一次再全部撤掉
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  v_office uuid;
  v_field uuid;
  v_sup uuid;
  v_case uuid;
begin
  -- 這幾張表不該再有「只看角色」的寫入 policy(請假代理人的除外)
  select count(*) into n from pg_policies
   where schemaname = 'public'
     and tablename in ('cases', 'case_work_items', 'extra_contracts', 'tender_imports', 'daily_logs',
                       'log_approvals', 'field_reports', 'attendance_events', 'employees', 'attendance_days',
                       'pay_runs', 'schedule_entries')
     and policyname not like '%proxy%'
     and coalesce(qual, '') || coalesce(with_check, '') like '%current_user_role%'
     and coalesce(qual, '') || coalesce(with_check, '') not like '%has_perm%';
  if n <> 0 then raise exception '還有 % 條 policy 只看角色', n; end if;

  select count(*) into n from public.role_perm_defaults
   where (role, perm_key) in (('office_staff', 'mod.attendance'), ('office_staff', 'cases.manage'),
                              ('site_supervisor', 'logs.write'), ('field_assistant', 'field-reports.create'));
  if n <> 4 then raise exception '角色預設不完整'; end if;

  select p.id into v_office from public.profiles p
   where p.is_active and p.role = 'office_staff'
     and not exists (select 1 from public.user_perm_overrides o where o.user_id = p.id) limit 1;
  select p.id into v_field from public.profiles p
   where p.is_active and p.role = 'field_assistant'
     and not exists (select 1 from public.user_perm_overrides o where o.user_id = p.id) limit 1;
  select p.id into v_sup from public.profiles p
   where p.is_active and p.role = 'site_supervisor'
     and not exists (select 1 from public.user_perm_overrides o where o.user_id = p.id) limit 1;
  select id into v_case from public.cases limit 1;
  if v_office is null or v_field is null or v_sup is null or v_case is null then
    raise notice '帳號或案件不夠,略過實際演練';
    return;
  end if;

  begin
    -- 助理:預設能改案件;關掉「開案與修改案件」就不行
    perform set_config('request.jwt.claims', json_build_object('sub', v_office, 'role', 'authenticated')::text, true);
    set local role authenticated;
    update public.cases set name = name where id = v_case;
    get diagnostics n = row_count;
    if n <> 1 then raise exception '助理預設應該能改案件'; end if;
    select count(*) into n from public.employees;
    if n = 0 then raise exception '助理預設應該讀得到員工名冊'; end if;
    reset role;
    insert into public.user_perm_overrides (user_id, perm_key, effect)
      values (v_office, 'cases.manage', 'deny');
    set local role authenticated;
    update public.cases set name = name where id = v_case;
    get diagnostics n = row_count;
    if n <> 0 then raise exception '關掉「開案與修改案件」之後還改得動案件'; end if;
    reset role;

    -- 主任:預設不能改案件、讀不到名冊;單獨打開就可以
    perform set_config('request.jwt.claims', json_build_object('sub', v_sup, 'role', 'authenticated')::text, true);
    set local role authenticated;
    update public.cases set name = name where id = v_case;
    get diagnostics n = row_count;
    if n <> 0 then raise exception '主任預設不該能改案件'; end if;
    select count(*) into n from public.employees;
    if n <> 0 then raise exception '主任預設不該讀得到員工名冊'; end if;
    reset role;
    insert into public.user_perm_overrides (user_id, perm_key, effect)
      values (v_sup, 'cases.manage', 'grant'), (v_sup, 'mod.staff', 'grant');
    set local role authenticated;
    update public.cases set name = name where id = v_case;
    get diagnostics n = row_count;
    if n <> 1 then raise exception '單獨打開之後主任應該能改案件'; end if;
    select count(*) into n from public.employees;
    if n = 0 then raise exception '單獨打開之後主任應該讀得到員工名冊'; end if;
    reset role;

    -- 現場人員:預設能打卡;關掉就不行
    perform set_config('request.jwt.claims', json_build_object('sub', v_field, 'role', 'authenticated')::text, true);
    set local role authenticated;
    insert into public.attendance_events (user_id, event_type) values (v_field, 'clock_in');
    reset role;
    insert into public.user_perm_overrides (user_id, perm_key, effect)
      values (v_field, 'mod.attendance', 'deny');
    set local role authenticated;
    begin
      insert into public.attendance_events (user_id, event_type) values (v_field, 'clock_out');
      raise exception '關掉打卡之後還打得了卡';
    exception when insufficient_privilege then null;
    end;
    reset role;

    raise exception using errcode = 'YM999', message = 'undo';
  exception when sqlstate 'YM999' then null;
  end;
end $$;
