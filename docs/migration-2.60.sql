-- ============================================================================
-- Migration 2.60 — 薪資規則(app_settings 的 payroll.*)只有伺服器讀得到
--
-- 為什麼
--   2026-12-26 Phil:員工看不到比例、上限、加給、資格門檻。畫面上本來就沒有顯示,
--   但 app_settings 是「登入的人都能讀」(2.34),薪資規則也放在這張表。
--
-- 做什麼
--   app_settings 的讀取規則改成:payroll.* 以外的設定照舊登入者都能讀;payroll.* 任何登入者的連線都讀不到,
--   由伺服器端(service role)在驗過頁面權限之後讀(lib/payroll/settings.ts 的 loadPayrollSettings)。
--
-- ⚠ 一定要「程式先上線、再套這支」。舊程式用登入者的連線讀薪資規則,讀不到會安靜地改用預設值,
--   薪資試算會變成另一套規則。新程式在套之前、之後都能跑。
--
-- 需先跑 2.34。跑法:Supabase SQL Editor 貼上執行,或 MCP apply_migration。重跑安全。
-- 還原:重跑 2.34 的 app_settings_select_all。
-- ============================================================================

drop policy if exists app_settings_select_all on public.app_settings;
create policy app_settings_select_all on public.app_settings
  for select
  to authenticated
  using (key not like 'payroll.%');

-- 自我檢查:只有這一條 SELECT policy,而且真的擋住 payroll.*
do $$
declare
  n int;
begin
  select count(*) into n
  from pg_policies
  where schemaname = 'public' and tablename = 'app_settings' and cmd in ('SELECT', 'ALL');
  if n <> 1 then
    raise exception 'app_settings 的讀取規則應該只有 1 條,現在有 % 條', n;
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'app_settings'
      and policyname = 'app_settings_select_all' and qual like '%payroll.%'
  ) then
    raise exception 'app_settings_select_all 沒有擋住 payroll.*';
  end if;
end $$;
