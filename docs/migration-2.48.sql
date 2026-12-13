-- ==========================================================================
-- Migration 2.48 — 模組化地基:個人權限(角色預設 + 個人開通 / 關閉)
-- ==========================================================================
-- 用途:
--   2026-12 起系統改成「功能清單 + 每個人的權限」(之後的首頁卡片、申請開通、AI 助理
--   都靠這一層知道每個人能看什麼、能做什麼)。這支是資料庫那一半:
--     1. role_perm_defaults  — 每個角色預設有哪些權限(種子由程式的功能清單 lib/modules.ts 產生)
--     2. user_perm_overrides — 個人跟角色預設不同的地方:開通(grant)或關閉(deny)
--     3. has_perm(uid, perm_key) — 有效權限 = (角色預設 ∪ 個人開通) − 個人關閉,關閉優先
--     4. has_payroll_access() 改成查 has_perm(…, 'payroll.money')
--     5. profiles.can_manage_payroll(舊欄位,保留)→ 用 trigger 同步成一筆 payroll.money 的開通
--
-- 這支**不改變任何人現在的權限**:
--   - 角色預設照現況種入;個人開通只有從 can_manage_payroll 轉過來的那幾筆。
--   - has_payroll_access() 的結果對每一個帳號都跟舊版相同 — 自我檢查逐一比對,
--     有一個帳號不同就整筆 rollback。呼叫它的 policy(薪制、加減項、勞健保、薪資單、
--     操作紀錄)一條都沒動。
--   - 「可處理薪資」的勾選照舊寫 profiles.can_manage_payroll,trigger 會同步。
--
-- 設計:
--   - 權限 key 兩種:mod.<功能>(能不能用這個功能)、<功能>.<動作>(功能裡更細的權限,
--     例 payroll.money = 薪資金額)。清單與說明在 lib/modules.ts。
--   - 角色預設放資料表而不是寫死在函式裡:之後功能清單改了,補一支 migration 換種子就好,
--     不用改函式。lib/__tests__/perms.test.ts 會比對「最新一支有種子的 migration」跟程式清單,
--     不一致測試就失敗。
--   - user_perm_overrides 只開「讀自己的」+ 核定人可讀全部;寫入一律走 server action +
--     service role(誰能開什麼給誰的規則在 lib/perms/rules.ts)。
--     不開寫入 policy 的理由同 migration-2.38 / 2.43:permissive policy 的 USING 與
--     WITH CHECK 是各自 OR,窄需求用 policy 很容易開出洞。
--   - has_perm 是 SECURITY DEFINER,所以自己擋「只能問自己」:一般登入者問別人的權限一律 false
--     (不然任何人都能探出誰有薪資權限);service role 與資料庫管理者可以問任何人。
--   - 系統監控(mod.system)不在這裡:它看的是伺服器環境變數的名單,資料庫不知道,
--     在這裡開通也沒有用(程式端會忽略)。
--   - 過渡期 payroll.money 的「個人開通」由舊欄位同步而來:要開 / 關請寫
--     profiles.can_manage_payroll,不要直接寫 user_perm_overrides(下次該列被改到時會被同步蓋掉)。
--     之後所有程式都只看 has_perm 了,再拿掉欄位與這個 trigger。
--
-- 還原:docs/migration-2.48-rollback.sql(has_payroll_access 改回舊定義、拿掉 trigger;兩張表保留)。
-- 跑法:Supabase SQL Editor 貼上執行,或 MCP apply_migration。冪等。需先跑 2.40。
--
-- 執行狀態:測試站(ref kpvszdxejuhtvmuifhdd)2026-12-07 已套;正式站(ref sgeuznnfasrgxlsqzxpc)2026-12-13 已套。
--   沒跑的環境程式照舊運作:權限 = 角色預設 + can_manage_payroll 欄位。
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. role_perm_defaults:角色預設
-- --------------------------------------------------------------------------
create table if not exists public.role_perm_defaults (
  role      public.user_role not null,
  perm_key  text not null check (perm_key ~ '^[a-z][a-z0-9-]*\.[a-z][a-z0-9_-]*$'),
  primary key (role, perm_key)
);

