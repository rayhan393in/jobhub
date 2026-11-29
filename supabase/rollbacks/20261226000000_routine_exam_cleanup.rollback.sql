-- ---------------------------------------------------------------------------
-- Rollback for 20261226000000_routine_exam_cleanup.sql
--
-- Honest scope — read before running:
--
--   * Restores every STATE change: plan dates/duration/status, the plan_id
--     bindings, and the archived exams.
--   * Can NOT restore the nine `routines` rows step 3 deleted (22–26 Nov 2026,
--     the abandoned pre-import layout). Nothing retained a copy: the audit
--     trigger logs the change, not the row. Recover them from a pre-migration
--     backup (Supabase dashboard → Database → Backups) or by re-entering them
--     from the source spreadsheet.
-- ---------------------------------------------------------------------------

begin;

-- 5. Return the archived exams to their pre-migration state.
update public.exam_schedules s
set status = 'cancelled',
    archived_at = null
where s.status = 'archived'
  and exists (select 1 from public.exam_attempts a where a.schedule_id = s.id);

-- 4. Return to draft only the plans this migration published — identified by
--    having no publishing actor, which a real admin publish always sets.
update public.routine_plans
set status = 'draft',
    published_at = null
where status = 'published'
  and published_by is null;

-- 3./2. Unbind only THIS plan's sessions and restore the declared values the
--       migration overwrote. The plan is re-derived by course + title so the
--       rollback can never touch another course's plan.
update public.routines r
set plan_id = null
from public.routine_plans p
where r.plan_id = p.id
  and p.course_id = (select id from public.courses where slug = 'bcs')
  and lower(btrim(p.title_bn)) = lower(btrim('Live Exam'));

update public.routine_plans
set start_date = null,
    end_date   = null,
    duration_days = 90
where course_id = (select id from public.courses where slug = 'bcs')
  and lower(btrim(title_bn)) = lower(btrim('Live Exam'));

-- 1. Deleted routines: see the header. Not restorable from SQL.

commit;
