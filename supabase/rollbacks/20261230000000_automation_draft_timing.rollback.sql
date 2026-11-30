-- Rollback for 20261230000000_automation_draft_timing.sql
--
-- Restores the applier exactly as it was in 20261223000000_exam_automation.sql
-- (create_draft requires caller-supplied times and builds no composition), then
-- drops the three helpers. Exams already created by the fixed applier are NOT
-- deleted: they are real drafts an admin may have published. Delete them by hand
-- if they are unwanted.

begin;

-- ---------------------------------------------------------------------------
-- 1. Restore the previous applier.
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
begin
  if not public.jh_has_permission('exam.publish') then
    raise exception 'Sync requires exam.publish permission' using errcode = '42501';
  end if;

  if p_actions is null or jsonb_typeof(p_actions) <> 'array' then
    raise exception 'p_actions must be a JSON array' using errcode = '22023';
  end if;

  for v_action in select * from jsonb_array_elements(p_actions) loop
    v_kind := v_action->>'kind';

    select * into v_log from public.exam_sync_logs
     where id = nullif(v_action->>'logId','')::uuid
     for update;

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
             approved_by = case when v_kind = 'mark_synced' then p_actor else approved_by end,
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

    if nullif(v_action->>'scheduleId','') is not null then
      select * into v_schedule from public.exam_schedules
       where id = (v_action->>'scheduleId')::uuid for update;
    elsif v_log.schedule_id is not null then
      select * into v_schedule from public.exam_schedules
       where id = v_log.schedule_id for update;
    else
      v_schedule := null;
    end if;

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
          coalesce(v_action->'payload'->>'titleBn', 'স্বয়ংক্রিয় পরীক্ষা'),
          coalesce(v_action->'payload'->>'titleEn', v_action->'payload'->>'titleBn', 'Auto exam'),
          (v_action->'payload'->>'startsAt')::timestamptz,
          (v_action->'payload'->>'endsAt')::timestamptz,
          (v_action->'payload'->>'resultReleaseAt')::timestamptz,
          coalesce((v_action->'payload'->>'durationMinutes')::smallint, 60),
          coalesce((v_action->'payload'->>'questionCount')::smallint, 100),
          coalesce((v_action->'payload'->>'totalMarks')::numeric, 100),
          coalesce((v_action->'payload'->>'positiveMarks')::numeric, 1),
          coalesce((v_action->'payload'->>'negativeMarks')::numeric, 0.25),
          'draft',
          v_log.plan_id,
          v_log.routine_date,
          'synced',
          nullif(v_action->'payload'->>'ruleId','')::uuid,
          jsonb_build_object(
            'source', 'automation',
            'exam_date', v_log.routine_date,
            'pyq_count', coalesce((v_action->'payload'->>'pyqCount')::int, 0),
            'practice_count', coalesce((v_action->'payload'->>'practiceCount')::int, 0)
          ),
          p_actor
        )
        returning id into v_new_id;
        v_created := v_created + 1;
      exception when unique_violation then
        update public.exam_sync_logs
           set status = 'cancelled',
               detail_bn = 'এই সময়ে ইতিমধ্যে আরেকটি পরীক্ষা আছে — স্বয়ংক্রিয়ভাবে তৈরি করা হয়নি'
         where id = v_log.id;
        v_skipped := v_skipped + 1;
        continue;
      end;

      update public.exam_sync_logs
         set status = 'synced', schedule_id = v_new_id,
             detail_bn = 'ড্রাফট পরীক্ষা তৈরি হয়েছে', approved_by = p_actor, approved_at = now()
       where id = v_log.id;
      v_applied := v_applied + 1;
      continue;
    end if;

    if v_schedule is null then
      update public.exam_sync_logs
         set status = 'cancelled', detail_bn = 'সংলিষ্ট কোনো পরীক্ষা পাওয়া যায়নি'
       where id = v_log.id;
      v_skipped := v_skipped + 1;
      continue;
    end if;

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

    if v_kind = 'cancel_exam' then
      update public.exam_schedules
         set status = 'cancelled', cancelled_at = now(), sync_status = 'out_of_sync',
             updated_at = now()
       where id = v_schedule.id;
      update public.exam_sync_logs
         set status = 'synced', schedule_id = v_schedule.id,
             detail_bn = 'সংলিষ্ট পরীক্ষা বাতিল করা হয়েছে', approved_by = p_actor, approved_at = now()
       where id = v_log.id;
      v_cancelled := v_cancelled + 1;
      v_applied := v_applied + 1;
      continue;
    end if;

    update public.exam_sync_logs
       set status = 'failed', detail_bn = 'অজানা সিঙ্ক নির্দেশ: ' || coalesce(v_kind, '(null)')
     where id = v_log.id;
    v_skipped := v_skipped + 1;
  end loop;

  return jsonb_build_object(
    'applied', v_applied,
    'skipped', v_skipped,
    'created', v_created,
    'rescheduled', v_rescheduled,
    'cancelled', v_cancelled,
    'frozen', v_frozen
  );
end;
$$;

revoke all on function public.jh_apply_exam_sync(jsonb, uuid) from public, anon;
grant execute on function public.jh_apply_exam_sync(jsonb, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Drop the helpers this migration introduced.
-- ---------------------------------------------------------------------------
drop function if exists public.jh_routine_day_composition(uuid, uuid, date, integer);
drop function if exists public.jh_routine_day_timing(date, integer);
drop function if exists public.jh_bn_digits(text);

commit;
