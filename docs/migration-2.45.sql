-- ==========================================================================
-- Migration 2.45 — 薪資加減項 + 勞健保(D2)
-- ==========================================================================
-- 用途:
--   老闆娘的薪資 Excel 下半部:每個人除了「出勤天數 × 日薪」或「底薪」以外,
--   還有一串具名的加減項(績效獎金、伙食津貼、技能加給、運動津貼、借支、代墊費用…)和勞健保自付額。
--   這支把那一段搬進系統,給月結(D3)當輸入:
--
--   pay_items            項目目錄:名稱 + 加項 / 扣項。辦公室可以自己加、改名、停用。
--   employee_pay_items   每人「每月固定」的項目(例:績效獎金 6,000、伙食津貼 3,000)。一人一項一列。
--   pay_month_items      某人某月的「單筆」項目(例:10 月運動津貼 951、借支 5,000)。同項目可多筆。
--   employee_insurance   每人勞健保怎麼扣:照級距算(投保薪資 + 健保眷屬人數)/ 直接指定金額 / 不在公司投保。
--
-- 設計:
--   - 金額一律存正整數;加還是扣看項目的 kind。要沖銷就記一筆反方向的項目。
--   - 「勞健保」**不是**目錄裡的項目 — 它由 employee_insurance + 費率(app_settings `payroll.insurance`)算出來,
--     放進目錄會重複扣。
--   - 項目不刪只停用(item_id 是 on delete restrict),舊月份的紀錄才對得回名稱。
--   - 三張帶金額的表都只有「有薪資權限的人」讀得到(has_payroll_access());
--     員工本人之後看的是月結確認後的薪資單(D4),不是這裡的草稿。
--   - 寫入只走 service-role(server action 先 requirePayrollAccess)。改動 / 刪除留 audit。
--
-- 費率預設值(2026):勞保普通事故 11.5% + 就業保險 1%,員工負擔 20%,投保上限 45,800;
--   健保 5.17%,員工負擔 30%,眷屬最多計 3 口。
--   已用老闆娘 2026-10 的三個金額驗過:29,500 → 1,196;33,300 → 1,349;29,500 + 1 眷屬 → 1,654。
--   費率每年可能調,在「薪資 → 規則設定 → 勞健保」改,不用動程式。
--
-- 跑法:Supabase SQL Editor 貼上執行。冪等。
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. 項目目錄
-- --------------------------------------------------------------------------
create table if not exists public.pay_items (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(btrim(name)) between 1 and 20),
  kind        text not null check (kind in ('add', 'deduct')),
  sort_order  integer not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint pay_items_name_key unique (name)
);

comment on table public.pay_items is
  '薪資加減項目錄:kind = add(加項)/ deduct(扣項)。不刪只停用。勞健保不在這裡(由 employee_insurance 算)。';

do $$ begin
  create trigger trg_pay_items_updated_at before update on public.pay_items
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;

do $$ begin
  create trigger trg_pay_items_audit
    after update or delete on public.pay_items
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

alter table public.pay_items enable row level security;

drop policy if exists pay_items_read on public.pay_items;
create policy pay_items_read on public.pay_items
  for select to authenticated using (true);
-- 只有名稱、沒有金額;之後員工的薪資單也要對得到名稱

-- 老闆娘 Excel 上出現的項目(加還是扣,照她的總計公式;沒進公式的照所在區塊)
insert into public.pay_items (name, kind, sort_order) values
  ('績效獎金',   'add',     10),
  ('伙食津貼',   'add',     20),
  ('技能加給',   'add',     30),
  ('運動津貼',   'add',     40),
  ('津貼',       'add',     50),
  ('特休獎金',   'add',     60),
  ('慰問金',     'add',     70),
  ('伙食費',     'add',     80),
  ('交通費',     'add',     90),
  ('代墊費用',   'add',    100),
  ('請假／遲到', 'deduct', 210),
  ('借支',       'deduct', 220),
  ('自提 6%',    'deduct', 230),
  ('土水',       'deduct', 240),
  ('醫藥費',     'deduct', 250)
on conflict (name) do nothing;

-- --------------------------------------------------------------------------
-- 2. 每人每月固定的項目
-- --------------------------------------------------------------------------
create table if not exists public.employee_pay_items (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  item_id     uuid not null references public.pay_items(id) on delete restrict,
  amount      integer not null check (amount > 0 and amount <= 10000000),
  note        text,
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint employee_pay_items_one_per_item unique (user_id, item_id)
);

comment on table public.employee_pay_items is
  '每人每月固定的加減項(一人一項一列)。月結時整批帶入;當月不同就另外記單筆(pay_month_items)。';

do $$ begin
  create trigger trg_employee_pay_items_updated_at before update on public.employee_pay_items
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;

do $$ begin
  create trigger trg_employee_pay_items_audit
    after update or delete on public.employee_pay_items
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

alter table public.employee_pay_items enable row level security;

drop policy if exists employee_pay_items_read on public.employee_pay_items;
create policy employee_pay_items_read on public.employee_pay_items
  for select to authenticated using (public.has_payroll_access());

