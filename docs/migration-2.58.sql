-- ============================================================================
-- Migration 2.58 — 員工的系統權限級別(1–4)
--
-- 做什麼
--   employees 加 tier:1 員工、2 加收據上傳與 AI 助理、3 再加財務、4 全部。預設 1。
--   **現在只是登記,沒有任何程式或 RLS 看這一欄**:收據、財務、AI 助理開放時才會照它。
--   級別 4 不等於核定人 — 能不能核定、看薪資,看的是帳號的角色與 lib/perms。
--   只有核定人能改,由 app/(app)/staff/actions.ts 擋(employees 本來就只能用 service role 寫)。
--
-- 需先跑 2.54。跟 2.56、2.57 沒有先後關係。只加不改:先套了、程式還是舊的也沒關係。
-- 跑法:Supabase SQL Editor 貼上執行,或 MCP apply_migration。重跑安全(不會蓋掉已經設好的級別)。
--
-- 還原(程式要先退回舊版):欄位留著不影響舊程式,不用動。真的要拿掉:
--   alter table public.employees drop column if exists tier;   -- 會丟掉已經設好的級別
-- ============================================================================

alter table public.employees add column if not exists tier smallint not null default 1;

do $$ begin
  alter table public.employees add constraint employees_tier_range check (tier between 1 and 4);
exception when duplicate_object then null; end $$;

comment on column public.employees.tier is
  '系統權限級別 1–4。只是登記,現在不給任何權限;4 不等於核定人';

notify pgrst, 'reload schema';

-- --------------------------------------------------------------------------
-- 自我檢查:任一不符就整筆 rollback
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  v_emp uuid;
begin
  select count(*) into n from information_schema.columns
   where table_schema = 'public' and table_name = 'employees' and column_name = 'tier'
     and data_type = 'smallint' and is_nullable = 'NO' and column_default like '1%';
  if n <> 1 then raise exception 'employees.tier 沒有建好(要 smallint、不可空、預設 1)'; end if;

  if has_table_privilege('authenticated', 'public.employees', 'update')
     or has_table_privilege('anon', 'public.employees', 'update') then
    raise exception 'employees 不該讓一般登入者直接改';
  end if;

  select id into v_emp from public.employees limit 1;
  if v_emp is not null then
    begin
      update public.employees set tier = 5 where id = v_emp;
      raise exception '超出 1–4 的級別沒有被擋';
    exception when check_violation then null;
    end;
  end if;
end $$;
