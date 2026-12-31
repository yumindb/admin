-- ==========================================================================
-- Migration 2.50 — 員工薪資單(D4):本人讀得到自己已結算的薪資單
-- ==========================================================================
-- 用途:
--   月結(2.46)鎖定時,每人一張薪資單存進 pay_slips。到這支為止只有薪資權限的人
--   (核定人、被勾「可處理薪資」的助理)讀得到;員工本人看不到自己的。
--   這支讓員工在 /payslip 看自己的:
--
--   1. pay_slips 加一條讀取 policy pay_slips_self_read:
--        本人的(user_id = auth.uid())
--        而且那個月是已鎖定(is_pay_month_closed — 重新開啟時快照本來就整批刪掉,這裡再擋一次)
--        而且帳號是啟用中(current_user_role() 對停用帳號回 null)
--      原本的 pay_slips_read(has_payroll_access())不動;permissive policy 之間是 OR。
--      草稿(試算)、別人的、還沒鎖的月份都讀不到。寫入仍然只有 close_pay_month()(service role)。
--
--   2. role_perm_defaults 種子補上「我的薪資單」(lib/modules.ts 新增 payslip):
--        現場人員、工地主任、辦公室助理有 mod.payslip(導覽列出現「薪資單」)。
--        核定人、審閱人通常不在點名名單上,沒有入口;頁面本身不擋。
--      只補不刪(on conflict do nothing):其他分支的 migration 可能已經寫了別的列。
--
-- 沒有新資料表、沒有改任何既有 policy。
-- 跑法:Supabase SQL Editor 貼上執行,或 MCP apply_migration。冪等。需先跑 2.46、2.48。
-- 還原:drop policy if exists pay_slips_self_read on public.pay_slips;
--       delete from public.role_perm_defaults where perm_key = 'mod.payslip';
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. 本人讀自己已鎖定的薪資單
-- --------------------------------------------------------------------------
drop policy if exists pay_slips_self_read on public.pay_slips;
create policy pay_slips_self_read on public.pay_slips
  for select to authenticated
  using (
    user_id = (select auth.uid())
    and public.current_user_role() is not null
    and public.is_pay_month_closed(pay_month)
  );

-- --------------------------------------------------------------------------
-- 2. role_perm_defaults:補上現在功能清單的列(多了 mod.payslip)
--    種子由 lib/modules.ts 的 rolePermPairs() 產生;lib/__tests__/perms.test.ts 比對這一段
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
    ('owner', 'mod.approvals'),
    ('owner', 'mod.cases'),
    ('owner', 'mod.dashboard'),
    ('owner', 'mod.field-reports'),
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

-- --------------------------------------------------------------------------
-- 3. 自我檢查
-- --------------------------------------------------------------------------
do $$
declare n int;
begin
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = 'pay_slips' and cmd = 'SELECT';
  if n <> 2 then
    raise exception '自我檢查失敗:pay_slips 應有 2 條讀取 policy(pay_slips_read、pay_slips_self_read),實際 %', n;
  end if;

  select count(*) into n from public.role_perm_defaults where perm_key = 'mod.payslip';
  if n <> 3 then
    raise exception '自我檢查失敗:mod.payslip 應給 3 個角色,實際 %', n;
  end if;

  if exists (select 1 from public.role_perm_defaults
              where perm_key = 'mod.payslip' and role in ('owner', 'reviewer')) then
    raise exception '自我檢查失敗:mod.payslip 不該給核定人或審閱人';
  end if;
end $$;
