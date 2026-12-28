-- Private, bounded worker for V2 only. No scheduler is configured here: the
-- application must not enable V2 until this worker is securely scheduled and
-- snapshots/correction and the remaining security audits have been implemented.
create table if not exists public.exam_lifecycle_worker_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  processed integer not null default 0,
  published integer not null default 0,
  errors jsonb not null default '[]'::jsonb
);
alter table public.exam_lifecycle_worker_runs enable row level security;
revoke all on public.exam_lifecycle_worker_runs from public, anon, authenticated;
grant select on public.exam_lifecycle_worker_runs to service_role;

-- Per-attempt contributions make publication idempotent and provide the
-- accounting needed by a future audited correction workflow. No V1 data is
-- backfilled or rewritten.
create table if not exists public.exam_progress_contributions_v2 (
  attempt_id uuid not null references public.exam_attempts(id) on delete restrict,
  user_id uuid not null references public.profiles(id) on delete restrict,
  course_id uuid not null references public.courses(id) on delete restrict,
  subject_id uuid references public.subjects(id) on delete restrict,
  topic_id uuid references public.topics(id) on delete restrict,
  subtopic_id uuid references public.subtopics(id) on delete restrict,
  questions_attempted integer not null check (questions_attempted > 0),
  questions_correct integer not null check (questions_correct >= 0 and questions_correct <= questions_attempted),
  submitted_at timestamptz not null
);
create unique index if not exists exam_progress_contributions_v2_scope_idx
  on public.exam_progress_contributions_v2(attempt_id, subject_id, topic_id, subtopic_id) nulls not distinct;
alter table public.exam_progress_contributions_v2 enable row level security;
alter table public.exam_progress_contributions_v2 force row level security;
revoke all on public.exam_progress_contributions_v2 from public, anon, authenticated, service_role;

create or replace function public.jh_run_live_exam_worker(p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run bigint;
  v_attempt record;
  v_schedule record;
  v_processed integer := 0;
  v_published integer := 0;
  v_errors jsonb := '[]'::jsonb;
  v_limit integer := greatest(1, least(coalesce(p_limit,100),500));
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Worker requires service role' using errcode = '42501';
  end if;
  insert into public.exam_lifecycle_worker_runs default values returning id into v_run;

  -- Freeze due, pre-built papers first. Failures are logged and retried; the
  -- content guard keeps their questions locked until a snapshot exists.
  for v_schedule in select s.id from public.exam_schedules s
    where s.lifecycle_version=2 and s.status='published' and s.starts_at <= clock_timestamp()
      and not exists (select 1 from public.exam_frozen_papers_v2 f where f.schedule_id=s.id)
    order by s.starts_at, s.id limit v_limit for update of s skip locked
  loop
    begin
      perform public.jh_freeze_v2_paper(v_schedule.id);
    exception when others then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('schedule_id', v_schedule.id, 'error', sqlerrm));
    end;
  end loop;

  for v_attempt in
    select a.id from public.exam_attempts a
    join public.exam_schedules s on s.id = a.schedule_id
    where s.lifecycle_version = 2 and a.status = 'in_progress'
      and a.deadline_at <= clock_timestamp()
    order by a.deadline_at, a.id
    limit v_limit for update of a skip locked
  loop
    begin
      perform public.jh_submit_attempt_internal(v_attempt.id, 'timeout', true);
      v_processed := v_processed + 1;
    exception when others then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('attempt_id', v_attempt.id, 'error', sqlerrm));
    end;
  end loop;

  -- A schedule publishes as one transaction only after every participant has a
  -- scored result. Skipped/failed submissions are retried on the next run.
  for v_schedule in
    select s.id, s.result_release_at from public.exam_schedules s
    where s.lifecycle_version = 2 and s.status in ('published','completed') and s.lifecycle_results_published_at is null
      and s.result_release_at <= clock_timestamp()
      and exists (select 1 from public.exam_frozen_papers_v2 f where f.schedule_id=s.id)
      and not exists (select 1 from public.exam_attempts a
        where a.schedule_id = s.id and (a.status = 'in_progress' or not exists (
          select 1 from public.results r where r.attempt_id = a.id)))
    order by s.result_release_at, s.id
    limit v_limit for update of s skip locked
  loop
    begin
      -- Apply only newly recorded contributions. The ledger, aggregate update,
      -- ranking and visibility marker commit together or all roll back.
      with contributions as (
        insert into public.exam_progress_contributions_v2
          (attempt_id,user_id,course_id,subject_id,topic_id,subtopic_id,
           questions_attempted,questions_correct,submitted_at)
        select a.id,a.user_id,a.course_id,q.subject_id,q.topic_id,q.subtopic_id,
          count(*) filter (where sa.selected_option is not null)::integer,
          count(*) filter (where sa.selected_option = q.correct_option)::integer,
          a.submitted_at
        from public.exam_attempts a
        join public.exam_frozen_questions_v2 f on f.paper_id=a.paper_id
        cross join lateral jsonb_populate_record(null::public.questions, f.content) q
        left join public.student_answers sa on sa.attempt_id=a.id and sa.question_id=f.question_id
        where a.schedule_id=v_schedule.id and a.status <> 'in_progress'
        group by a.id,a.user_id,a.course_id,q.subject_id,q.topic_id,q.subtopic_id,a.submitted_at
        having count(*) filter (where sa.selected_option is not null) > 0
        on conflict (attempt_id,subject_id,topic_id,subtopic_id) do nothing
        returning user_id,course_id,subject_id,topic_id,subtopic_id,
          questions_attempted,questions_correct,submitted_at
      ), totals as (
        select user_id,course_id,subject_id,topic_id,subtopic_id,
          sum(questions_attempted)::integer as attempted, sum(questions_correct)::integer as correct,
          max(submitted_at) as last_practiced_at
        from contributions group by user_id,course_id,subject_id,topic_id,subtopic_id
      )
      insert into public.study_progress
        (user_id,course_id,subject_id,topic_id,subtopic_id,questions_attempted,questions_correct,last_practiced_at,updated_at)
      select user_id,course_id,subject_id,topic_id,subtopic_id,attempted,correct,last_practiced_at,clock_timestamp()
      from totals
      on conflict (user_id,course_id,subject_id,topic_id,subtopic_id) do update set
        questions_attempted=public.study_progress.questions_attempted + excluded.questions_attempted,
        questions_correct=public.study_progress.questions_correct + excluded.questions_correct,
        last_practiced_at=greatest(public.study_progress.last_practiced_at,excluded.last_practiced_at),
        updated_at=clock_timestamp();

      with ranked as (
        select r.id, rank() over (order by r.score desc, r.accuracy desc)::integer as place
        from public.results r join public.exam_attempts a on a.id = r.attempt_id
        where r.schedule_id = v_schedule.id
      )
      update public.results r set rank = ranked.place, is_released = true,
        released_at = clock_timestamp() from ranked where ranked.id = r.id;
      update public.exam_attempts set is_released = true, released_at = clock_timestamp(), updated_at = clock_timestamp()
        where schedule_id = v_schedule.id and status <> 'in_progress';
      update public.exam_schedules set lifecycle_results_published_at = clock_timestamp()
        where id = v_schedule.id;
      v_published := v_published + 1;
    exception when others then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('schedule_id', v_schedule.id, 'error', sqlerrm));
    end;
  end loop;

  update public.exam_lifecycle_worker_runs set finished_at = clock_timestamp(),
    processed = v_processed, published = v_published, errors = v_errors where id = v_run;
  return jsonb_build_object('run_id', v_run, 'processed', v_processed, 'published', v_published, 'errors', v_errors);
