-- ============================================================================
-- Live exams — a 17:00–21:30 (Asia/Dhaka) entry window.
--
-- Until now every routine day opened at 21:00 and closed after the exam length,
-- so a 60-minute exam was over at 22:00. The operator wants a wider evening
-- window instead: the exam OPENS at 17:00 and the entry window CLOSES at 21:30,
-- while a candidate who walks in still gets the full 60 minutes — or whatever
-- is left of the window, whichever ends first. That last part is not new: the
-- start-attempt path has always used
--   deadline = least(now() + duration_minutes, ends_at)
-- so all this migration has to change is the window itself.
--
-- Three things move together, otherwise generated exams come out inconsistent:
--
--   1. `jh_routine_day_timing()` — the single place that decides when "that
--      day's exam" is. 21:00 + length becomes 17:00 → 21:30.
--   2. The `duration_minutes between 1 and 240` checks. The window is 270
--      minutes, and an operator may legitimately want a longer sitting inside
--      it; 240 would refuse to even store that. Raised to 300.
--   3. The 90 published routine exams that already exist, plus the
--      `time_rule` note they carry in `settings`.
--
-- Result release is unchanged in spirit: 30 minutes after the window closes
-- (22:00 Dhaka, i.e. 16:00 UTC).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The one timing rule.
--
--    `endsAt` is the ENTRY WINDOW close, not "start + length" — the applier
--    stores it as `exam_schedules.ends_at` and the start-attempt path clamps a
--    candidate's deadline against it. `durationMinutes` is what one candidate
--    gets on their own clock, so the two can no longer be confused by callers
--    that only read the returned JSON.
-- ---------------------------------------------------------------------------
create or replace function public.jh_routine_day_timing(
  p_date date,
  p_duration_minutes integer
)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $$
  with t as (
    select (p_date::text || 'T17:00:00+06:00')::timestamptz as opens,
           (p_date::text || 'T21:30:00+06:00')::timestamptz as closes,
           greatest(coalesce(p_duration_minutes, 60), 1) as length
  )
  select jsonb_build_object(
    'startsAt',        opens,
    'endsAt',          closes,
    'resultReleaseAt', closes + interval '30 minutes',
    'durationMinutes', length
  )
  from t;
$$;

