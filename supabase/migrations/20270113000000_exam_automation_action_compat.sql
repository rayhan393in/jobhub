-- Restore the decision kinds emitted by the existing automation planner,
-- without rewriting any historical schedule or relaxing shortfall checks.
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

  if p_actor is not null and p_actor is distinct from auth.uid() then
    raise exception 'Actor must match the authenticated user' using errcode = '42501';
  end if;

  if p_actions is null or jsonb_typeof(p_actions) <> 'array' then
    raise exception 'p_actions must be a JSON array' using errcode = '22023';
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
    if v_log.status not in ('detected', 'pending_review', 'out_of_sync') then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    if v_kind in ('mark_synced', 'mark_pending', 'mark_out_of_sync', 'mark_frozen', 'mark_cancelled') then
      update public.exam_sync_logs
         set status = case v_kind
                        when 'mark_synced' then 'synced'
                        when 'mark_pending' then 'pending_review'
                        when 'mark_out_of_sync' then 'out_of_sync'
                        when 'mark_frozen' then 'frozen'
                        else 'cancelled'
                      end,
             detail_bn = coalesce(nullif(v_action->>'detail',''), detail_bn),
             details = coalesce(details, '{}'::jsonb) || coalesce(v_action->'payload', '{}'::jsonb),
             approved_by = case when v_kind = 'mark_synced' then auth.uid() else approved_by end,
             approved_at = case when v_kind = 'mark_synced' then now() else approved_at end
       where id = v_log.id;

      if v_log.schedule_id is not null then
        update public.exam_schedules
           set sync_status = case v_kind
                               when 'mark_synced' then 'synced'
                               when 'mark_pending' then 'pending_review'
                               when 'mark_out_of_sync' then 'out_of_sync'
                               when 'mark_frozen' then 'frozen'
                               else sync_status
                             end
         where id = v_log.schedule_id;
      end if;
      v_applied := v_applied + 1;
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
      if v_qcount = 0 and v_block_count = 0 then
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
          auth.uid()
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
             approved_by = auth.uid(), approved_at = now()
       where id = v_log.id;
      v_applied := v_applied + 1;
      continue;
    end if;

    select * into v_schedule from public.exam_schedules
     where id = coalesce(v_log.schedule_id, nullif(v_action->>'scheduleId','')::uuid, nullif(v_action->'payload'->>'scheduleId','')::uuid)
     for update;
    if not found then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    -- The planner may link a previously unlinked log by routine or plan/day.
    -- Re-check that relationship here, and reject conflicting client IDs;
    -- caller-supplied actions must never associate unrelated exams and logs.
    if v_schedule.course_id <> v_log.course_id
       or (nullif(v_action->>'scheduleId','') is not null and (v_action->>'scheduleId')::uuid <> v_schedule.id)
       or (nullif(v_action->'payload'->>'scheduleId','') is not null and (v_action->'payload'->>'scheduleId')::uuid <> v_schedule.id)
       or (v_log.schedule_id is null and not (
          (v_log.routine_id is not null and v_schedule.routine_id = v_log.routine_id)
          or (v_log.plan_id is not null and v_log.routine_date is not null
              and v_schedule.source_plan_id = v_log.plan_id and v_schedule.source_routine_day = v_log.routine_date)
       ) is true) then
      raise exception 'Schedule is not linked to this sync log' using errcode='22023';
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
             approved_by = auth.uid(), approved_at = now()
       where id = v_log.id;
      v_rescheduled := v_rescheduled + 1;
      v_applied := v_applied + 1;
      continue;
    end if;

    if v_kind in ('cancel', 'cancel_exam') then
      update public.exam_schedules
         set status = 'cancelled', cancelled_at = now(),
             config_version = v_schedule.config_version + 1,
             sync_status = 'synced', updated_at = now()
       where id = v_schedule.id;
      update public.exam_sync_logs
         set status = 'synced', schedule_id = v_schedule.id,
             detail_bn = 'রুটিন থেকে সরানোয় পরীক্ষাটি বাতিল হয়েছে',
             approved_by = auth.uid(), approved_at = now()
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


-- Explicit V2 timing helper: existing routine schedules continue to use the
-- legacy rule until the V2 lifecycle is fully implemented and enabled.
create or replace function public.jh_routine_day_timing_v2(p_date date, p_duration_minutes integer)
returns jsonb language plpgsql immutable set search_path=public,pg_temp as $$
declare
  v_start timestamptz;
  v_close timestamptz;
begin
  if p_date is null or p_duration_minutes is null or p_duration_minutes < 1 or p_duration_minutes > 300 then
    raise exception 'Invalid routine date or duration' using errcode='22023';
  end if;
  v_start := (p_date::text || 'T18:00:00+06:00')::timestamptz;
  v_close := (p_date::text || 'T21:30:00+06:00')::timestamptz;
  return jsonb_build_object('startsAt',v_start,'endsAt',v_close,
    'resultReleaseAt',v_close + make_interval(mins => p_duration_minutes),
    'durationMinutes',p_duration_minutes);
end;
$$;
revoke all on function public.jh_routine_day_timing_v2(date,integer) from public, anon;
grant execute on function public.jh_routine_day_timing_v2(date,integer) to authenticated, service_role;