end;
$$;
revoke all on function public.jh_run_live_exam_worker(integer) from public, anon, authenticated;
grant execute on function public.jh_run_live_exam_worker(integer) to service_role;

create or replace function public.jh_release_due_results()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_results int := 0;
  v_attempts int := 0;
begin
  update public.results r
  set is_released = true,
      released_at = coalesce(r.released_at, es.result_release_at, now())
  from public.exam_schedules es
  where es.id = r.schedule_id
    and es.lifecycle_version = 1
    and not r.is_released
    and es.result_release_at is not null
    and es.result_release_at <= now();
  get diagnostics v_results = row_count;

  update public.exam_attempts a
  set is_released = true,
      released_at = coalesce(a.released_at, es.result_release_at, now()),
      updated_at = now()
  from public.exam_schedules es
  where es.id = a.schedule_id
    and es.lifecycle_version = 1
    and a.status <> 'in_progress'
    and not a.is_released
    and es.result_release_at is not null
    and es.result_release_at <= now();
  get diagnostics v_attempts = row_count;

  return v_results + v_attempts;
end;
$$;

revoke all on function public.jh_release_due_results() from public;
grant execute on function public.jh_release_due_results() to authenticated, service_role;

-- Safe attempt metadata for exam cards, including embargoed submissions. No
-- scores, result IDs, answer keys or other participants are exposed.
create or replace function public.jh_own_schedule_attempts(p_schedule_ids uuid[])
returns table(id uuid, schedule_id uuid, status text, deadline_at timestamptz)
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if coalesce(array_length(p_schedule_ids,1),0) > 1000 then
    raise exception 'Too many schedules' using errcode='22023';
  end if;
  return query select a.id,a.schedule_id,a.status,a.deadline_at from public.exam_attempts a
    where a.user_id=auth.uid() and a.schedule_id = any(p_schedule_ids);
end;
$$;
revoke all on function public.jh_own_schedule_attempts(uuid[]) from public, anon;
grant execute on function public.jh_own_schedule_attempts(uuid[]) to authenticated;

alter table public.exam_lifecycle_worker_runs force row level security;
