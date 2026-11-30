-- ---------------------------------------------------------------------------
-- Rollback for 20261228000000_routine_plan_title.sql
--
-- The migration only relabels the BCS plan; no session, date or status changes.
-- Running this restores the legacy title exactly, including its double space,
-- so the migrations folder and the database cannot drift apart.
-- ---------------------------------------------------------------------------

update public.routine_plans p
set title_bn = 'Live  Exam',
    title_en = '',
    description_bn = null
from public.courses c
where c.id = p.course_id
  and c.slug = 'bcs'
  and p.title_bn = 'BCS প্রিলিমিনারি ৯০ দিনের রুটিন';
