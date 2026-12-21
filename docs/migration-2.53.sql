-- ==========================================================================
-- Migration 2.53 — 管理員後台：角色預設補一列＋紀錄補上「是誰、動到哪一筆」
-- ==========================================================================
-- 用途:
--   1. role_perm_defaults 補 (owner, mod.admin) — 「管理員後台」只給核定人(系統管理者走環境變數名單)
--   2. audit_logs 加 request_id;留底 trigger 補上「是誰改的」與「是哪一次操作」
--      為什麼:伺服器用 service role 寫的資料,auth.uid() 是空的,操作紀錄只看得到「(系統)」。
--      做法:程式寫入時附上 x-ym-uid / x-ym-rid 兩個 header(lib/supabase/server.ts),trigger 讀進來。
--      x-ym-uid **只在 service role 連線時**相信(一般登入者自己帶這個 header 沒有用),只用來記錄、不做授權。
--   3. request_logs 加 target / detail — 新增、批次這類「網址看不出是哪一筆」的操作,記下動到什麼
--
-- 設計:
--   - 補資訊的部分失敗(header 不是 uuid、帳號不存在)一律當作沒有,**絕不擋住原本的寫入**
--   - 以前的紀錄不回頭補:不知道就是不知道
--   - 沒跑這支也不會壞:程式發現沒有那幾欄就照舊寫
--
-- 跑法:Supabase SQL Editor 貼上執行,或 MCP apply_migration。冪等。需先跑 2.19、2.39、2.48。
-- 還原:audit_trigger_fn 換回 2.19 的版本;三個欄位與 audit_request_context() 可以留著。
-- ==========================================================================

-- 1. 欄位
alter table public.audit_logs   add column if not exists request_id uuid;
alter table public.request_logs add column if not exists target text;
alter table public.request_logs add column if not exists detail text;
comment on column public.audit_logs.request_id is '對應 request_logs.request_id:是哪一次操作改的(2.53 起)';
comment on column public.request_logs.target is '這次操作動到哪一筆(站內路徑),程式用 noteActivity() 填';
comment on column public.request_logs.detail is '一句補充(送出、3 份…);不放金額與薪資內容';

-- 2. 從 header 讀「誰、哪一次操作」
create or replace function public.audit_request_context(out actor uuid, out request_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  h jsonb;
begin
  actor := auth.uid();
  h := nullif(current_setting('request.headers', true), '')::jsonb;
  if h is null then return; end if;
  if actor is null and coalesce((select auth.jwt()) ->> 'role', '') = 'service_role' then
    select p.id into actor from public.profiles p where p.id = nullif(h ->> 'x-ym-uid', '')::uuid;
  end if;
  request_id := nullif(h ->> 'x-ym-rid', '')::uuid;
exception when others then
  return;
end $$;
revoke execute on function public.audit_request_context() from public, anon, authenticated;

-- 3. 留底 trigger:跟 2.19 一樣,只多了 changed_by 的來源與 request_id
create or replace function public.audit_trigger_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  before_v jsonb;
  after_v jsonb;
  changed text[];
  k text;
  watched_cols text[];
  ctx record;
begin
  if TG_OP = 'DELETE' then
    select * into ctx from public.audit_request_context();
    insert into public.audit_logs(table_name, record_id, action, changed_by, before_values, request_id)
    values (TG_TABLE_NAME, OLD.id, 'delete', ctx.actor, to_jsonb(OLD), ctx.request_id);
    return OLD;
  end if;

  before_v := to_jsonb(OLD);
  after_v := to_jsonb(NEW);
  changed := array[]::text[];

  if TG_NARGS > 0 then
    watched_cols := TG_ARGV::text[];
    foreach k in array watched_cols loop
      if before_v->k is distinct from after_v->k then
        changed := array_append(changed, k);
      end if;
    end loop;
  else
    for k in select jsonb_object_keys(before_v) loop
      if k = 'updated_at' then continue; end if;
      if before_v->k is distinct from after_v->k then
        changed := array_append(changed, k);
      end if;
    end loop;
  end if;

  if array_length(changed, 1) > 0 then
    select * into ctx from public.audit_request_context();
    insert into public.audit_logs(
      table_name, record_id, action, changed_by,
      changed_fields, before_values, after_values, request_id
    )
    values (
      TG_TABLE_NAME, NEW.id, 'update', ctx.actor,
      changed, before_v, after_v, ctx.request_id
    );
  end if;

  return NEW;
end;
$$;

-- 4. 角色預設(由 lib/modules.ts 的 rolePermPairs() 產生;測試會比對這一段;只補不刪)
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
    ('site_supervisor', 'mod.messages'),
    ('site_supervisor', 'mod.my-cases'),
    ('site_supervisor', 'mod.payslip'),
    ('site_supervisor', 'mod.reports'),
    ('site_supervisor', 'mod.schedule')
  ) as v(role, perm_key)
on conflict (role, perm_key) do nothing;
-- <<< role_perm_defaults:end

-- 5. 自我檢查
do $$
begin
  if not exists (select 1 from public.role_perm_defaults where role = 'owner' and perm_key = 'mod.admin') then
    raise exception 'owner / mod.admin 沒寫進去';
  end if;
  if (select count(*) from information_schema.columns
       where table_schema = 'public'
         and (table_name, column_name) in (('audit_logs','request_id'),('request_logs','target'),('request_logs','detail'))) <> 3 then
    raise exception '紀錄的欄位沒加齊';
  end if;
  if has_function_privilege('authenticated', 'public.audit_request_context()', 'execute') then
    raise exception 'audit_request_context() 不應該開給一般登入者';
  end if;
end $$;
