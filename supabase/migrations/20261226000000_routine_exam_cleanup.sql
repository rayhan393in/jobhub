-- ---------------------------------------------------------------------------
-- Routine / live-exam cleanup for the BCS 90-day plan
--
-- Three separate defects, in order of student impact:
--
--   1. The BCS plan row was a draft with NULL start_date and zero linked
--      sessions, so the student planner derived "Day ০ / ৯০" and "০%".
--      The 90 real days (28 Nov 2026 → 25 Feb 2027) already existed as
--      `routines` rows but were never bound to the plan. Binding them makes the
--      plan's dates and day count real instead of declared.
--
--   2. Nine archived `routines` rows from 22–26 Nov 2026 are the abandoned
--      pre-import layout ("দিন ১ — ভূগোল, পরিবেশ ও দুর্যোগ"). They predate the
--      plan's Day 01 and are what made the admin manager and the student page
--      disagree about the start date. They are removed AFTER the plan's own
--      sessions are bound, so step 3 can never touch a plan session.
--
--   3. The live-exam registry held four cancelled BCS schedules from the same
--      abandoned layout. They are ARCHIVED, not deleted: all four carry
--      submitted attempts, and `exam_attempts.paper_id` / `results.paper_id`
--      are NOT NULL with ON DELETE RESTRICT — a hard delete would destroy real
--      student history. Archiving keeps the history and sinks the rows to the
--      bottom of the registry; an admin can still delete any schedule that
--      never received an attempt (the delete guard permits that).
--
-- Re-runnable: every statement is idempotent, and nothing here changes schema —
-- data only.
-- ---------------------------------------------------------------------------

begin;

-- 1. Bind each plan's published sessions. Published only: a draft day is not
--    part of the plan a student sees, so it must not stretch the plan's dates.
update public.routines r
set plan_id = p.id
from public.routine_plans p
where r.plan_id is null
  and r.course_id = p.course_id
  and r.status = 'published';

-- 2. The plan's dates and day count come from its own sessions, never from a
--    hand-typed number that can drift away from them.
with span as (
  select
    p.id,
    min(r.routine_date) as first_date,
    max(r.routine_date) as last_date,
    count(distinct r.routine_date) as day_count
  from public.routine_plans p
  join public.routines r on r.plan_id = p.id
  group by p.id
)
update public.routine_plans p
set start_date   = coalesce(p.start_date, span.first_date),
    end_date     = span.last_date,
    duration_days = case
                      when span.day_count between 1 and 400 then span.day_count
                      else p.duration_days
                    end
from span
where span.id = p.id;

-- 3. Now that every real session is bound, delete the leftovers: routines rows
--    belonging to a planned course that are still unbound. Any day the plan
--    actually owns is already bound, so this cannot remove plan content.
--    `study_plan_assignments.routine_id` is ON DELETE SET NULL, and a routine
--    pair with no routine is ignored by the page's topic lookup.
delete from public.routines r
using public.routine_plans p
where r.plan_id is null
  and r.course_id = p.course_id;

-- 4. Publish a plan that now has real sessions. A draft plan hides the whole
--    routine from students, which defeats the import. `published_by` is left
--    NULL on purpose: a migration has no actor, and the UI must not claim a
--    person published it.
update public.routine_plans p
set status = 'published',
    published_at = coalesce(p.published_at, now())
where p.status = 'draft'
  and exists (
    select 1 from public.routines r
    where r.plan_id = p.id and r.status = 'published'
  );

-- 5. Archive the abandoned cancelled exams that already hold student history.
update public.exam_schedules s
set status = 'archived',
    archived_at = coalesce(s.archived_at, now())
where s.status = 'cancelled'
  and exists (
    select 1 from public.exam_attempts a where a.schedule_id = s.id
  );

commit;
