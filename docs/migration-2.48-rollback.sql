-- ==========================================================================
-- Migration 2.48 還原腳本
-- ==========================================================================
-- 什麼時候用:套了 migration-2.48 之後,薪資金額的權限判斷出問題,要回到原本的做法。
-- 做什麼(整套拿掉):
--   1. has_payroll_access() 改回 migration-2.40 的定義(直接看 profiles.can_manage_payroll)
--   2. 拿掉 profiles 上的同步 trigger 與函式
--   3. 拿掉 has_perm() 與兩張表(role_perm_defaults、user_perm_overrides)
-- 為什麼連表一起拿掉:程式端在表存在時是讀 user_perm_overrides 判斷薪資金額的;只拿掉 trigger、
--   留著表,勾選「可處理薪資」就不會再同步進去,畫面與資料庫會各說各話。表不在了,
--   程式會自動退回「角色預設 + can_manage_payroll 欄位」,跟 2.48 之前完全一樣。
-- 會消失的資料:user_perm_overrides 的列。payroll.money 的開通可以從欄位重建(重跑 2.48 就會轉回來);
--   其他權限的個人開通 / 關閉(如果之後有的話)要先自己留一份:
--     select * from public.user_perm_overrides;
-- 冪等。
-- ==========================================================================

create or replace function public.has_payroll_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
     where id = auth.uid()
       and is_active
       and (role = 'owner' or (role = 'office_staff' and can_manage_payroll))
  )
$$;
revoke execute on function public.has_payroll_access() from public, anon;
grant execute on function public.has_payroll_access() to authenticated, service_role;

drop trigger if exists trg_profiles_payroll_perm on public.profiles;
drop function if exists public.sync_payroll_perm_from_profile();

drop function if exists public.has_perm(uuid, text);
drop table if exists public.user_perm_overrides;
drop table if exists public.role_perm_defaults;

notify pgrst, 'reload schema';

-- 自我檢查
do $$
begin
  if to_regclass('public.user_perm_overrides') is not null
     or to_regclass('public.role_perm_defaults') is not null then
    raise exception '還原失敗:權限表還在';
  end if;
  if not has_function_privilege('authenticated', 'public.has_payroll_access()', 'execute') then
    raise exception '還原失敗:authenticated 不能執行 has_payroll_access()';
  end if;
end $$;
