-- ==========================================================================
-- Migration 2.44 — 每日出勤登記(attendance_days)
-- ==========================================================================
-- 用途:
--   2026-11 老闆娘給的實際薪資檔確認:裕民算薪水的依據是**會計每天點名**,不是 GPS 打卡、
--   也不是排班表(裕民沒有排班表;工地人員想請假就跟工地的頭說)。
--   每人每天記:出勤 1 / 0.5 / 0、去了哪些工地(可多個)、加班小時、備註(特休 / 颱風 / 補休…)。
--   工地人員以「天」計薪,只有加班算小時。這張表就是她 Excel 上半部的那張格子,
--   也是之後月結(出勤天數 × 日薪 + 加班費)的唯一輸入。
--
-- 設計:
--   - 一人一天一列(unique)。**沒有列 = 還沒點名**;days = 0 的列 = 明確記「沒來」
--     (通常帶備註:特休 / 病假 / 颱風),兩者要分得出來。
--   - sites 是 jsonb 陣列 [{ "case_id": uuid?, "label": text }]:工地多半對得到案件,
--     但也有「20號倉庫」「桃機辦證」這種不是案件的地方,所以 label 一定有、case_id 可無。
--   - ot_hours 用 0.5 為單位(numeric(4,1))。
--   - source:'manual' 會計手填;'log' 之後由施工日誌的上工名單帶入(保留欄位)。
--   - 有 id uuid 是為了掛既有的 audit_trigger_fn()(用 NEW.id 當 record_id)— 出勤是薪資依據,
--     誰改了哪一天要留底。
--   - RLS:本人 + office_staff / owner 可讀;寫入只走 service-role
--     (server action 先 requireRole office_staff / owner)。不開 INSERT / UPDATE / DELETE policy。
--
-- 跑法:Supabase SQL Editor 貼上執行。冪等。
-- 狀態:✅ 2026-11-28 已套用正式站(MCP;事前乾跑、事後唯讀驗證)。
-- ==========================================================================

create table if not exists public.attendance_days (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  work_date   date not null,
  days        numeric(2,1) not null check (days in (0, 0.5, 1)),
  ot_hours    numeric(4,1) not null default 0 check (ot_hours >= 0 and ot_hours <= 24),
  sites       jsonb not null default '[]'::jsonb check (jsonb_typeof(sites) = 'array'),
  note        text,
  source      text not null default 'manual' check (source in ('manual', 'log')),
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint attendance_days_one_per_day unique (user_id, work_date)
);

comment on table public.attendance_days is
  '每日出勤登記(會計點名):一人一天一列。沒有列 = 還沒點名;days = 0 = 明確記沒來。月結的出勤天數與加班小時以這張表為準。';

create index if not exists attendance_days_date_idx on public.attendance_days(work_date);

do $$ begin
  create trigger trg_attendance_days_updated_at before update on public.attendance_days
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;

do $$ begin
  create trigger trg_attendance_days_audit
    after update or delete on public.attendance_days
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

alter table public.attendance_days enable row level security;

drop policy if exists attendance_days_read on public.attendance_days;
create policy attendance_days_read on public.attendance_days
  for select to authenticated
  using (
    user_id = auth.uid()
    or public.current_user_role() in ('office_staff', 'owner')
  );
-- 寫入只走 service-role

-- 出勤名單:哪些帳號要出現在點名表(預設:核定人不列,其餘啟用中的都列;可在頁面上調整)
insert into public.app_settings (key, value, description) values
  ('payroll.roster',
   '{"included": [], "excluded": []}',
   '出勤名單:included = 一定要列(例如要點名的核定人帳號);excluded = 不列(測試帳號、不計薪的人)。沒列在兩邊的:核定人不列,其餘都列')
on conflict (key) do nothing;

notify pgrst, 'reload schema';

do $$
declare n int;
begin
  select count(*) into n from pg_policies where schemaname = 'public' and tablename = 'attendance_days';
  if n <> 1 then raise exception '自我檢查失敗:attendance_days 應只有 1 條 policy(read),實際 %', n; end if;
  if not exists (select 1 from pg_trigger where tgname = 'trg_attendance_days_audit') then
    raise exception '自我檢查失敗:trg_attendance_days_audit 不存在';
  end if;
  if not exists (select 1 from public.app_settings where key = 'payroll.roster') then
    raise exception '自我檢查失敗:payroll.roster 設定不存在';
  end if;
end $$;