comment on table public.role_perm_defaults is
  '每個角色預設有的權限。種子由 lib/modules.ts 產生,不要手改 — 改功能清單後補一支 migration。只給 has_perm() 讀。';

alter table public.role_perm_defaults enable row level security;
-- 沒有任何 policy:一般登入者讀不到(也不需要),只有 has_perm()(security definer)與 service role 讀
revoke all on public.role_perm_defaults from anon, authenticated;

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
    ('site_supervisor', 'mod.reports'),
    ('site_supervisor', 'mod.schedule')
  ) as v(role, perm_key)
on conflict (role, perm_key) do nothing;
-- <<< role_perm_defaults:end

-- --------------------------------------------------------------------------
-- 2. user_perm_overrides:個人開通 / 關閉(只存跟角色預設不同的地方)
-- --------------------------------------------------------------------------
create table if not exists public.user_perm_overrides (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  perm_key    text not null check (perm_key ~ '^[a-z][a-z0-9-]*\.[a-z][a-z0-9_-]*$'),
  -- grant = 角色預設沒有、另外開給這個人;deny = 角色預設有、對這個人關掉
  effect      text not null check (effect in ('grant', 'deny')),
  granted_by  uuid references public.profiles(id) on delete set null,
  note        text,
  created_at  timestamptz not null default now(),
  -- 一個人一個權限只有一列:不是開通就是關閉
  unique (user_id, perm_key)
);

comment on table public.user_perm_overrides is
  '個人權限:跟角色預設不同的地方。有效權限 = (角色預設 ∪ grant) − deny。寫入只走 service role(server action 先驗誰能開什麼給誰)。payroll.money 的 grant 由 profiles.can_manage_payroll 同步而來。';

alter table public.user_perm_overrides enable row level security;

drop policy if exists user_perm_overrides_read on public.user_perm_overrides;
create policy user_perm_overrides_read on public.user_perm_overrides
  for select to authenticated
  using (user_id = (select auth.uid()) or public.current_user_role() = 'owner');
-- 不開 INSERT / UPDATE / DELETE policy,表層級的寫入權限也收回
revoke all on public.user_perm_overrides from anon;
revoke insert, update, delete, truncate, references, trigger on public.user_perm_overrides from authenticated;

-- 改動與刪除留底(新增本身就是一列,granted_by / created_at 記著誰、什麼時候)
do $$ begin
  create trigger trg_user_perm_overrides_audit
    after update or delete on public.user_perm_overrides
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

