-- Staged lifecycle foundations: opt-in only; existing records and deadlines
-- remain untouched. V2 is NOT enabled by the app until embargo, snapshot,
-- worker and correction paths are complete and tested.
alter table public.exam_schedules
  add column if not exists lifecycle_version smallint not null default 1,
  add column if not exists lifecycle_results_published_at timestamptz;

alter table public.exam_schedules drop constraint if exists exam_schedules_lifecycle_version_check;
alter table public.exam_schedules add constraint exam_schedules_lifecycle_version_check
  check (lifecycle_version in (1, 2));

create or replace function public.jh_validate_lifecycle_window()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and old.lifecycle_version = 2 and clock_timestamp() >= old.starts_at
     and not (current_user = pg_get_userbyid((select relowner from pg_class where oid='public.exam_schedules'::regclass))
              and current_setting('jh.exam_freeze_bypass', true) = 'on')
     and row(new.starts_at,new.ends_at,new.result_release_at,new.duration_minutes,new.question_count,
             new.total_marks,new.positive_marks,new.negative_marks,new.settings,new.course_id,
             new.title_bn,new.title_en,new.kind,new.routine_id,new.lifecycle_version)
         is distinct from
         row(old.starts_at,old.ends_at,old.result_release_at,old.duration_minutes,old.question_count,
             old.total_marks,old.positive_marks,old.negative_marks,old.settings,old.course_id,
             old.title_bn,old.title_en,old.kind,old.routine_id,old.lifecycle_version) then
    raise exception 'V2 exam configuration is locked after start' using errcode = '42501';
  end if;
  if new.lifecycle_version = 2 then
    if tg_op = 'INSERT' and new.lifecycle_results_published_at is not null then
      raise exception 'New V2 exams cannot start published' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and new.lifecycle_results_published_at is distinct from old.lifecycle_results_published_at then
      if current_user <> pg_get_userbyid((select relowner from pg_class where oid='public.exam_schedules'::regclass))
         or old.lifecycle_results_published_at is not null or new.lifecycle_results_published_at is null
         or clock_timestamp() < new.result_release_at
         or exists (select 1 from public.exam_attempts a where a.schedule_id = old.id
           and (a.status = 'in_progress' or not exists (select 1 from public.results r where r.attempt_id=a.id))) then
        raise exception 'V2 results cannot be published yet or unpublished' using errcode = '23514';
      end if;
    end if;
    if new.result_release_at < new.ends_at + make_interval(mins => new.duration_minutes) then
      raise exception 'Result release must be at or after entry close plus duration' using errcode = '23514';
    end if;
    if (tg_op = 'INSERT' or old.lifecycle_version <> 2) and new.starts_at <= clock_timestamp() then
      raise exception 'Lifecycle version 2 can only be enabled before the exam starts' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and old.lifecycle_version <> 2 and exists (
      select 1 from public.exam_attempts where schedule_id = old.id
    ) then
      raise exception 'Cannot change lifecycle version after an attempt exists' using errcode = '23514';
    end if;
  elsif tg_op = 'UPDATE' and old.lifecycle_version = 2 then
    if old.starts_at <= clock_timestamp() or exists (
      select 1 from public.exam_attempts where schedule_id = old.id
    ) then
      raise exception 'Cannot change lifecycle version after the exam starts' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists jh_validate_lifecycle_window on public.exam_schedules;
create trigger jh_validate_lifecycle_window before insert or update on public.exam_schedules
for each row execute function public.jh_validate_lifecycle_window();

