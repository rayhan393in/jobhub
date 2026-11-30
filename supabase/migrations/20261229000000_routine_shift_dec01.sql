-- ---------------------------------------------------------------------------
-- Move the BCS 90-day plan from 28 Nov 2026 to 01 Dec 2026
--
-- The approved sheet was reissued as "BCS_90_Day_Routine_Dec_01_2026.pdf": the
-- content is byte-for-byte the same 90 days (verified: the same 216 topic
-- tokens in the same order, 3 slots a day, 61 days of P3 then 29 of P4), but
-- Day 1 moved from 28 Nov 2026 to 01 Dec 2026, so Day 90 is now 28 Feb 2027.
--
-- Shifting the dates is the whole change. No session is deleted, no title or
-- topic is touched, and the plan's own `start_date`/`end_date` are re-derived
-- from the shifted rows at the end of this migration.
--
-- Safety:
--   * Scoped to one plan (the BCS course's plan) — no other course moves.
--   * Guarded on the current span, so a plan that has already been shifted (or
--     that was built with a different start) is left exactly as it is. Running
--     this twice cannot move the plan 6 days.
--   * `routines_unique_slot_idx` is (course, kind, date, subject, topic, slot)
--     NULLS NOT DISTINCT. A single bulk `+3` update therefore COLLIDES: the plan
--     repeats its subject line-up every three days, and both `topic_id` and the
--     slot label are identical across those repeats. The shift is applied one
--     day at a time in DESCENDING date order instead, so each day moves into a
--     slot the previous iteration has already vacated.
--   * `week_start` is NULL on every one of these rows, so nothing else has to
--     follow the date.
--
-- ROLLBACK: supabase/rollbacks/20261229000000_routine_shift_dec01.rollback.sql
-- ---------------------------------------------------------------------------

begin;

do $$
declare
  v_plan_id uuid;
  v_days integer;
  v_new_span integer;
  v_day date;
begin
  select p.id into v_plan_id
    from public.routine_plans p
    join public.courses c on c.id = p.course_id
   where c.slug = 'bcs'
   order by (p.status = 'published') desc, p.created_at
   limit 1;

  if v_plan_id is null then
    return;
  end if;

  -- Only shift the plan that is still on the superseded 28 Nov start.
  select count(distinct r.routine_date),
         count(distinct r.routine_date) filter (
           where r.routine_date between date '2026-11-28' and date '2027-02-25'
         )
    into v_days, v_new_span
    from public.routines r
   where r.plan_id = v_plan_id;

  if v_days = 0 or v_new_span <> v_days then
    raise notice 'plan % is not on the superseded 28 Nov span — nothing to shift', v_plan_id;
    return;
  end if;

  -- Descending: the last day moves first (its destination lies beyond the
  -- plan), then each earlier day moves into the space just freed. Ascending
  -- order — or one bulk update — would make every day collide with the one in
  -- front of it on the unique slot index.
  for v_day in
    select distinct r.routine_date
      from public.routines r
     where r.plan_id = v_plan_id
     order by 1 desc
  loop
    update public.routines r
       set routine_date = v_day + 3,
           updated_at = now()
     where r.plan_id = v_plan_id
       and r.routine_date = v_day;
  end loop;

  raise notice 'shifted % days of plan % by +3 days', v_days, v_plan_id;
end $$;

-- Re-derive the plan's span and duration from the rows it now owns. Same rule
-- as the import file: the dates are a property of the sessions, never typed.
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
set start_date = span.first_date,
    end_date = span.last_date,
    duration_days = case when span.day_count between 1 and 400 then span.day_count else p.duration_days end,
    updated_at = now()
from span
where span.id = p.id
  and p.id = (
    select p2.id from public.routine_plans p2
    join public.courses c on c.id = p2.course_id
    where c.slug = 'bcs'
    order by (p2.status = 'published') desc, p2.created_at
    limit 1
  );

commit;
