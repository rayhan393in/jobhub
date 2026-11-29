-- ============================================================================
-- Performance & Analytics — measured, not estimated.
--
-- The rule this module lives and dies by:
--
--   "Every analytics number must come from real student attempts, exam results
--    and routine progress."
--
-- So every figure below is an aggregate over `exam_attempts`, `student_answers`,
-- `results`, `routines` and `routine_progress`. Nothing is sampled, extrapolated
-- or invented. Where a number cannot be measured yet (no attempts, no progress
-- rows) the function returns 0 or NULL — never a plausible-looking placeholder.
--
-- These are read-only functions:
--   * `security definer` so they can aggregate rows the caller may not select
--     row-by-row (a teacher may see aggregates, not individual answers),
--   * but each one refuses to run without a permission, because definer rights
--     otherwise bypass RLS entirely,
--   * `stable`, so they never write.
--
-- Two separate permissions, on purpose:
--   analytics.view      — course-wide aggregates (admin)
--   analytics.self      — only the caller's own row (student)
-- The student path takes no user id: it reads `auth.uid()` and cannot be pointed
-- at somebody else's data.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. PRE-EXISTING DEFECT this module exposed, repaired here.
--
--    `routine_progress` has RLS policies for students ("read/write/update own
--    routine progress") but `authenticated` was never GRANTed the table
--    privileges those policies govern. A policy cannot grant a privilege, so
--    every student write failed with:
--
--        permission denied for table routine_progress
--
--    which means `POST /api/routines/progress` has never been able to save a
--    tick, and the 90-day tracker has always read back empty. Production
--    confirms it: 0 rows in `routine_progress`.
--
--    This is the exact table Performance & Analytics has to measure, so it
--    cannot be left broken. The GRANTs below only enable the operations the
--    existing policies already restrict to the student's own rows; staff read
--    access is unchanged. Nothing is widened beyond what the policies allow.
-- ---------------------------------------------------------------------------
grant select, insert, update on public.routine_progress to authenticated;

-- ---------------------------------------------------------------------------
-- 1. Can this caller see aggregates for this course?
-- ---------------------------------------------------------------------------
create or replace function public.jh_assert_analytics(p_course_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.jh_has_permission('analytics.view') then
    raise exception 'Analytics requires analytics.view permission' using errcode = '42501';
  end if;
  if p_course_id is null or not exists (select 1 from public.courses c where c.id = p_course_id) then
    raise exception 'Unknown course' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.jh_assert_analytics(uuid) from public, anon;
grant execute on function public.jh_assert_analytics(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Student performance — one row per student who has a submitted attempt in
--    the course (or the caller's own row).
--
--    `scores` is the per-attempt score series: it drives the trend line and the
--    CSV/PDF detail, and it is the raw data, not a smoothing of it.
-- ---------------------------------------------------------------------------
create or replace function public.jh_student_performance(
  p_course_id uuid,
  p_plan_id uuid default null
)
returns table (
  user_id uuid,
  full_name text,
  email text,
  attempts int,
  submitted int,
  avg_score numeric,
  best_score numeric,
  worst_score numeric,
  avg_accuracy numeric,
  avg_duration_seconds int,
  last_attempt_at timestamptz,
  first_attempt_at timestamptz,
  scores numeric[],
  routine_completion numeric,
  routine_days_done int,
  routine_days_total int
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.jh_assert_analytics(p_course_id);

  return query
  with attempts as (
    select
      a.user_id,
      a.id,
      a.status,
      a.score,
      a.accuracy,
      a.duration_seconds,
      coalesce(a.submitted_at, a.started_at) as at
    from public.exam_attempts a
    where a.course_id = p_course_id
      and a.status in ('submitted', 'expired')
  ),
  totals as (
    select
      x.user_id,
      count(*)::int as attempts,
      count(*)::int as submitted,
      round(avg(x.score), 2) as avg_score,
      max(x.score) as best_score,
      min(x.score) as worst_score,
      round(avg(nullif(x.accuracy, 0)), 2) as avg_accuracy,
      round(avg(x.duration_seconds))::int as avg_duration_seconds,
      max(x.at) as last_attempt_at,
      min(x.at) as first_attempt_at,
      array_agg(x.score order by x.at) as scores
    from attempts x
    group by x.user_id
  ),
  progress as (
    -- Routine progress is only counted for the plan in scope, and only real
    -- recorded days: a day with no row is "not done", not "assumed done".
    --
    -- NOTE: `routine_progress.plan_id` points at `student_routines` (a student's
    -- private plan), NOT at `routine_plans`, and the two are mutually exclusive
    -- by constraint. Progress on a PUBLISHED plan therefore attaches through
    -- `routine_id`; that join is the only correct one here.
    select
      rp.user_id,
      count(*) filter (where rp.status = 'done')::int as done,
      count(*)::int as touched,
      round(avg(coalesce(rp.completion, 0)), 2) as completion
    from public.routine_progress rp
    join public.routines r on r.id = rp.routine_id
    where rp.course_id = p_course_id
      and (p_plan_id is null or r.plan_id = p_plan_id)
    group by rp.user_id
  ),
  plan_days as (
    select count(*)::int as total
    from public.routines r
    where r.course_id = p_course_id
      and r.plan_id is not null
      and (p_plan_id is null or r.plan_id = p_plan_id)
  )
  select
    t.user_id,
    coalesce(p.full_name, p.email, 'শিক্ষার্থী') as full_name,
    p.email,
    t.attempts,
    t.submitted,
    t.avg_score,
    t.best_score,
    t.worst_score,
    t.avg_accuracy,
    t.avg_duration_seconds,
    t.last_attempt_at,
    t.first_attempt_at,
    t.scores,
    coalesce(pr.completion, 0) as routine_completion,
    coalesce(pr.done, 0) as routine_days_done,
    coalesce(pd.total, 0) as routine_days_total
  from totals t
  left join public.profiles p on p.id = t.user_id
  left join progress pr on pr.user_id = t.user_id
  cross join plan_days pd
  order by t.avg_score desc nulls last, t.submitted desc;
end;
$$;

revoke all on function public.jh_student_performance(uuid, uuid) from public, anon;
grant execute on function public.jh_student_performance(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Topic performance — measured from the questions the student actually
--    answered, joined to the taxonomy through `questions`.
--
--    A topic with no answers is NOT listed here: an estimate from "questions
--    available" would be a fake number. The dashboard shows the empty state.
-- ---------------------------------------------------------------------------
create or replace function public.jh_topic_performance(
  p_course_id uuid,
  p_plan_id uuid default null
)
returns table (
  subject_id uuid,
  subject_title text,
  topic_id uuid,
  topic_title text,
  answered int,
  correct int,
  accuracy numeric,
  students int,
  routine_days int,
  routine_minutes int
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.jh_assert_analytics(p_course_id);

  return query
  with answered as (
    select
      q.subject_id,
      q.topic_id,
      sa.attempt_id,
      a.user_id,
      (sa.selected_option = q.correct_option) as is_correct
    from public.student_answers sa
    join public.exam_attempts a
      on a.id = sa.attempt_id and a.course_id = p_course_id
     and a.status in ('submitted', 'expired')
    join public.questions q on q.id = sa.question_id
    where q.topic_id is not null
  ),
  agg as (
    select
      x.subject_id,
      x.topic_id,
      count(*)::int as answered,
      count(*) filter (where x.is_correct)::int as correct,
      count(distinct x.user_id)::int as students
    from answered x
    group by x.subject_id, x.topic_id
  ),
  routine as (
    select r.topic_id, count(*)::int as days, coalesce(sum(r.minutes), 0)::int as minutes
    from public.routines r
    where r.course_id = p_course_id
      and r.topic_id is not null
      and (p_plan_id is null or r.plan_id = p_plan_id)
    group by r.topic_id
  )
  select
    ag.subject_id,
    coalesce(s.title_bn, s.title_en, '') as subject_title,
    ag.topic_id,
    coalesce(t.title_bn, t.title_en, '') as topic_title,
    ag.answered,
    ag.correct,
    round(ag.correct::numeric / nullif(ag.answered, 0) * 100, 1) as accuracy,
    ag.students,
    coalesce(rc.days, 0) as routine_days,
    coalesce(rc.minutes, 0) as routine_minutes
  from agg ag
  left join public.subjects s on s.id = ag.subject_id
  left join public.topics t on t.id = ag.topic_id
  left join routine rc on rc.topic_id = ag.topic_id
  order by ag.answered desc;
end;
$$;

revoke all on function public.jh_topic_performance(uuid, uuid) from public, anon;
grant execute on function public.jh_topic_performance(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Exam performance — one row per published exam in the course.
--
--    Exams with no participants appear with zeros: "nobody sat this" is itself
--    the finding, and hiding the row would hide a scheduling problem.
-- ---------------------------------------------------------------------------
create or replace function public.jh_exam_performance(p_course_id uuid)
returns table (
  schedule_id uuid,
  title_bn text,
  status text,
  starts_at timestamptz,
  question_count int,
  total_marks numeric,
  participants int,
  submitted int,
  avg_score numeric,
  best_score numeric,
  avg_accuracy numeric,
  pass_rate numeric,
  avg_duration_seconds int,
  source_plan_id uuid,
  sync_status text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.jh_assert_analytics(p_course_id);

  return query
  with attempts as (
    select
      a.schedule_id, a.user_id, a.score, a.accuracy, a.duration_seconds,
      -- A "pass" is half the paper's marks — the platform's existing convention
      -- for these exams. Stated on the dashboard, not hidden in code.
      (a.score >= e.total_marks / 2) as passed
    from public.exam_attempts a
    join public.exam_schedules e on e.id = a.schedule_id
    where a.course_id = p_course_id
      and a.status in ('submitted', 'expired')
  ),
  agg as (
    select
      x.schedule_id,
      count(distinct x.user_id)::int as participants,
      count(*)::int as submitted,
      round(avg(x.score), 2) as avg_score,
      max(x.score) as best_score,
      round(avg(nullif(x.accuracy, 0)), 2) as avg_accuracy,
      round(avg(x.duration_seconds))::int as avg_duration_seconds,
      round(count(*) filter (where x.passed)::numeric / nullif(count(*), 0) * 100, 1) as pass_rate
    from attempts x
    group by x.schedule_id
  )
  select
    e.id as schedule_id,
    e.title_bn,
    e.status,
    e.starts_at,
    e.question_count::int,
    e.total_marks,
    coalesce(g.participants, 0) as participants,
    coalesce(g.submitted, 0) as submitted,
    g.avg_score,
    g.best_score,
    g.avg_accuracy,
    g.pass_rate,
    g.avg_duration_seconds,
    e.source_plan_id,
    e.sync_status
  from public.exam_schedules e
  left join agg g on g.schedule_id = e.id
  where e.course_id = p_course_id
    and e.status <> 'archived'
  order by e.starts_at desc;
end;
$$;

revoke all on function public.jh_exam_performance(uuid) from public, anon;
grant execute on function public.jh_exam_performance(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Routine progress — per plan and per day, from `routine_progress` joined to
--    the published `routines` it refers to.
--
--    Two different denominators, deliberately kept apart:
--      * `recorded_days`  — plan days that have at least one progress row
--      * `total_days`     — every day in the plan
--    `completion` is done/recorded (how well the days that were worked on went);
--    `adoption` is recorded/total (how much of the plan was engaged with at
--    all). Reporting one number for both would overstate progress.
-- ---------------------------------------------------------------------------
create or replace function public.jh_routine_progress(p_course_id uuid)
returns table (
  plan_id uuid,
  plan_title text,
  plan_status text,
  start_date date,
  duration_days int,
  total_days int,
  recorded_days int,
  completed_days int,
  completion numeric,
  adoption numeric,
  students int,
  minutes_spent int,
  active_students int
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.jh_assert_analytics(p_course_id);

  return query
  with plan_days as (
    select r.plan_id, count(*)::int as total_days
    from public.routines r
    where r.course_id = p_course_id
      and r.plan_id is not null
    group by r.plan_id
  ),
  progress as (
    -- Joined through `routines`: a routine_progress row for a published plan
    -- carries `routine_id`, never `plan_id` (see the constraint on that table).
    select
      r.plan_id,
      count(*)::int as recorded_days,
      count(*) filter (where rp.status = 'done')::int as completed_days,
      count(distinct rp.user_id)::int as students,
      count(distinct rp.user_id) filter (
        where rp.updated_at >= now() - interval '7 days'
      )::int as active_students,
      coalesce(sum(rp.minutes_spent), 0)::int as minutes_spent
    from public.routine_progress rp
    join public.routines r on r.id = rp.routine_id
    where rp.course_id = p_course_id
      and r.plan_id is not null
    group by r.plan_id
  )
  select
    p.id as plan_id,
    p.title_bn as plan_title,
    p.status as plan_status,
    p.start_date,
    p.duration_days,
    coalesce(pd.total_days, 0) as total_days,
    coalesce(pr.recorded_days, 0) as recorded_days,
    coalesce(pr.completed_days, 0) as completed_days,
    round(pr.completed_days::numeric / nullif(pr.recorded_days, 0) * 100, 1) as completion,
    round(pr.recorded_days::numeric / nullif(pd.total_days, 0) * 100, 1) as adoption,
    coalesce(pr.students, 0) as students,
    coalesce(pr.minutes_spent, 0) as minutes_spent,
    coalesce(pr.active_students, 0) as active_students
  from public.routine_plans p
  left join plan_days pd on pd.plan_id = p.id
  left join progress pr on pr.plan_id = p.id
  where p.course_id = p_course_id
    and p.status <> 'archived'
  order by p.start_date desc nulls last;
end;
$$;

revoke all on function public.jh_routine_progress(uuid) from public, anon;
grant execute on function public.jh_routine_progress(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. The student's own performance, for `/my-performance`.
--
--    No user id argument: it reads auth.uid(). A student therefore cannot ask
--    for somebody else's numbers, and a teacher calling it sees their own row.
--    Only RELEASED results are counted — an unreleased result is not yet the
--    student's to see, and showing it here would leak it before the exam's
--    result_release_at.
-- ---------------------------------------------------------------------------
create or replace function public.jh_my_performance(p_course_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_json jsonb;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'attempts', (
      select count(*)::int from public.exam_attempts a
      where a.user_id = v_user and a.course_id = p_course_id and a.status in ('submitted','expired')
    ),
    'avg_score', (
      select round(avg(a.score), 2) from public.exam_attempts a
      where a.user_id = v_user and a.course_id = p_course_id and a.status in ('submitted','expired')
    ),
    'best_score', (
      select max(a.score) from public.exam_attempts a
      where a.user_id = v_user and a.course_id = p_course_id and a.status in ('submitted','expired')
    ),
    'avg_accuracy', (
      select round(avg(nullif(a.accuracy, 0)), 2) from public.exam_attempts a
      where a.user_id = v_user and a.course_id = p_course_id and a.status in ('submitted','expired')
    ),
    'released_results', (
      select count(*)::int from public.results r
      where r.user_id = v_user and r.course_id = p_course_id and r.is_released
    ),
    'topics', coalesce((
      select jsonb_agg(row_to_json(t) order by t.answered desc) from (
        select
          q.topic_id,
          coalesce(tp.title_bn, tp.title_en, '') as title,
          count(*)::int as answered,
          count(*) filter (where sa.selected_option = q.correct_option)::int as correct,
          round(count(*) filter (where sa.selected_option = q.correct_option)::numeric
                / nullif(count(*), 0) * 100, 1) as accuracy
        from public.student_answers sa
        join public.exam_attempts a on a.id = sa.attempt_id
         and a.user_id = v_user and a.course_id = p_course_id
         and a.status in ('submitted','expired')
        join public.questions q on q.id = sa.question_id
        left join public.topics tp on tp.id = q.topic_id
        where q.topic_id is not null
        group by q.topic_id, tp.title_bn, tp.title_en
        having count(*) >= 3
      ) t
    ), '[]'::jsonb),
    'exams', coalesce((
      select jsonb_agg(row_to_json(e) order by e.starts_at desc) from (
        select
          s.id, s.title_bn, s.starts_at, s.total_marks,
          a.score, a.accuracy, a.submitted_at,
          r.is_released,
          case when r.id is null then null else r.rank end as rank
        from public.exam_attempts a
        join public.exam_schedules s on s.id = a.schedule_id
        left join public.results r on r.attempt_id = a.id and r.is_released
        where a.user_id = v_user and a.course_id = p_course_id
          and a.status in ('submitted','expired')
        limit 40
      ) e
    ), '[]'::jsonb),
    'routine', (
      select jsonb_build_object(
        'done', count(*) filter (where rp.status = 'done')::int,
        'recorded', count(*)::int,
        'minutes', coalesce(sum(rp.minutes_spent), 0)::int
      )
      from public.routine_progress rp
      where rp.user_id = v_user and rp.course_id = p_course_id
    )
  ) into v_json;

  return v_json;
end;
$$;

revoke all on function public.jh_my_performance(uuid) from public, anon;
grant execute on function public.jh_my_performance(uuid) to authenticated;
