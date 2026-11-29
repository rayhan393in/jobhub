-- ============================================================================
-- Exam Automation — routine changes are DETECTED in the database and APPLIED
-- atomically, so a routine edit can never silently diverge from its exams.
--
-- Design (see docs/exam-management-plan.md §3):
--
--   1. A trigger on `routines` records every exam-relevant change as a
--      'detected' row in exam_sync_logs. It records ONLY — it never touches an
--      exam. That matters: a routine import can touch 400 rows, and a trigger
--      that mutates exams would be both slow and impossible to review.
--
--   2. The decision ("shift this exam", "wait for approval", "freeze") is made
--      in TypeScript (`src/lib/exams/automation.ts`) where it is pure and
--      unit-tested, not in plpgsql where it would be untestable.
--
--   3. `jh_apply_exam_sync()` applies the decided actions in ONE transaction.
--      It refuses to act on a frozen exam, and it is idempotent: an action whose
--      log row is already terminal is skipped, so a retried request cannot
--      double-apply.
--
-- The freeze trigger from 20261222000000 remains the last line of defence. This
-- function pre-checks the same conditions only to produce a readable reason.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. One extra sync-log state: 'detected' = recorded, not yet decided.
-- ---------------------------------------------------------------------------
alter table public.exam_sync_logs drop constraint if exists exam_sync_logs_status_check;
alter table public.exam_sync_logs add constraint exam_sync_logs_status_check
  check (status in ('detected', 'synced', 'pending_review', 'out_of_sync', 'frozen', 'failed', 'cancelled'));

create index if not exists exam_sync_logs_pending_idx
  on public.exam_sync_logs (course_id, status, created_at)
  where status in ('detected', 'pending_review');

-- ---------------------------------------------------------------------------
-- 2. Is an exam frozen? Mirrors jh_guard_exam_freeze() so the automation can
--    explain itself without provoking an exception.
-- ---------------------------------------------------------------------------
create or replace function public.jh_exam_is_frozen(p_schedule_id uuid)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce((
    select case
      when exists (
        select 1 from public.exam_attempts a
        where a.schedule_id = e.id and a.status <> 'in_progress'
      ) then true
      when e.status in ('completed', 'cancelled', 'archived') then true
      when e.status = 'published' and now() >= e.starts_at then true
      else false
    end
    from public.exam_schedules e where e.id = p_schedule_id
  ), false);
$$;

