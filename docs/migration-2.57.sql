-- ============================================================================
-- Migration 2.57 — 2027-01 薪資新制要用的欄位
--
-- 做什麼
--   1. attendance_days 加兩欄
--        reported  那天的回報合格(每個去過的工地都有回報或施工日誌);回報獎金看這一欄
--        ot_comp   月薪人員那天的加班:null 照公司規則、true 換補休、false 給加班費
--                  (false 只有在規則設定開放「月薪加班可以選給加班費」時才算數)
--   2. employees 加三欄
--        supervisor_id  直屬主管(另一位員工;連帳號換 id 時自動跟著換)
--        duties         公司職務:deputy = 協理、accountant = 會計;可以都沒有、也可以兩個都是
--        perf_bonus     有沒有季績效獎金(預設有)
--      只是登記「誰是什麼」,**不會多給任何權限**
--   3. pay_runs 加 reopen_reason;reopen_pay_month 多一個要寫原因的版本
--      (舊的兩個參數版本留著,程式還沒換的環境照樣能用)
--
-- 需先跑 2.44、2.46、2.54。只加不改:先套了、程式還是舊的也沒關係。
-- 跑法:Supabase SQL Editor 貼上執行,或 MCP apply_migration。重跑安全。
--
-- 還原(程式要先退回舊版):
--   drop function if exists public.reopen_pay_month(text, uuid, text);
--   新欄位留著不影響舊程式;不要 drop(會丟掉回報合格、直屬主管與重開原因)。
-- ============================================================================

-- --------------------------------------------------------------------------
-- 1. 出勤登記
-- --------------------------------------------------------------------------
alter table public.attendance_days add column if not exists reported boolean not null default false;
alter table public.attendance_days add column if not exists ot_comp boolean;

comment on column public.attendance_days.reported is
  '那天的回報合格(每個去過的工地都有回報或施工日誌);會計可以改。回報獎金 = 合格天數 × 規則設定的金額';
comment on column public.attendance_days.ot_comp is
  '月薪人員那天的加班:null 照公司規則(換補休)、true 換補休、false 給加班費。日薪人員不看這一欄';

-- --------------------------------------------------------------------------
-- 2. 員工資料
-- --------------------------------------------------------------------------
alter table public.employees add column if not exists supervisor_id uuid;
alter table public.employees add column if not exists duties text[] not null default '{}';
alter table public.employees add column if not exists perf_bonus boolean not null default true;

do $$ begin
  alter table public.employees add constraint employees_supervisor_id_fkey
    foreign key (supervisor_id) references public.employees(id) on update cascade on delete set null;
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.employees add constraint employees_supervisor_not_self
    check (supervisor_id is null or supervisor_id <> id);
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.employees add constraint employees_duties_known
    check (duties <@ array['deputy', 'accountant']::text[]);
exception when duplicate_object then null; end $$;

create index if not exists employees_supervisor_idx on public.employees(supervisor_id) where supervisor_id is not null;

comment on column public.employees.supervisor_id is '直屬主管(employees.id)。只是登記,不給權限';
comment on column public.employees.duties is '公司職務:deputy = 協理、accountant = 會計。只是登記,不給權限';
comment on column public.employees.perf_bonus is '有沒有季績效獎金;false = 不適用';

-- --------------------------------------------------------------------------
-- 3. 月結重新開啟要寫原因
-- --------------------------------------------------------------------------
alter table public.pay_runs add column if not exists reopen_reason text;

create or replace function public.reopen_pay_month(p_month text, p_actor uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run uuid;
begin
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception '要寫重新開啟的原因' using errcode = 'YM004';
  end if;
  v_run := public.reopen_pay_month(p_month, p_actor);
  update public.pay_runs set reopen_reason = left(btrim(p_reason), 200) where id = v_run;
  return v_run;
end $$;
revoke execute on function public.reopen_pay_month(text, uuid, text) from public, anon, authenticated;
grant execute on function public.reopen_pay_month(text, uuid, text) to service_role;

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
   where table_schema = 'public'
     and (table_name, column_name) in (
       ('attendance_days', 'reported'), ('attendance_days', 'ot_comp'),
       ('employees', 'supervisor_id'), ('employees', 'duties'), ('employees', 'perf_bonus'),
       ('pay_runs', 'reopen_reason'));
  if n <> 6 then raise exception '新欄位應該有 6 個,現在 % 個', n; end if;

  if has_function_privilege('authenticated', 'public.reopen_pay_month(text, uuid, text)', 'execute')
     or has_function_privilege('anon', 'public.reopen_pay_month(text, uuid, text)', 'execute') then
    raise exception '重新開啟不該讓一般登入者直接執行';
  end if;

  select id into v_emp from public.employees limit 1;
  if v_emp is not null then
    begin
      update public.employees set supervisor_id = v_emp where id = v_emp;
      raise exception '自己當自己的主管沒有被擋';
    exception when check_violation then null;
    end;
    begin
      update public.employees set duties = array['boss'] where id = v_emp;
      raise exception '不認識的職務沒有被擋';
    exception when check_violation then null;
    end;
  end if;

  begin
    perform public.reopen_pay_month('2000-01', null, '  ');
    raise exception '沒寫原因沒有被擋';
  exception when sqlstate 'YM004' then null;
  end;
end $$;
