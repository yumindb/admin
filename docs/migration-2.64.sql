-- ============================================================================
-- Migration 2.64 — 假別補齊(只加 enum 值)
--
-- 為什麼單獨一支
--   PostgreSQL 新加的 enum 值要等這個 transaction 結束之後才能用,
--   所以跟用到它們的 2.65 分開。先跑這支、再跑 2.65。
--
-- 做什麼:leave_type 加家庭照顧假、產檢假、產假、陪產檢及陪產假、工傷、留職停薪、臨時不能來;
--         leave_decision 加 undone(撤銷核准的紀錄)。
-- 只加不改,重跑安全。enum 值加了就拿不掉,不影響舊程式。
-- ============================================================================

alter type public.leave_type add value if not exists 'family_care'; -- 家庭照顧假
alter type public.leave_type add value if not exists 'prenatal';    -- 產檢假
alter type public.leave_type add value if not exists 'maternity';   -- 產假
alter type public.leave_type add value if not exists 'paternity';   -- 陪產檢及陪產假
alter type public.leave_type add value if not exists 'injury';      -- 工傷
alter type public.leave_type add value if not exists 'unpaid';      -- 留職停薪
alter type public.leave_type add value if not exists 'absence';     -- 臨時不能來(日薪)

alter type public.leave_decision add value if not exists 'undone';
