-- ============================================================================
-- Exam Automation — "রান সিঙ্ক" has to be able to see the routine.
--
-- `jh_log_routine_change` only records a routine edit WHEN a rule or a linked
-- exam already exists (that condition is what keeps bulk imports from writing
-- thousands of noise rows). The consequence is a dead end the admin cannot
-- escape from the UI:
--
--   • the 90-day routine is imported while no rule exists → the trigger writes
--     nothing;
--   • the admin then creates a rule and presses "এখন সিঙ্ক চালান";
--   • the queue is empty, so the run legitimately decides nothing, and no exam
--     is ever created.
--
-- This function closes that loop. It enqueues a `detected` day_created row for
-- every routine day of the plan that has no exam and no decision yet, so the
-- existing (tested) decision + applier path does the rest.
--
-- It is deliberately NOT a second trigger: nothing is written on import, only
-- when an admin asks for the routine to be brought into sync. It is idempotent
-- — a day that already has any log row is left alone, including one the admin
-- dismissed (status 'cancelled'); pressing the button again must not resurrect
-- a decision somebody already made.
-- ============================================================================

create or replace function public.jh_enqueue_routine_sync(
  p_course_id uuid,
  p_plan_id uuid default null
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count int := 0;
begin
  if not public.jh_has_permission('exam.publish') then
    raise exception 'Enqueueing a sync requires exam.publish permission' using errcode = '42501';
  end if;

  with days as (
    select r.plan_id,
           r.routine_date,
           -- One representative routines row per day, so the log points at a
           -- real row and `findLinkedExam` can match it directly.
           (array_agg(r.id order by r.slot_label nulls last, r.created_at))[1] as routine_id
      from public.routines r
     where r.course_id = p_course_id
       and (p_plan_id is null or r.plan_id = p_plan_id)
       and r.status <> 'archived'
     group by r.plan_id, r.routine_date
  ),
  fresh as (
    select d.plan_id, d.routine_date, d.routine_id
      from days d
     where not exists (
             -- an exam already covers this day
             select 1 from public.exam_schedules e
              where e.course_id = p_course_id
                and e.source_plan_id is not distinct from d.plan_id
                and e.source_routine_day = d.routine_date
                and e.status <> 'archived'
           )
       and not exists (
             -- somebody already saw (or closed) this day
             select 1 from public.exam_sync_logs l
              where l.course_id = p_course_id
                and l.plan_id is not distinct from d.plan_id
                and l.routine_date = d.routine_date
                and l.change_type = 'day_created'
           )
  ),
  inserted as (
    insert into public.exam_sync_logs (
      course_id, plan_id, routine_id, routine_date, change_type, status, detail_bn, details
    )
    select p_course_id, f.plan_id, f.routine_id, f.routine_date, 'day_created', 'detected',
           'রুটিন বনাম পরীক্ষা মিলিয়ে দেখার জন্য সারিতে যোগ হয়েছে',
           jsonb_build_object('source', 'manual_backfill')
      from fresh f
    returning 1
  )
  select count(*)::int into v_count from inserted;

  return v_count;
end;
$$;

revoke all on function public.jh_enqueue_routine_sync(uuid, uuid) from public, anon;
grant execute on function public.jh_enqueue_routine_sync(uuid, uuid) to authenticated, service_role;