create or replace function public.jh_start_scheduled_attempt(p_schedule_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_schedule public.exam_schedules;
  v_existing public.exam_attempts;
  v_paper uuid;
  v_now timestamptz;
  v_deadline timestamptz;
  v_attempt uuid;
  v_count integer;
  v_sections jsonb;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select * into v_schedule from public.exam_schedules where id = p_schedule_id for update;
  if not found then
    raise exception 'Exam not found' using errcode = 'P0002';
  end if;
  -- Capture the wall clock after the schedule lock is acquired. Transaction
  -- start time is not an admission time when this request waited on a lock.
  v_now := clock_timestamp();

  -- Version 2 makes the entry window apply only to NEW attempts. An existing
  -- candidate may resume after the gate closes (even if the schedule completed).
  if v_schedule.lifecycle_version = 2 then
    select * into v_existing from public.exam_attempts
     where user_id = v_user and schedule_id = p_schedule_id;
    if found and v_schedule.status <> 'cancelled' then
      return jsonb_build_object(
        'attempt_id', v_existing.id, 'deadline_at', v_existing.deadline_at,
        'resumed', true, 'status', v_existing.status
      );
    end if;
  end if;

  if v_schedule.status <> 'published' then
    raise exception 'This exam is not open for participation' using errcode = '42501';
  end if;
  if v_now < v_schedule.starts_at then
    raise exception 'This exam has not started yet' using errcode = 'P0001';
  end if;
  if v_now >= v_schedule.ends_at then
    raise exception 'The entry window for this exam has closed' using errcode = 'P0001';
  end if;

  select * into v_existing from public.exam_attempts
   where user_id = v_user and schedule_id = p_schedule_id;
  if found then
    return jsonb_build_object(
      'attempt_id', v_existing.id, 'deadline_at', v_existing.deadline_at,
      'resumed', true, 'status', v_existing.status
    );
  end if;

  select id, question_count into v_paper, v_count
  from public.exam_papers where schedule_id = p_schedule_id
  order by created_at desc limit 1;

  -- V2 requires its complete paper before start: lazy construction could
  -- otherwise change the content after the opening instant.
  if v_schedule.lifecycle_version = 2 and v_paper is null then
    raise exception 'V2 exam must have a paper before start' using errcode = 'P0001';
  end if;

  -- Lazy build: no paper yet, but the schedule carries its own routine-scoped
  -- composition. Lock the schedule row so only one entrant builds.
  if v_paper is null then
    v_sections := v_schedule.settings -> 'composition' -> 'sections';
    if jsonb_typeof(v_sections) = 'array' and jsonb_array_length(v_sections) > 0 then
      perform 1 from public.exam_schedules where id = p_schedule_id for update;

      -- Someone else may have built it while we waited for the lock.
      select id, question_count into v_paper, v_count
      from public.exam_papers where schedule_id = p_schedule_id
      order by created_at desc limit 1;

      if v_paper is null then
        begin
          v_paper := public.jh_build_paper_sectioned(
            v_schedule.course_id,
            v_sections,
            coalesce(v_schedule.title_en, ''),
            coalesce(v_schedule.title_bn, ''),
            v_schedule.duration_minutes,
            v_schedule.total_marks,
            v_schedule.negative_marks,
            coalesce(v_schedule.created_by, v_schedule.published_by, v_user),
            coalesce(
              v_schedule.settings -> 'difficulty_mix',
              '{"previous":0,"easy":30,"medium":50,"hard":20}'::jsonb
            ),
            'scheduled',
            p_schedule_id
          );
        exception when others then
          raise exception 'প্রশ্নপত্র তৈরি করা যায়নি — প্রশ্নব্যাংকে এই পরীক্ষার টপিকে যথেষ্ট প্রশ্ন নেই (%)', sqlerrm
            using errcode = 'P0001';
        end;
        select question_count into v_count from public.exam_papers where id = v_paper;
      end if;
    end if;
  end if;

  if v_paper is null then
    raise exception 'No paper has been published for this exam' using errcode = 'P0001';
  end if;

  if v_schedule.lifecycle_version = 2 then
    v_paper := public.jh_freeze_v2_paper(p_schedule_id);
  end if;

  -- Paper construction may take time. Admission and the individual clock
  -- begin only when the paper is ready, and never after the entry gate closes.
  v_now := clock_timestamp();
  if v_now >= v_schedule.ends_at then
    raise exception 'The entry window for this exam has closed' using errcode = 'P0001';
  end if;

  -- Legacy schedules keep their old promise. V2 schedules must have a safe
  -- release time, validated by the trigger, and give the whole sitting.
  if v_schedule.lifecycle_version = 2 then
    v_deadline := v_now + make_interval(mins => v_schedule.duration_minutes);
  else
    v_deadline := least(v_now + make_interval(mins => v_schedule.duration_minutes), v_schedule.ends_at);
  end if;

  insert into public.exam_attempts (
    user_id, paper_id, schedule_id, course_id, mode, started_at, deadline_at,
    total_questions, total_marks
  ) values (
    v_user, v_paper, p_schedule_id, v_schedule.course_id, 'scheduled', v_now, v_deadline,
    v_count, v_count * v_schedule.positive_marks
  ) returning id into v_attempt;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (v_user, 'attempt.start', 'exam_attempt', v_attempt::text,
          jsonb_build_object('schedule_id', p_schedule_id, 'mode', 'scheduled'));

  return jsonb_build_object(
    'attempt_id', v_attempt,
    'deadline_at', v_deadline,
    'resumed', false,
    'status', 'in_progress'
  );
end;
$$;

revoke all on function public.jh_start_scheduled_attempt(uuid) from public;
revoke all on function public.jh_start_scheduled_attempt(uuid) from anon;
grant execute on function public.jh_start_scheduled_attempt(uuid) to authenticated, service_role;

revoke all on function public.jh_validate_lifecycle_window() from public, anon, authenticated, service_role;
