-- ============================================================================
-- Migration 2.55 — 打卡上線:按下去的時間、補送、固定地點、重送不重複
--
-- 做什麼
--   1. attendance_events 加四欄
--        received_at      伺服器收到的時間(created_at 維持「按下去的時間」,所有報表與計算照舊看它)
--        client_event_id  手機產生的編號,同一次打卡重送也只會有一筆
--        place_id / place_name  固定地點(辦公室、倉庫);名字存當下的,之後改名不影響舊紀錄
--   2. 新增打卡的守門 trigger:登入者自己打的卡,收到的時間由資料庫蓋、
--      按下去的時間不能在未來、不能早於 7 天前、來源不能自稱「補登」
--      (辦公室補登走 service role,不受影響)
--   3. field_reports 加 client_id,同一次回報重送也只會有一筆
--   4. 角色預設補 mod.me(我的資料;只補不刪)
--
-- 固定地點的清單放 app_settings 的 attendance.places,由網頁新增,這裡不種資料。
--
-- 需先跑 2.21、2.26、2.34、2.48(角色預設種子要依序:2.54 之後)。
-- **要先套再部署程式**:新程式會寫、會讀這幾欄,沒有的話打卡會失敗。
-- 先套了、程式還是舊的也沒關係:舊程式不帶新欄位,照常打卡。
-- 跑法:Supabase SQL Editor 貼上執行,或 MCP apply_migration。重跑安全。
--
-- 還原(程式要先退回舊版):
--   drop trigger if exists trg_attendance_events_guard on public.attendance_events;
--   drop function if exists public.guard_attendance_event();
--   delete from public.role_perm_defaults where perm_key = 'mod.me';
--   新欄位留著不影響舊程式;不要 drop(會丟掉補送與地點的紀錄)。
-- ============================================================================

-- --------------------------------------------------------------------------
-- 1. 打卡紀錄的新欄位
--    received_at 先加欄位(舊資料維持 null = 不知道),再給預設值
-- --------------------------------------------------------------------------
alter table public.attendance_events
  add column if not exists received_at timestamptz,
  add column if not exists client_event_id uuid,
  add column if not exists place_id text,
  add column if not exists place_name text;
alter table public.attendance_events alter column received_at set default now();

alter table public.attendance_events drop constraint if exists attendance_events_place_check;
alter table public.attendance_events add constraint attendance_events_place_check check (
  (place_id is null) = (place_name is null)
  and (place_id is null or case_id is null)
  and (place_name is null or char_length(place_name) <= 60)
);

create unique index if not exists attendance_events_client_event_uidx
  on public.attendance_events (client_event_id) where client_event_id is not null;

comment on column public.attendance_events.created_at is '打卡時間 = 按下去的時間(離線打卡也是),不是送到的時間';
comment on column public.attendance_events.received_at is '伺服器收到的時間;比 created_at 晚很多 = 離線後補送。2.55 以前的資料是 null';

-- --------------------------------------------------------------------------
-- 2. 守門
-- --------------------------------------------------------------------------
create or replace function public.guard_attendance_event()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- 辦公室補登走 service role,時間由那邊決定
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  new.received_at := now();
  if new.created_at is null then new.created_at := now(); end if;
  if new.created_at > now() + interval '1 minute' then
    raise exception '打卡時間不能在未來' using errcode = 'YM020';
  end if;
  if new.created_at > now() then new.created_at := now(); end if;
  if new.created_at < now() - interval '7 days 5 minutes' then
    raise exception '超過 7 天的打卡不能補送,請辦公室補登' using errcode = 'YM021';
  end if;
  if new.source not in ('web', 'liff') then
    raise exception '補登只能由辦公室做' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.guard_attendance_event() from public, anon, authenticated;

drop trigger if exists trg_attendance_events_guard on public.attendance_events;
create trigger trg_attendance_events_guard
  before insert on public.attendance_events
  for each row execute function public.guard_attendance_event();

-- --------------------------------------------------------------------------
-- 3. 現場回報:重送不重複
-- --------------------------------------------------------------------------
alter table public.field_reports add column if not exists client_id uuid;
create unique index if not exists field_reports_client_uidx
  on public.field_reports (client_id) where client_id is not null;

-- --------------------------------------------------------------------------
-- 4. 角色預設:我的資料(由 lib/modules.ts 的 rolePermPairs() 產生;測試會比對這一段;只補不刪)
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
-- 自我檢查:任一不符就整筆 rollback。最後一段用一個現有帳號實際打卡再撤掉
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  v_user uuid;
  v_client uuid := gen_random_uuid();
  v_received timestamptz;
begin
  select count(*) into n from information_schema.columns
   where table_schema = 'public' and (
     (table_name = 'attendance_events' and column_name in ('received_at', 'client_event_id', 'place_id', 'place_name'))
     or (table_name = 'field_reports' and column_name = 'client_id'));
  if n <> 5 then raise exception '新欄位應該有 5 個,現在 % 個', n; end if;
  select count(*) into n from public.role_perm_defaults where perm_key = 'mod.me';
  if n <> 3 then raise exception '我的資料的角色預設應該有 3 列,現在 % 列', n; end if;

  select id into v_user from public.profiles where is_active and role = 'field_assistant' limit 1;
  if v_user is null then
    raise notice '沒有啟用中的現場人員帳號,略過實際演練';
    return;
  end if;

  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
    set local role authenticated;

    -- 兩小時前按的、現在才送到:時間照留,收到的時間由資料庫蓋
    insert into public.attendance_events (user_id, event_type, created_at, received_at, client_event_id)
      values (v_user, 'clock_in', now() - interval '2 hours', now() - interval '2 hours', v_client)
      returning received_at into v_received;
    if v_received <> now() then raise exception '收到的時間沒有由資料庫蓋'; end if;

    begin
      insert into public.attendance_events (user_id, event_type, client_event_id) values (v_user, 'clock_in', v_client);
      raise exception '重送沒有被擋';
    exception when unique_violation then null;
    end;
    begin
      insert into public.attendance_events (user_id, event_type, created_at) values (v_user, 'clock_in', now() + interval '1 hour');
      raise exception '未來的時間沒有被擋';
    exception when sqlstate 'YM020' then null;
    end;
    begin
      insert into public.attendance_events (user_id, event_type, created_at) values (v_user, 'clock_in', now() - interval '30 days');
      raise exception '太久以前的時間沒有被擋';
    exception when sqlstate 'YM021' then null;
    end;
    begin
      insert into public.attendance_events (user_id, event_type, source) values (v_user, 'clock_in', 'manual');
      raise exception '自稱補登沒有被擋';
    exception when insufficient_privilege then null;
    end;

    raise exception using errcode = 'YM999', message = 'undo';
  exception when sqlstate 'YM999' then null;
  end;
end $$;
