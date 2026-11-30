-- ---------------------------------------------------------------------------
-- Rollback for 20261229000000_routine_shift_dec01.sql
--
-- Fully reversible: the migration only moved `routine_date` by +3 days and
-- re-derived the plan's span from it. Nothing was inserted or deleted, so
-- moving the same rows back by −3 days restores the previous edition exactly.
--
-- Guarded on the shifted span, so running it on a plan that is not on the
-- 01 Dec edition does nothing instead of silently moving the routine 3 days
-- earlier for a second time.
-- ---------------------------------------------------------------------------

begin;

do $$
declare
  v_plan_id uuid;
  v_days integer;
  v_shifted integer;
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

  select count(distinct r.routine_date),
         count(distinct r.routine_date) filter (
           where r.routine_date between date '2026-12-01' and date '2027-02-28'
         )
    into v_days, v_shifted
    from public.routines r
   where r.plan_id = v_plan_id;

  if v_days = 0 or v_shifted <> v_days then
    raise notice 'plan % is not on the 01 Dec span — nothing to restore', v_plan_id;
    return;
  end if;

  -- Ascending here is the mirror image of the migration: the earliest day moves
  -- first, into the space the previous iteration freed. One bulk −3 update
  -- would collide on the unique slot index for the same reason.
  for v_day in
    select distinct r.routine_date
      from public.routines r
     where r.plan_id = v_plan_id
     order by 1 asc
  loop
    update public.routines r
       set routine_date = v_day - 3,
           updated_at = now()
     where r.plan_id = v_plan_id
       and r.routine_date = v_day;
  end loop;
end $$;

with span as (
  select p.id, min(r.routine_date) as first_date, max(r.routine_date) as last_date,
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
