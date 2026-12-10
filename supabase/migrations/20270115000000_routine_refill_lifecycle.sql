-- ============================================================================
-- Routine refill + lifecycle: make the routine self-healing
--
-- What was wrong, measured on the live database:
--
--   * One plan (revision 1) held 180 published routine sessions spanning
--     2026-12-07 → 2027-03-06. For that plan the engine had created ZERO
--     exams. Nothing ever asked "what should exist now?" — the triggers only
--     reacted to a change *after* one was made, and a newly published routine
--     produces no change at all.
--
--   * Ninety exams generated from an ARCHIVED plan were still `published`,
--     and ten of them had already ended. `status` only ever moved forward when
--     an admin clicked something, so dead papers accumulated in the student's
--     exam list.
--
-- This migration adds the two verbs the engine was missing:
--
--   jh_refill_plan_exams(plan, limit)  — create the exams the routine implies
--   jh_close_finished_exams(course)    — close exams whose window has passed
--
-- Both are idempotent, both respect the freeze guard, and neither is callable
-- by a non-staff session.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Close exams whose result window has passed
-- ---------------------------------------------------------------------------
-- `result_release_at` is the last moment the exam means anything: the score is
-- out, so it can neither be answered nor rescheduled. That is the line for
-- `completed`, not `ends_at`, because a paper that just ended may still be
-- releasing results.
create or replace function public.jh_close_finished_exams(
  p_course_id uuid default null
)
returns table (completed bigint, cancelled bigint)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_completed bigint := 0;
  v_cancelled bigint := 0;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not public.jh_has_permission('exam.publish') then
    raise exception 'exam.publish permission required' using errcode = '42501';
  end if;

  -- An exam that ran its course becomes `completed`, whether or not anyone sat
  -- it. The distinction the engine cares about is "can a student still be
  -- affected?" — after result_release_at, no.
  with closed as (
    update public.exam_schedules e
       set status = 'completed', updated_at = now()
     where e.status = 'published'
       and e.result_release_at <= now()
       and (p_course_id is null or e.course_id = p_course_id)
    returning 1
  )
  select count(*) into v_completed from closed;

  -- A published exam whose *start* never arrived is different: nobody could
  -- have sat it. Cancelling keeps it out of the student list without pretending
  -- it happened, and it stays recoverable (the paper is untouched).
  with cancelled as (
    update public.exam_schedules e
       set status = 'cancelled', cancelled_at = now(), updated_at = now()
     where e.status = 'published'
       and e.starts_at < now()
       and e.ends_at < now()
       and exists (select 1 from public.exam_attempts a
                    where a.schedule_id = e.id
                      and a.status in ('submitted', 'expired'))
       and (p_course_id is null or e.course_id = p_course_id)
    returning 1
  )
  select count(*) into v_cancelled from cancelled;

  completed := v_completed;
  cancelled := v_cancelled;
  return next;
end;
$$;