-- --------------------------------------------------------------------------
-- 3. has_perm(uid, perm_key)
--    跟 current_user_role() / has_payroll_access() 同模式:
--    security definer + 鎖 search_path + 只給 authenticated / service_role
-- --------------------------------------------------------------------------
create or replace function public.has_perm(p_uid uuid, p_perm text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    -- 一般登入者只能問自己的;service role(伺服器)與直接連資料庫的管理者可以問任何人
    (
      p_uid = (select auth.uid())
      or coalesce((select auth.jwt()) ->> 'role', '') = 'service_role'
      or session_user <> 'authenticator'
    )
    and exists (
      select 1
        from public.profiles p
       where p.id = p_uid
         and p.is_active
         -- 個人關閉優先
         and not exists (
           select 1 from public.user_perm_overrides o
            where o.user_id = p.id and o.perm_key = p_perm and o.effect = 'deny'
         )
         and (
           exists (
             select 1 from public.role_perm_defaults d
              where d.role = p.role and d.perm_key = p_perm
           )
           or exists (
             select 1 from public.user_perm_overrides o
              where o.user_id = p.id and o.perm_key = p_perm and o.effect = 'grant'
           )
         )
    )
$$;
revoke execute on function public.has_perm(uuid, text) from public, anon;
grant execute on function public.has_perm(uuid, text) to authenticated, service_role;

comment on function public.has_perm(uuid, text) is
  '有效權限 = (角色預設 ∪ 個人開通) − 個人關閉;停用帳號一律 false。一般登入者只能問自己。程式端對應 lib/perms/。';

-- --------------------------------------------------------------------------
-- 4. profiles.can_manage_payroll → payroll.money 的個人開通(同步 trigger + 既有資料轉過來)
--    規則跟舊的 has_payroll_access() 一樣:只有「角色是辦公室助理 而且 勾了」才算。
--    角色改掉 → 開通拿掉(欄位的值不動,跟以前一樣);改回助理 → 又算。
--    已經有一筆 deny 的話不會被蓋掉(關閉優先)。
-- --------------------------------------------------------------------------
create or replace function public.sync_payroll_perm_from_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role = 'office_staff' and new.can_manage_payroll then
    insert into public.user_perm_overrides (user_id, perm_key, effect, granted_by, note)
    values (new.id, 'payroll.money', 'grant', auth.uid(), '人員管理「可處理薪資」')
    on conflict (user_id, perm_key) do nothing;
  else
    delete from public.user_perm_overrides
     where user_id = new.id and perm_key = 'payroll.money' and effect = 'grant';
  end if;
  return null;
end $$;
revoke execute on function public.sync_payroll_perm_from_profile() from public, anon, authenticated;

drop trigger if exists trg_profiles_payroll_perm on public.profiles;
create trigger trg_profiles_payroll_perm
  after insert or update of role, can_manage_payroll on public.profiles
  for each row execute function public.sync_payroll_perm_from_profile();

-- 既有資料:把現在勾著的助理轉成開通;不該有的(以前留下的)拿掉
insert into public.user_perm_overrides (user_id, perm_key, effect, note)
select p.id, 'payroll.money', 'grant', '人員管理「可處理薪資」(migration-2.48 轉入)'
  from public.profiles p
 where p.role = 'office_staff' and p.can_manage_payroll
on conflict (user_id, perm_key) do nothing;

delete from public.user_perm_overrides o
 using public.profiles p
 where o.user_id = p.id
   and o.perm_key = 'payroll.money'
   and o.effect = 'grant'
   and not (p.role = 'office_staff' and p.can_manage_payroll);

-- --------------------------------------------------------------------------
-- 5. has_payroll_access() 改成查 has_perm
--    原定義(migration-2.40,還原腳本裡也有):
--      select exists (select 1 from public.profiles
--        where id = auth.uid() and is_active
--          and (role = 'owner' or (role = 'office_staff' and can_manage_payroll)))
-- --------------------------------------------------------------------------
create or replace function public.has_payroll_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.has_perm((select auth.uid()), 'payroll.money')
$$;
revoke execute on function public.has_payroll_access() from public, anon;
grant execute on function public.has_payroll_access() to authenticated, service_role;

notify pgrst, 'reload schema';

-- --------------------------------------------------------------------------
-- 自我檢查:任一不符就整筆 rollback
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  t text;
begin
  foreach t in array array['role_perm_defaults', 'user_perm_overrides'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '自我檢查失敗:% 沒有開 RLS', t;
    end if;
    if has_table_privilege('authenticated', 'public.' || t, 'INSERT')
       or has_table_privilege('authenticated', 'public.' || t, 'UPDATE')
       or has_table_privilege('authenticated', 'public.' || t, 'DELETE')
       or has_table_privilege('anon', 'public.' || t, 'SELECT')
       or has_table_privilege('anon', 'public.' || t, 'INSERT') then
      raise exception '自我檢查失敗:一般登入者 / 未登入者不該能直接寫 %', t;
    end if;
    if not has_table_privilege('service_role', 'public.' || t, 'INSERT') then
      raise exception '自我檢查失敗:service_role 應該能寫 %', t;
    end if;
  end loop;

  select count(*) into n from pg_policies where schemaname = 'public' and tablename = 'role_perm_defaults';
  if n <> 0 then
    raise exception '自我檢查失敗:role_perm_defaults 不該有任何 policy,實際 % 條', n;
  end if;
  if has_table_privilege('authenticated', 'public.role_perm_defaults', 'SELECT') then
    raise exception '自我檢查失敗:一般登入者不該能直接讀 role_perm_defaults';
  end if;

  select count(*) into n from pg_policies where schemaname = 'public' and tablename = 'user_perm_overrides';
  if n <> 1 then
    raise exception '自我檢查失敗:user_perm_overrides 應只有 1 條 policy(read),實際 % 條', n;
  end if;
  if exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'user_perm_overrides' and cmd <> 'SELECT'
  ) then
    raise exception '自我檢查失敗:user_perm_overrides 不該有寫入的 policy';
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'trg_user_perm_overrides_audit') then
    raise exception '自我檢查失敗:trg_user_perm_overrides_audit 不存在';
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'trg_profiles_payroll_perm') then
    raise exception '自我檢查失敗:trg_profiles_payroll_perm 不存在';
  end if;

  if not has_function_privilege('authenticated', 'public.has_perm(uuid, text)', 'execute')
     or not has_function_privilege('authenticated', 'public.has_payroll_access()', 'execute') then
    raise exception '自我檢查失敗:authenticated 不能執行 has_perm / has_payroll_access(RLS 會壞)';
  end if;
  if has_function_privilege('anon', 'public.has_perm(uuid, text)', 'execute')
     or has_function_privilege('anon', 'public.has_payroll_access()', 'execute') then
    raise exception '自我檢查失敗:anon 仍可執行 has_perm / has_payroll_access';
  end if;
  if has_function_privilege('authenticated', 'public.sync_payroll_perm_from_profile()', 'execute') then
    raise exception '自我檢查失敗:一般登入者不該能直接呼叫同步函式';
  end if;

  -- 同步 trigger 的前提:一般登入者改不了這兩個欄位(migration-2.38)。改得了的話,
  -- 助理就能把自己勾成可處理薪資。
  if has_column_privilege('authenticated', 'public.profiles', 'can_manage_payroll', 'UPDATE')
     or has_column_privilege('authenticated', 'public.profiles', 'role', 'UPDATE') then
    raise exception '自我檢查失敗:一般登入者可以直接改 profiles.role / can_manage_payroll — 先確認 migration-2.38 有套';
  end if;

  -- 種子:五個角色都要有,而且每個角色都有「請假」(全員都有的功能,少了代表種子沒進去)
  select count(distinct role) into n from public.role_perm_defaults;
  if n <> 5 then
    raise exception '自我檢查失敗:role_perm_defaults 應涵蓋 5 個角色,實際 %', n;
  end if;
  select count(*) into n from public.role_perm_defaults where perm_key = 'mod.leaves';
  if n <> 5 then
    raise exception '自我檢查失敗:mod.leaves 應該 5 個角色都有,實際 %', n;
  end if;
  -- 薪資金額的角色預設只有核定人(助理要個人開通);系統監控不在資料庫裡
  if exists (select 1 from public.role_perm_defaults where perm_key = 'payroll.money' and role <> 'owner')
     or not exists (select 1 from public.role_perm_defaults where perm_key = 'payroll.money' and role = 'owner') then
    raise exception '自我檢查失敗:payroll.money 的角色預設應該只有 owner';
  end if;
  if exists (select 1 from public.role_perm_defaults where perm_key = 'mod.system') then
    raise exception '自我檢查失敗:mod.system 不該出現在角色預設(它看環境變數名單)';
  end if;

  -- 開通紀錄跟舊欄位對得上
  select count(*) into n
    from public.profiles p
    full join (
      select user_id from public.user_perm_overrides
       where perm_key = 'payroll.money' and effect = 'grant'
    ) o on o.user_id = p.id
   where (p.role = 'office_staff' and p.can_manage_payroll) is distinct from (o.user_id is not null);
  if n <> 0 then
    raise exception '自我檢查失敗:有 % 個帳號的 payroll.money 開通跟 can_manage_payroll 對不上', n;
  end if;

  -- 最重要的一條:對每一個帳號,新的判斷跟舊的 has_payroll_access() 條件完全相同
  select count(*) into n
    from public.profiles p
   where (p.is_active and (p.role = 'owner' or (p.role = 'office_staff' and p.can_manage_payroll)))
         is distinct from public.has_perm(p.id, 'payroll.money');
  if n <> 0 then
    raise exception '自我檢查失敗:有 % 個帳號的薪資金額權限跟原本不同', n;
  end if;
end $$;

-- 驗證(可自行執行):
--   select role, count(*) from public.role_perm_defaults group by role order by role;
--   select p.full_name, o.perm_key, o.effect, o.created_at
--     from public.user_perm_overrides o join public.profiles p on p.id = o.user_id;
--   select p.full_name, p.role, public.has_perm(p.id, 'payroll.money') from public.profiles p order by 2, 1;
