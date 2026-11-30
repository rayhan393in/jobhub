-- ---------------------------------------------------------------------------
-- Give the BCS routine plan a name that describes it
--
-- The plan row was created by hand as "Live  Exam" (double space, and a name
-- that describes an exam rather than a 90-day study routine), so the admin
-- Routine Manager shows that title above a 296-session, 90-day plan. The
-- plan's content is what the routine page renders; only the label is wrong.
--
-- Scoped to the BCS course and to the literal legacy title, so an admin who has
-- already renamed their plan keeps their own name.
-- ---------------------------------------------------------------------------

update public.routine_plans p
set title_bn = 'BCS প্রিলিমিনারি ৯০ দিনের রুটিন',
    title_en = 'BCS Preliminary 90-Day Routine',
    description_bn = 'দৈনিক তিন স্লট — P1 ২ ঘণ্টা · P2 ১ ঘণ্টা · P3 অথবা P4 ৪৫ মিনিট। প্রথম ৬১ দিন P3, শেষ ২৯ দিন P4।',
    updated_at = now()
from public.courses c
where c.id = p.course_id
  and c.slug = 'bcs'
  and lower(replace(btrim(p.title_bn), ' ', '')) = 'liveexam';

comment on table public.routine_plans is
  'A course-wise routine plan grouping routines rows (study sessions) into days. Legacy routines rows have plan_id NULL and are shown as the course''s general routine.';
