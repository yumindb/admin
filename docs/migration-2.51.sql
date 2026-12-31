-- ==========================================================================
-- Migration 2.51 — AI 問答（/ask）第一版：問答紀錄 + 權限種子 + 每月預算
-- ==========================================================================
-- 用途:
--   讓老闆／系統管理者在系統裡直接問資料庫問題（「今天有哪些日誌等我核定？」「這個月各工地叫了幾個點工？」）。
--   AI 只能「查」：工具用提問者本人的登入身分讀資料（RLS 照常），白名單在 lib/ask/catalog.ts。
--   這支是資料庫那一半:
--     1. ask_turns   — 每一題的紀錄（問題、回答、查了哪些東西、tokens、花費、👍👎）。**永不刪除**（稽核用）
--     2. role_perm_defaults 種子補上 ('owner', 'mod.ask')（功能清單 lib/modules.ts 新增「AI 問答」）
--     3. app_settings 種 ask.budget（每月預算 US$30、每月 1 號結算）
--
-- 設計:
--   - ask_turns 只開「讀自己的」；寫入只走 /api/ask（伺服器端 service role），不開寫入 policy
--     （理由同 2.38 / 2.43 / 2.48：permissive policy 的 USING 與 WITH CHECK 各自 OR，容易開出洞）。
--   - 不另開 ask_threads 表：同一串對話用 thread_id（client 產生的 uuid）串起來就夠。
--   - 每月花費直接加總 ask_turns.cost_usd，不另開記帳表（docs/AI-ASSISTANT-DESIGN.md §7「預算」）。
--   - 系統管理者（環境變數名單）看全部紀錄的頁面之後再做；現在用 service role 在 /ask 頁面讀。
--
-- 需先跑:2.34(app_settings)、2.48(role_perm_defaults)。冪等，可重複跑。
-- ⚠ role_perm_defaults 的種子段落要是「整份」功能清單（測試比對最新一支）：其他分支（財務 2.49 等）也改功能清單時，
--   合併後最新那一支的種子段落要含所有人的列。這支本身只補不刪，不會刪掉別的分支已寫進資料庫的列。
--
-- 執行狀態:測試站（ref kpvszdxejuhtvmuifhdd）見 docs/MIGRATIONS.md；正式站要 Evelyn 明確同意後再套。
--   沒跑的環境：/ask 頁面顯示「資料表還沒建立」，其他功能照常。
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. ask_turns：每一題的紀錄
-- --------------------------------------------------------------------------
create table if not exists public.ask_turns (
  id                 uuid primary key default gen_random_uuid(),
  thread_id          uuid not null,
  user_id            uuid not null references public.profiles(id) on delete restrict,
  question           text not null check (char_length(question) between 1 and 2000),
  answer             text,
  steps              jsonb not null default '[]'::jsonb,
  status             text not null default 'running'
                       check (status in ('running', 'done', 'refused', 'error', 'interrupted')),
  model              text,
  input_tokens       integer not null default 0,
  output_tokens      integer not null default 0,
  cache_read_tokens  integer not null default 0,
  cache_write_tokens integer not null default 0,
  cost_usd           numeric(10, 4) not null default 0,
  feedback           smallint check (feedback in (-1, 1)),
  error              text,
  created_at         timestamptz not null default now(),
  finished_at        timestamptz
);

comment on table public.ask_turns is
  'AI 問答每一題的紀錄（稽核用，永不刪除）。寫入只走 /api/ask（service role）；本人可讀自己的。';

create index if not exists ask_turns_user_created_idx on public.ask_turns (user_id, created_at desc);
create index if not exists ask_turns_thread_idx on public.ask_turns (thread_id, created_at);
create index if not exists ask_turns_created_idx on public.ask_turns (created_at);

alter table public.ask_turns enable row level security;
revoke all on public.ask_turns from anon;
revoke insert, update, delete on public.ask_turns from authenticated;
grant select on public.ask_turns to authenticated;

drop policy if exists ask_turns_self_read on public.ask_turns;
create policy ask_turns_self_read on public.ask_turns
  for select to authenticated
  using (user_id = auth.uid());

-- --------------------------------------------------------------------------
-- 2. role_perm_defaults：補上現在功能清單的列（多了 owner 的 mod.ask）
--    只補不刪：財務分支（2.49）已在測試站寫了 ('owner','mod.finance')，這支若先清空整張表會把它刪掉。
--    這次功能清單沒有拿掉任何權限，所以不需要刪舊列；之後真的要拿掉權限的那一支再寫 delete。
--    2026-12-17 合併 D4 薪資單（main 上的 migration-2.50）進 test 時補了三列 mod.payslip：
--    測試只比對「編號最大」那一支的種子，test 分支上最大的是這支。2.50 已在測試站套過，重跑這支也只是 on conflict 略過。
-- --------------------------------------------------------------------------

-- 種子(由 lib/modules.ts 的 rolePermPairs() 產生;測試會比對這一段)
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
    ('owner', 'mod.ask'),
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

-- --------------------------------------------------------------------------
-- 3. 每月預算
-- --------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  ('ask.budget',
   '{"monthly_usd": 30, "cycle_day": 1}',
   'AI 問答每月預算（US$）與每月幾號開始重算。超過就暫停 AI 問答到下個週期；Anthropic Console 另設同樣的上限當第二道保險')
on conflict (key) do nothing;

-- --------------------------------------------------------------------------
-- 4. 自我檢查（不符預期就整筆 rollback）
-- --------------------------------------------------------------------------
do $$
declare
  n int;
begin
  if not (select relrowsecurity from pg_class where oid = 'public.ask_turns'::regclass) then
    raise exception '自我檢查失敗:ask_turns 沒有開 RLS';
  end if;
  select count(*) into n from pg_policies where schemaname = 'public' and tablename = 'ask_turns';
  if n <> 1 then
    raise exception '自我檢查失敗:ask_turns 應只有 1 條 policy,實際 % 條', n;
  end if;
  if has_table_privilege('authenticated', 'public.ask_turns', 'INSERT')
     or has_table_privilege('authenticated', 'public.ask_turns', 'UPDATE')
     or has_table_privilege('authenticated', 'public.ask_turns', 'DELETE')
     or has_table_privilege('anon', 'public.ask_turns', 'SELECT') then
    raise exception '自我檢查失敗:一般登入者不該能寫 ask_turns、未登入者不該能讀';
  end if;
  if not exists (select 1 from public.role_perm_defaults where role = 'owner' and perm_key = 'mod.ask') then
    raise exception '自我檢查失敗:owner 沒有 mod.ask';
  end if;
  if exists (select 1 from public.role_perm_defaults where perm_key = 'mod.ask' and role <> 'owner') then
    raise exception '自我檢查失敗:mod.ask 只該給 owner';
  end if;
  if not exists (select 1 from public.app_settings where key = 'ask.budget') then
    raise exception '自我檢查失敗:ask.budget 沒種進去';
  end if;
end
$$;

notify pgrst, 'reload schema';