revoke all on function public.jh_exam_is_frozen(uuid) from public, anon;
grant execute on function public.jh_exam_is_frozen(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Detection trigger on routines
-- ---------------------------------------------------------------------------
create or replace function public.jh_log_routine_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row     public.routines;
  v_change  text;
  v_rule    boolean;
  v_linked  boolean;
  v_has_pending boolean;
begin
  if tg_op = 'DELETE' then
    v_row := old;
    v_change := 'day_deleted';
  elsif tg_op = 'INSERT' then
    v_row := new;
    v_change := 'day_created';
  else
    v_row := new;
    if new.routine_date is distinct from old.routine_date then
      v_change := 'date_changed';
    elsif new.subject_id is distinct from old.subject_id
       or new.topic_id   is distinct from old.topic_id
       or new.subtopic_id is distinct from old.subtopic_id then
      v_change := 'topic_changed';
    else
      -- A status or note edit changes nothing an exam is built from.
      return null;
    end if;
  end if;

  -- Only courses that either have an automation rule or already have an exam
  -- touching this routine day are worth logging. Everything else would be noise.
  select exists (
    select 1 from public.exam_generation_rules r
    where r.course_id = v_row.course_id
      and r.is_enabled
      and (r.plan_id is null or r.plan_id is not distinct from v_row.plan_id)
  ) into v_rule;

  select exists (
    select 1 from public.exam_schedules e
    where e.course_id = v_row.course_id
      and (e.routine_id = v_row.id
           or (e.source_plan_id is not distinct from v_row.plan_id
               and e.source_routine_day = v_row.routine_date))
  ) into v_linked;

  if not (coalesce(v_rule, false) or coalesce(v_linked, false)) then
    return null;
  end if;

  -- One pending detection per (routine, change) at a time. A bulk import of 90
  -- days still produces 90 rows — one per day, which is what an admin needs to
  -- review — but a re-save of the same row does not pile up.
  -- Dedupe on the ROUTINES ROW, not on its date: after a date change the new
  -- date is already stored, so matching on it would let a second edit of the
  -- same row through as if it were new.
  select exists (
    select 1 from public.exam_sync_logs l
    where l.status = 'detected'
      and l.change_type = v_change
      and l.routine_id = v_row.id
  ) into v_has_pending;
  if coalesce(v_has_pending, false) then
    return null;
  end if;

  insert into public.exam_sync_logs (
    course_id, plan_id, routine_id, routine_date, change_type, status, detail_bn, details
  ) values (
    v_row.course_id,
    v_row.plan_id,
    case when tg_op = 'DELETE' then null else v_row.id end,
    v_row.routine_date,
    v_change,
    'detected',
    case v_change
      when 'day_created'   then 'নতুন রুটিন দিন যোগ হয়েছে'
      when 'day_deleted'   then 'রুটিন দিন মুছে ফেলা হয়েছে'
      when 'date_changed'  then 'রুটিন দিনের তারিখ বদলেছে'
      else 'রুটিনের বিষয়/টপিক বদলেছে'
    end,
    jsonb_build_object(
      'subject_id', v_row.subject_id,
      'topic_id', v_row.topic_id,
      'plan_id', v_row.plan_id,
      'window', v_row.slot_label,
      'minutes', v_row.minutes,
      'tg_op', tg_op,
      -- The applier needs to know how far the day moved, and by the time the
      -- trigger runs the new date is already stored. Keep the old one here.
      'previous_date', case when tg_op = 'UPDATE' then old.routine_date::text else null end,
      'previous_topic_id', case when tg_op = 'UPDATE' then old.topic_id else null end
    )
  );

  return null;
end;
$$;

revoke all on function public.jh_log_routine_change() from public, anon;

drop trigger if exists jh_log_routine_change_trg on public.routines;
create trigger jh_log_routine_change_trg
  after insert or update or delete on public.routines
  for each row execute function public.jh_log_routine_change();

-- Archiving a plan flags everything linked to it.
create or replace function public.jh_log_plan_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status is not distinct from old.status then
    return null;
  end if;
  if new.status not in ('archived', 'draft') then
    return null;
  end if;
  if not exists (
    select 1 from public.exam_schedules e
    where e.source_plan_id = new.id
      and e.status in ('draft', 'published')
      and not public.jh_exam_is_frozen(e.id)
  ) then
    return null;
  end if;
  if exists (
    select 1 from public.exam_sync_logs l
    where l.status = 'detected' and l.change_type = 'plan_archived' and l.plan_id = new.id
  ) then
    return null;
  end if;

  insert into public.exam_sync_logs (course_id, plan_id, change_type, status, detail_bn, details)
  values (
    new.course_id, new.id, 'plan_archived', 'detected',
    case when new.status = 'archived' then 'রুটিন প্ল্যান আর্কাইভ করা হয়েছে' else 'প্রকাশিত প্ল্যান ড্রাফটে ফেরানো হয়েছে' end,
    jsonb_build_object('plan_status', new.status)
  );
  return null;
end;
$$;

revoke all on function public.jh_log_plan_change() from public, anon;

drop trigger if exists jh_log_plan_change_trg on public.routine_plans;
create trigger jh_log_plan_change_trg
  after update of status on public.routine_plans
  for each row execute function public.jh_log_plan_change();

-- ---------------------------------------------------------------------------
-- 4. The applier — one transaction, idempotent, freeze-aware
--
-- p_actions is an array decided by the TypeScript planner:
--   { logId, kind, scheduleId?, detail?, startsAt?, payload? }
-- kind ∈ reschedule | create_draft | cancel_exam | mark_synced |
--        mark_pending | mark_out_of_sync | mark_frozen | mark_cancelled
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
  -- SECURITY DEFINER bypasses RLS, so the permission check has to live here.
  -- Granting EXECUTE to `authenticated` is not enough: students are authenticated.
  if not public.jh_has_permission('exam.publish') then
    raise exception 'Sync requires exam.publish permission' using errcode = '42501';
  end if;

  if p_actions is null or jsonb_typeof(p_actions) <> 'array' then
    raise exception 'p_actions must be a JSON array' using errcode = '22023';
  end if;

  for v_action in select * from jsonb_array_elements(p_actions) loop
    v_kind := v_action->>'kind';

    -- Lock the log row: two concurrent sync runs cannot both apply it.
    select * into v_log from public.exam_sync_logs
     where id = nullif(v_action->>'logId','')::uuid
     for update;

    if not found then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- Already decided? Then this is a retry and must be a no-op.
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

    -- Everything below touches an exam.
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
      -- Generation is idempotent on (plan, routine day): if an exam already
      -- covers this day, this is a retry, not a new exam.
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
             detail_bn = 'ড্রাফট পরীক্ষা তৈরি হয়েছে', approved_by = p_actor, approved_at = now()
       where id = v_log.id;
      v_applied := v_applied + 1;
      continue;
    end if;

    if v_schedule is null then
      update public.exam_sync_logs
         set status = 'cancelled', detail_bn = 'সংশ্লিষ্ট কোনো পরীক্ষা পাওয়া যায়নি'
       where id = v_log.id;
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

    if v_kind = 'cancel_exam' then
      update public.exam_schedules
         set status = 'cancelled', cancelled_at = now(), sync_status = 'out_of_sync',
             updated_at = now()
       where id = v_schedule.id;
      update public.exam_sync_logs
         set status = 'synced', schedule_id = v_schedule.id,
             detail_bn = 'সংশ্লিষ্ট পরীক্ষা বাতিল করা হয়েছে', approved_by = p_actor, approved_at = now()
       where id = v_log.id;
      v_cancelled := v_cancelled + 1;
      v_applied := v_applied + 1;
      continue;
    end if;

    -- Unknown kind: never silently drop it.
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