revoke all on function public.jh_routine_day_timing(date, integer) from public, anon;
grant execute on function public.jh_routine_day_timing(date, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. A longer sitting must be storable. Only the upper bound moves.
-- ---------------------------------------------------------------------------
alter table public.exam_schedules drop constraint if exists exam_schedules_duration_minutes_check;
alter table public.exam_schedules add constraint exam_schedules_duration_minutes_check
  check (duration_minutes between 1 and 300);

alter table public.exam_templates drop constraint if exists exam_templates_duration_minutes_check;
alter table public.exam_templates add constraint exam_templates_duration_minutes_check
  check (duration_minutes between 1 and 300);

alter table public.exam_generation_rules drop constraint if exists exam_generation_rules_duration_minutes_check;
alter table public.exam_generation_rules add constraint exam_generation_rules_duration_minutes_check
  check (duration_minutes between 1 and 300);

-- ---------------------------------------------------------------------------
-- 3. New exams created by the automation say so in their settings note.
--
--    The body of the applier is copied verbatim from
--    20261230000000_automation_draft_timing.sql with only the `time_rule`
--    string changed; regenerating it from a function definition instead would
--    make the next diff unreadable.
-- ---------------------------------------------------------------------------
create or replace function public.jh_apply_exam_sync(p_actions jsonb, p_actor uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_action   jsonb;
  v_log      public.exam_sync_logs;
  v_schedule public.exam_schedules;
  v_kind     text;
  v_applied  int := 0;
  v_skipped  int := 0;
  v_created  int := 0;
  v_rescheduled int := 0;
  v_cancelled int := 0;
  v_frozen   int := 0;
  v_new_id   uuid;
  v_delta    interval;
  v_ends     timestamptz;
  v_release  timestamptz;
  v_rule     public.exam_generation_rules;
  v_timing   jsonb;
  v_comp     jsonb;
  v_items    jsonb;
  v_qcount   int;
  v_short    int;
  v_block_count int;
  v_title    text;
begin
  if not public.jh_has_permission('exam.publish') then
    raise exception 'Sync requires exam.publish permission' using errcode = '42501';
  end if;

  if p_actions is null or jsonb_typeof(p_actions) <> 'array' then
    raise exception 'p_actions must be a jsonb array' using errcode = '22023';
  end if;

  for v_action in select * from jsonb_array_elements(p_actions)
  loop
    v_kind := v_action->>'kind';

    select * into v_log from public.exam_sync_logs
     where id = (v_action->>'logId')::uuid for update;
    if not found then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    if v_log.status not in ('detected', 'pending_review') then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- A schedule that already exists for this routine day wins: the automation
    -- never creates a second exam for the same day.
    if v_kind = 'create_draft' then
      if exists (
        select 1 from public.exam_schedules e
        where e.course_id = v_log.course_id
          and e.source_plan_id is not distinct from v_log.plan_id
          and e.source_routine_day = v_log.routine_date
          and e.status <> 'archived'
      ) then
        v_skipped := v_skipped + 1;
        continue;
      end if;

      v_rule := null;
      if nullif(v_action->'payload'->>'ruleId','') is not null then
        select * into v_rule from public.exam_generation_rules
         where id = (v_action->'payload'->>'ruleId')::uuid;
      end if;

      -- Times: the routine knows the day, the rule knows the length. Anything
      -- the caller did provide wins, but a missing time is no longer fatal.
      v_timing := public.jh_routine_day_timing(
        coalesce(v_log.routine_date, current_date),
        coalesce((v_action->'payload'->>'durationMinutes')::int,
                 v_rule.duration_minutes,
                 60)
      );

      -- Composition from the day's own routine rows.
      v_comp := public.jh_routine_day_composition(
        v_log.course_id,
        v_log.plan_id,
        coalesce(v_log.routine_date, current_date),
        coalesce((v_action->'payload'->>'questionCount')::int, v_rule.question_count, 100)
      );
      v_items  := coalesce(v_comp->'items', '[]'::jsonb);
      v_qcount := coalesce((v_comp->>'question_count')::int, 0);
      v_short  := coalesce((v_comp->>'shortfall')::int, 0);
      v_block_count := coalesce((v_comp->>'blocks')::int, 0);

      -- A routine day with no subject rows at all cannot scope a paper. Rather
      -- than create an exam that pretends to know, fall back to whole-course
      -- scope — the same behaviour the daily generator has — and say so in the
      -- log. A day that DID name subjects but could not fill them is a different
      -- case: it must not silently become a course-wide paper.
      if v_qcount = 0 then
        v_qcount := coalesce((v_action->'payload'->>'questionCount')::int,
                             v_rule.question_count, 100);
        v_items := jsonb_build_array(jsonb_build_object(
          'subject_id', null, 'topic_id', null, 'subtopic_id', null, 'count', v_qcount
        ));
      elsif v_short > 0 then
        update public.exam_sync_logs
           set status = 'out_of_sync',
               detail_bn = 'এই দিনের জন্য প্রশ্নসংখ্যা মেলানো যায়নি — রুটিনের বিষয়/টপিকে যথেষ্ট প্রশ্ন নেই'
         where id = v_log.id;
        v_skipped := v_skipped + 1;
        continue;
      end if;

      v_title := coalesce(
        nullif(v_action->'payload'->>'titleBn',''),
        'রুটিন পরীক্ষা — ' || public.jh_bn_digits(to_char(v_log.routine_date, 'DD/MM/YYYY'))
      );

      begin
        insert into public.exam_schedules (
          course_id, kind, exam_kind, title_bn, title_en, starts_at, ends_at, result_release_at,
          duration_minutes, question_count, total_marks, positive_marks, negative_marks,
          status, source_plan_id, source_routine_day, sync_status, generated_by_rule_id,
          settings, created_by
        ) values (
          v_log.course_id,
          coalesce(v_action->'payload'->>'kind', 'daily_live'),
          coalesce(v_action->'payload'->>'examKind', 'daily'),
          v_title,
          coalesce(nullif(v_action->'payload'->>'titleEn',''), v_title),
          coalesce((v_action->'payload'->>'startsAt')::timestamptz, (v_timing->>'startsAt')::timestamptz),
          coalesce((v_action->'payload'->>'endsAt')::timestamptz, (v_timing->>'endsAt')::timestamptz),
          coalesce((v_action->'payload'->>'resultReleaseAt')::timestamptz, (v_timing->>'resultReleaseAt')::timestamptz),
          coalesce((v_action->'payload'->>'durationMinutes')::smallint, v_rule.duration_minutes, 60),
          v_qcount,
          v_qcount,
          coalesce((v_action->'payload'->>'positiveMarks')::numeric, 1),
          coalesce((v_action->'payload'->>'negativeMarks')::numeric,
                   (select d.negative_marks from public.daily_exam_config d where d.course_id = v_log.course_id),
                   0.25),
          'draft',
          v_log.plan_id,
          v_log.routine_date,
          'synced',
          v_rule.id,
          jsonb_build_object(
            'source', 'automation',
            'exam_date', v_log.routine_date,
            'composition', jsonb_build_object('items', v_items),
            'auto_start', true,
            'pyq_count', coalesce((v_action->'payload'->>'pyqCount')::int, v_rule.pyq_count, 0),
            'practice_count', coalesce((v_action->'payload'->>'practiceCount')::int, v_rule.practice_count, 0),
            'routine_blocks', v_block_count,
            'shortfall', v_short,
            'time_rule', '17:00–21:30 Asia/Dhaka'
          ),
          p_actor
        )
        returning id into v_new_id;
        v_created := v_created + 1;
      exception when unique_violation then
        -- The same course already has a live exam in that slot. Not an error
        -- for the automation: record it and move on.
        update public.exam_sync_logs
           set status = 'cancelled',
               detail_bn = 'এই সময়ে ইতিমধ্যে আরেকটি পরীক্ষা আছে — স্বয়ংক্রিয়ভাবে তৈরি করা হয়নি'
         where id = v_log.id;
        v_skipped := v_skipped + 1;
        continue;
      end;

      update public.exam_sync_logs
         set status = 'synced', schedule_id = v_new_id,
             detail_bn = 'রুটিন দিনের জন্য খসড়া পরীক্ষা তৈরি হয়েছে',
             approved_by = p_actor, approved_at = now()
       where id = v_log.id;
      v_applied := v_applied + 1;
      continue;
    end if;

    select * into v_schedule from public.exam_schedules
     where id = coalesce(v_log.schedule_id, (v_action->'payload'->>'scheduleId')::uuid)
     for update;
    if not found then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- From here the exam must not be frozen. The trigger would refuse anyway;
    -- checking first turns an exception into a reviewable log row.
    if public.jh_exam_is_frozen(v_schedule.id) then
      update public.exam_sync_logs
         set status = 'frozen', schedule_id = v_schedule.id,
             detail_bn = 'পরীক্ষা শুরু/শেষ হয়েছে বা শিক্ষার্থীর উত্তর আছে — কিছু বদলানো হয়নি'
       where id = v_log.id;
      update public.exam_schedules set sync_status = 'frozen' where id = v_schedule.id;
      v_frozen := v_frozen + 1;
      continue;
    end if;

    if v_kind = 'reschedule' then
      v_delta := coalesce((v_action->'payload'->>'deltaDays')::numeric, 0) * interval '1 day';
      v_ends := v_schedule.ends_at + v_delta;
      v_release := v_schedule.result_release_at + v_delta;
      update public.exam_schedules
         set starts_at = v_schedule.starts_at + v_delta,
             ends_at = v_ends,
             result_release_at = v_release,
             config_version = v_schedule.config_version + 1,
             sync_status = 'synced',
             updated_at = now()
       where id = v_schedule.id;
      update public.exam_sync_logs
         set status = 'synced', schedule_id = v_schedule.id,
             previous_version = v_schedule.config_version,
             new_version = v_schedule.config_version + 1,
             detail_bn = 'পরীক্ষার সময় রুটিনের সাথে সিঙ্ক হয়েছে',
             details = coalesce(details, '{}'::jsonb) || jsonb_build_object('delta_days', (v_action->'payload'->>'deltaDays')::numeric),
             approved_by = p_actor, approved_at = now()
       where id = v_log.id;
      v_rescheduled := v_rescheduled + 1;
      v_applied := v_applied + 1;
      continue;
    end if;

    if v_kind = 'cancel' then
      update public.exam_schedules
         set status = 'cancelled', cancelled_at = now(),
             config_version = v_schedule.config_version + 1,
             sync_status = 'synced', updated_at = now()
       where id = v_schedule.id;
      update public.exam_sync_logs
         set status = 'synced', schedule_id = v_schedule.id,
             detail_bn = 'রুটিন থেকে সরানোয় পরীক্ষাটি বাতিল হয়েছে',
             approved_by = p_actor, approved_at = now()
       where id = v_log.id;
      v_cancelled := v_cancelled + 1;
      v_applied := v_applied + 1;
      continue;
    end if;

    v_skipped := v_skipped + 1;
  end loop;

  return jsonb_build_object(
    'applied', v_applied,
    'created', v_created,
    'rescheduled', v_rescheduled,
    'cancelled', v_cancelled,
    'frozen', v_frozen,
    'skipped', v_skipped
  );
end;
$$;

revoke all on function public.jh_apply_exam_sync(jsonb, uuid) from public, anon;
grant execute on function public.jh_apply_exam_sync(jsonb, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The exams that already exist.
--
--    Only the window moves; `duration_minutes` stays 60 so a candidate still
--    gets an hour, and the result lands 30 minutes after the window closes.
--    Future exams only — a published exam that has already started is frozen
--    by the trigger and is deliberately left alone.
-- ---------------------------------------------------------------------------
update public.exam_schedules s
   set starts_at = ((s.starts_at at time zone 'Asia/Dhaka')::date::text || 'T17:00:00+06:00')::timestamptz,
       ends_at   = ((s.starts_at at time zone 'Asia/Dhaka')::date::text || 'T21:30:00+06:00')::timestamptz,
       result_release_at = ((s.starts_at at time zone 'Asia/Dhaka')::date::text || 'T22:00:00+06:00')::timestamptz,
       settings = jsonb_set(coalesce(s.settings, '{}'::jsonb), '{time_rule}', '"17:00–21:30 Asia/Dhaka"'::jsonb, true),
       config_version = s.config_version + 1,
       updated_at = now()
 where s.settings->>'source' = 'automation'
   and s.status = 'published'
   and s.starts_at > now();

-- ---------------------------------------------------------------------------
-- 5. Admin defaults follow the new window, so a hand-made daily exam does not
--    land at the old 21:00.
-- ---------------------------------------------------------------------------
alter table public.exam_templates alter column default_start_time set default '17:00';
alter table public.exam_generation_rules alter column duration_minutes set default 60;

update public.exam_templates
   set default_start_time = '17:00'
 where default_start_time = '21:00';