-- --------------------------------------------------------------------------
-- 3. 當月單筆項目
-- --------------------------------------------------------------------------
create table if not exists public.pay_month_items (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  -- 薪資月份 YYYY-MM(10 月的薪水 = '2026-10',不是發薪那個月)
  pay_month   text not null check (pay_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  item_id     uuid not null references public.pay_items(id) on delete restrict,
  amount      integer not null check (amount > 0 and amount <= 10000000),
  note        text,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.pay_month_items is
  '某人某個薪資月份的單筆加減項(運動津貼、借支、代墊…)。同一項目同月可以多筆。';

create index if not exists pay_month_items_month_idx on public.pay_month_items(pay_month, user_id);

do $$ begin
  create trigger trg_pay_month_items_updated_at before update on public.pay_month_items
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;

do $$ begin
  create trigger trg_pay_month_items_audit
    after update or delete on public.pay_month_items
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

alter table public.pay_month_items enable row level security;

drop policy if exists pay_month_items_read on public.pay_month_items;
create policy pay_month_items_read on public.pay_month_items
  for select to authenticated using (public.has_payroll_access());

-- --------------------------------------------------------------------------
-- 4. 每人勞健保
-- --------------------------------------------------------------------------
create table if not exists public.employee_insurance (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles(id) on delete cascade,
  -- grade = 照投保薪資與眷屬人數算;fixed = 直接指定每月自付額;none = 不在公司投保(不扣)
  mode            text not null default 'grade' check (mode in ('grade', 'fixed', 'none')),
  insured_salary  integer not null default 0 check (insured_salary >= 0 and insured_salary <= 1000000),
  dependents      smallint not null default 0 check (dependents >= 0 and dependents <= 20),
  fixed_amount    integer not null default 0 check (fixed_amount >= 0 and fixed_amount <= 1000000),
  note            text,
  updated_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint employee_insurance_one_per_user unique (user_id)
);

comment on table public.employee_insurance is
  '每人勞健保自付額怎麼來:grade(投保薪資 × 費率,健保 ×(1 + 眷屬))/ fixed(直接指定)/ none(不在公司投保)。沒有列 = 還沒設定。';

do $$ begin
  create trigger trg_employee_insurance_updated_at before update on public.employee_insurance
    for each row execute function public.touch_updated_at();
exception when duplicate_object then null; end $$;

do $$ begin
  create trigger trg_employee_insurance_audit
    after update or delete on public.employee_insurance
    for each row execute function public.audit_trigger_fn();
exception when duplicate_object then null; end $$;

alter table public.employee_insurance enable row level security;

drop policy if exists employee_insurance_read on public.employee_insurance;
create policy employee_insurance_read on public.employee_insurance
  for select to authenticated using (public.has_payroll_access());

-- --------------------------------------------------------------------------
-- 5. 勞健保費率(app_settings)。結構以 lib/payroll/settings.ts 的 InsuranceSchema 為準
-- --------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  ('payroll.insurance',
   '{"labor_rate_pct": 11.5, "employment_rate_pct": 1, "labor_employee_share_pct": 20, "labor_max_salary": 45800, "health_rate_pct": 5.17, "health_employee_share_pct": 30, "health_max_dependents": 3, "grades": [29500, 30300, 31800, 33300, 34800, 36300, 38200, 40100, 42000, 43900, 45800, 48200, 50600, 53000, 55400, 57800, 60800, 63800, 66800, 69800, 72800, 76500, 80200, 83900, 87600, 92100, 96600, 101100, 105600, 110100, 115500, 120900, 126300, 131700, 137100, 142500, 147900, 150000]}',
   '勞健保費率與投保級距:勞保普通事故 + 就業保險費率、員工負擔比例、勞保投保上限;健保費率、員工負擔比例、眷屬最多計幾口;級距清單(下拉選單用)。每年公告調整時在規則設定頁改')
on conflict (key) do nothing;

notify pgrst, 'reload schema';

-- --------------------------------------------------------------------------
-- 自我檢查:任一不符就整筆 rollback
-- --------------------------------------------------------------------------
do $$
declare
  n int;
  t text;
begin
  foreach t in array array['pay_items', 'employee_pay_items', 'pay_month_items', 'employee_insurance'] loop
    select count(*) into n from pg_policies where schemaname = 'public' and tablename = t;
    if n <> 1 then
      raise exception '自我檢查失敗:% 應只有 1 條 policy(read),實際 %', t, n;
    end if;
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '自我檢查失敗:% 沒有開 RLS', t;
    end if;
    if not exists (select 1 from pg_trigger where tgname = 'trg_' || t || '_audit') then
      raise exception '自我檢查失敗:trg_%_audit 不存在', t;
    end if;
  end loop;

  select count(*) into n from public.pay_items;
  if n < 15 then
    raise exception '自我檢查失敗:pay_items 應至少有 15 個預設項目,實際 %', n;
  end if;
  if exists (select 1 from public.pay_items where name like '%勞健保%') then
    raise exception '自我檢查失敗:目錄裡不該有「勞健保」(會跟 employee_insurance 重複扣)';
  end if;
  if not exists (select 1 from public.app_settings where key = 'payroll.insurance') then
    raise exception '自我檢查失敗:payroll.insurance 設定不存在';
  end if;
end $$;

-- 驗證(可自行執行):
--   select name, kind, sort_order, is_active from public.pay_items order by sort_order;
--   select tablename, policyname, cmd from pg_policies
--    where tablename in ('pay_items','employee_pay_items','pay_month_items','employee_insurance');