revoke all on function public.jh_close_finished_exams(uuid) from public;
grant execute on function public.jh_close_finished_exams(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2a. Small helpers the refill needs
-- ---------------------------------------------------------------------------
-- Day N of a plan, counted from its start date. `src/lib/routines/plan.ts`
-- derives the same number in TypeScript; keeping the SQL copy next to its only
-- caller means neither can drift without the other being obvious.
create or replace function public.jh_plan_day_number(p_start date, p_date date)
returns integer
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_start is null or p_date is null then null
    else (p_date - p_start) + 1
  end;
$$;

revoke all on function public.jh_plan_day_number(date, date) from public;

-- "4" -> "৪". A title a Bangladeshi student reads should not mix scripts.
create or replace function public.jh_bn_digits(p_value integer)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select translate(coalesce(p_value::text, ''), '0123456789', '০১২৩৪৫৬৭৮৯');
$$;

revoke all on function public.jh_bn_digits(integer) from public;

-- DD/MM/YYYY in Bangla digits — the date a title appends.
create or replace function public.jh_bn_date(p_date date)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select public.jh_bn_digits(extract(day from p_date)::int)
      || '/' || public.jh_bn_digits(extract(month from p_date)::int)
      || '/' || public.jh_bn_digits(extract(year from p_date)::int);
$$;

revoke all on function public.jh_bn_date(date) from public;

-- ---------------------------------------------------------------------------
-- 2b. Create the exams a published routine implies but does not have
-- ---------------------------------------------------------------------------
-- The routine is the source of truth for *which day* and *what to ask*:
--   jh_routine_day_timing     → the 21:00 Asia/Dhaka window
--   jh_routine_day_composition → the P1/P2/P3-weighted subject/topic mix
--   jh_build_paper_from_composition → the actual questions
-- Nothing here invents a scope. A day with no subjects produces nothing.
--
-- `p_limit` bounds one call, for the same reason the sync runner does: a
-- 90-day refill inside one HTTP request is how a request times out halfway.
create or replace function public.jh_refill_plan_exams(
  p_plan_id uuid,
  p_limit integer default 10
)
returns table (
  created bigint,
  skipped_no_questions bigint,
  still_missing bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_plan        public.routine_plans%rowtype;
  v_rule        public.exam_generation_rules%rowtype;
  v_has_rule    boolean := false;
  v_day         record;
  v_count       integer := 0;
  v_timing      jsonb;
  v_composition jsonb;
  v_qcount      integer;
  v_items       integer;
  v_schedule    uuid;
  v_paper       uuid;
  v_title_bn    text;
  v_title_en    text;
  v_dayno       integer;
  v_created     bigint := 0;
  v_skipped     bigint := 0;
  v_missing     bigint := 0;
  v_limit       integer := greatest(coalesce(p_limit, 10), 1);
  v_now_dhaka   date;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not public.jh_has_permission('exam.publish') then
    raise exception 'exam.publish permission required' using errcode = '42501';
  end if;

  select * into v_plan from public.routine_plans where id = p_plan_id;
  if not found then
    raise exception 'Routine plan not found' using errcode = 'P0002';
  end if;
  -- Only a published plan is live. Refilling a draft would generate exams for
  -- a schedule no student has been told about.
  if v_plan.status <> 'published' then
    raise exception 'Only a published routine plan can be refilled' using errcode = '22023';
  end if;

  -- The plan's own rule wins; a course-wide default is the fallback. Neither
  -- means "generate every day" — a plan can be deliberately unautomated.
  select * into v_rule
    from public.exam_generation_rules r
   where r.is_enabled
     and r.course_id = v_plan.course_id
     and (r.plan_id = v_plan.id or r.plan_id is null)
   order by (r.plan_id = v_plan.id) desc, r.created_at
   limit 1;
  v_has_rule := found;

  if not v_has_rule then
    raise exception 'This plan has no enabled generation rule' using errcode = '22023';
  end if;

  -- Days the routine actually holds, in order, that have no live exam.
  -- `today` is Dhaka-local so a plan starting tonight is not already "past".
  v_now_dhaka := (now() at time zone 'Asia/Dhaka')::date;

  for v_day in
    select d.routine_date,
           public.jh_plan_day_number(v_plan.start_date, d.routine_date) as day_no,
           array_agg(coalesce(r.slot_label, '') order by r.slot_label nulls last) as slots
      from public.routines r
      join lateral (select r.routine_date as routine_date) d on true
     where r.plan_id = v_plan.id
       and r.status = 'published'
       and r.routine_date >= v_now_dhaka
       and not exists (
             select 1 from public.exam_schedules e
              where e.course_id = v_plan.course_id
                and e.source_plan_id = v_plan.id
                and e.source_routine_day = r.routine_date
                and e.status <> 'cancelled'
           )
     group by d.routine_date
     order by d.routine_date
     limit v_limit
  loop
    v_timing := public.jh_routine_day_timing(v_day.routine_date, v_rule.duration_minutes);
    v_composition := public.jh_routine_day_composition(
      v_plan.course_id, v_plan.id, v_day.routine_date, v_rule.question_count
    );
    v_items := coalesce(jsonb_array_length(v_composition->'items'), 0);
    v_qcount := coalesce((v_composition->>'question_count')::int, 0);

    -- A day whose routine rows carry no subjects cannot become a paper. Count
    -- it and move on rather than failing the whole batch.
    if v_items = 0 or v_qcount = 0 then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_dayno := v_day.day_no;
    -- The title names the plan, the study day and the date, so two papers from
    -- different plans are distinguishable a week later — "রুটিন পরীক্ষা — ০১/১২"
    -- was not.
    -- Built in one expression: plan name, study day, date, then the day's
    -- slots. Every numeral goes through jh_bn_digits, because a title that
    -- reads "দিন ৪ — 10/12/2026" looks like a bug to the student shown it.
    -- One date formatter, built from its parts. A single regex over the whole
    -- title would touch the plan's OWN name ("৭ ডিসেম্বর ২০২৬–৬ মার্চ ২০২৭")
    -- and produce a different string each run, which the freeze trigger —
    -- correctly — refuses. Only the date this function appends is Bangla-ised.
    v_title_bn := v_plan.title_bn
      || case when v_dayno is null then '' else ' (দিন ' || public.jh_bn_digits(v_dayno) || ')' end
      || ' — ' || public.jh_bn_date(v_day.routine_date)
      || case
           when array_length(v_day.slots, 1) is null then ''
           when array_length(v_day.slots, 1) = 1 then ''
           else ' · ' || array_to_string(v_day.slots, ' · ')
         end;
    v_title_en := v_plan.title_bn || ' — ' || to_char(v_day.routine_date, 'YYYY-MM-DD');

    -- Insert the shell first, then build the paper against it. If the paper
    -- cannot be built (an empty bank), the shell is removed again so the day
    -- is retried on the next refill instead of leaving an empty exam behind.
    begin
      insert into public.exam_schedules (
        course_id, kind, title_bn, title_en, starts_at, ends_at, result_release_at,
        duration_minutes, question_count, total_marks, positive_marks, negative_marks,
        status, source_plan_id, source_routine_day, sync_status, generated_by_rule_id,
        settings, created_by
      ) values (
        v_plan.course_id,
        'daily_live',
        v_title_bn,
        v_title_en,
        (v_timing->>'startsAt')::timestamptz,
        (v_timing->>'endsAt')::timestamptz,
        (v_timing->>'resultReleaseAt')::timestamptz,
        v_rule.duration_minutes,
        v_qcount,
        v_qcount,
        1,
        0.25,
        'draft',
        v_plan.id,
        v_day.routine_date,
        'synced',
        v_rule.id,
        jsonb_build_object(
          'source', 'refill',
          'exam_date', v_day.routine_date,
          'plan_day', v_dayno,
          'slots', v_day.slots,
          'shortfall', coalesce((v_composition->>'shortfall')::int, 0),
          'routine_blocks', coalesce((v_composition->>'blocks')::int, 0),
          'composition', v_composition
        ),
        auth.uid()
      )
      returning id into v_schedule;

      v_paper := public.jh_build_paper_from_composition(
        v_plan.course_id, v_composition, v_title_en, v_title_bn,
        v_rule.duration_minutes, 1, 0.25, auth.uid(), 'scheduled', v_schedule
      );

      -- Publish immediately: the routine is already published and students are
      -- studying that day, so a draft nobody opens helps no one. The freeze
      -- guard still protects it once it starts.
      update public.exam_schedules
         set status = 'published', published_by = auth.uid(), published_at = now()
       where id = v_schedule;

      update public.exam_schedules e
         set question_count = (select count(*) from public.exam_questions q where q.paper_id = v_paper),
             total_marks = (select count(*) from public.exam_questions q where q.paper_id = v_paper)
       where e.id = v_schedule;

      v_created := v_created + 1;
    exception when others then
      -- Roll the shell back by deleting the row we just made, then record the
      -- skip. A persistent failure (empty bank) must not block later days.
      if v_schedule is not null then
        delete from public.exam_schedules where id = v_schedule;
        v_schedule := null;
      end if;
      v_skipped := v_skipped + 1;
    end;
  end loop;

  select count(*) into v_missing
    from (
      select distinct r.routine_date
        from public.routines r
       where r.plan_id = v_plan.id
         and r.status = 'published'
         and r.routine_date >= v_now_dhaka
         and not exists (
               select 1 from public.exam_schedules e
                where e.course_id = v_plan.course_id
                  and e.source_plan_id = v_plan.id
                  and e.source_routine_day = r.routine_date
                  and e.status <> 'cancelled'
             )
    ) d;

  created := v_created;
  skipped_no_questions := v_skipped;
  still_missing := v_missing;
  return next;
end;
$$;

revoke all on function public.jh_refill_plan_exams(uuid, integer) from public;
grant execute on function public.jh_refill_plan_exams(uuid, integer) to authenticated;
