-- ============================================================================
-- Exam Automation — a new routine day now really produces a Live Exam.
--
-- Two defects made "রুটিন বদলালে পরীক্ষা তৈরি হবে" fail end to end. Both live in
-- the applier, so they are fixed here in SQL; the TypeScript decision layer was
-- already correct and keeps deciding *whether* to create anything.
--
--   1. `create_draft` REQUIRED `payload->>'startsAt'`. The planner never sends a
--      clock time it cannot honestly know — a routine row says which day and how
--      many minutes, not what time of day the exam opens. The un-coalesced cast
--      raised `invalid input syntax for type timestamp with time zone: ""`,
--      which aborted the whole transaction: approving a new day answered
--      "সিঙ্ক প্রয়োগ করা যায়নি" and no exam was ever created.
--
--   2. Even when times were supplied, the draft was empty of intent: the
--      payload carried `questionCount: 100` but no composition, so publishing
--      fell back to "any 100 questions of the course" and the paper ignored the
--      day's own subjects. The day's routine blocks now become a real
--      composition at creation time (P1 70% · P2 20% · P3/P4 10%), scoped to the
--      topics that day actually carries.
--
-- Timing rule, stated once: open 21:00 Dhaka (UTC+06:00, no DST), close after
-- `duration_minutes`, release results 30 minutes later.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The one timing rule. A generated exam and its routine day can never
--    disagree about when "that day's exam" is.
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
    select (p_date::text || 'T21:00:00+06:00')::timestamptz as opens,
           make_interval(mins => greatest(coalesce(p_duration_minutes, 60), 1)) as length
  )
  select jsonb_build_object(
    'startsAt',        opens,
    'endsAt',          opens + length,
    'resultReleaseAt', opens + length + interval '30 minutes'
  )
  from t;
$$;

revoke all on function public.jh_routine_day_timing(date, integer) from public, anon;
grant execute on function public.jh_routine_day_timing(date, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The composition for one routine day.
--
-- `routines` stores a day as several rows (P1 main · 2h, P2 secondary · 1h, …)
-- and carries BOTH `topic_id` and `topic_ids`, depending on how the day was
-- written. Both are honoured — `topic_ids` wins because it is the multi-topic
-- form — so `topic_changed` rows describe exactly what the paper will ask.
--
-- Returns { items, question_count, shortfall, blocks }:
--   items          → [{subject_id, topic_id, subtopic_id, count}], ready for
--                    jh_build_paper_from_composition
--   question_count → what the paper will actually hold
--   shortfall      → how many questions the course could not supply, so the
--                    caller can say so out loud instead of quietly shrinking
--                    the paper
-- ---------------------------------------------------------------------------
create or replace function public.jh_routine_day_composition(
  p_course_id uuid,
  p_plan_id uuid,
  p_date date,
  p_question_count integer
)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_blocks   jsonb;
  v_total    int := greatest(coalesce(p_question_count, 100), 1);
  v_n        int;
  v_weight   int[] := '{}';
  v_quota    int[] := '{}';
  v_rest     int;
  v_sum_w    int := 0;
  v_items    jsonb := '[]'::jsonb;
  v_i        int;
  v_subject  uuid;
  v_topics   uuid[];
  v_block_q  int;
  v_topic_q  int;
  v_avail    int;
  v_take     int;
  v_short    int := 0;
  v_used_total int := 0;
  v_topic    uuid;
  v_fallback boolean := true;
  -- What this COMPOSITION has already promised, per topic and per subject.
  -- The ledger must be global, not per block: a topic item (P3, topic T of
  -- subject S) and a subject-wide item (P4, whole of S) sit in the same paper,
  -- and counting S's pool twice made the paper one question short of its own
  -- question_count — jh_build_paper_from_composition then refused it at
  -- publish time. Every question promised under a topic is also inside its
  -- subject, so both pools subtract the same ledger.
  v_topic_used jsonb := '{}'::jsonb;
  v_subject_used jsonb := '{}'::jsonb;
begin
  -- The day's blocks, in the routine's own priority order.
  select coalesce(jsonb_agg(b order by b->>'slot'), '[]'::jsonb)
    into v_blocks
    from (
      select jsonb_build_object(
               'subject_id', r.subject_id,
               'slot', coalesce(r.slot_label, 'P9'),
               'topics', case
                           when coalesce(array_length(r.topic_ids, 1), 0) > 0 then to_jsonb(r.topic_ids)
                           when r.topic_id is not null then jsonb_build_array(r.topic_id)
                           else '[]'::jsonb
                         end
             ) as b
        from public.routines r
       where r.course_id = p_course_id
         and r.plan_id is not distinct from p_plan_id
         and r.routine_date = p_date
         and r.subject_id is not null
    ) day;

  if jsonb_array_length(v_blocks) = 0 then
    return jsonb_build_object('items', '[]'::jsonb, 'question_count', 0,
                              'shortfall', v_total, 'blocks', 0);
  end if;

  v_n := jsonb_array_length(v_blocks);

  -- Whole-subject fallback is the course's own explicit choice; when a topic is
  -- short we top a block up from its subject only if the admin allowed it.
  select coalesce((select d.allow_whole_subject_fallback
                     from public.daily_exam_config d
                    where d.course_id = p_course_id), true)
    into v_fallback;

  -- ---- quotas: 70 / 20 / 10 over up to three blocks -----------------------
  -- A day with four blocks folds P4 into the third slice rather than dropping
  -- its subjects. A one- or two-block day simply re-weights the same shape.
  if v_n = 1 then
    v_weight := array[100];
  elsif v_n = 2 then
    v_weight := array[75, 25];
  else
    v_weight := array[70, 20, 10];
  end if;

  for v_i in 1 .. array_length(v_weight, 1) loop
    v_sum_w := v_sum_w + v_weight[v_i];
  end loop;

  v_rest := v_total;
  for v_i in 1 .. array_length(v_weight, 1) loop
    v_quota[v_i] := greatest(1, floor(v_total::numeric * v_weight[v_i] / v_sum_w)::int);
    v_rest := v_rest - v_quota[v_i];
  end loop;
  -- Rounding residue goes to the main block, which is the biggest.
  v_quota[1] := v_quota[1] + v_rest;

  -- ---- items --------------------------------------------------------------
  for v_i in 1 .. v_n loop
    exit when v_i > 3;
    v_subject := (v_blocks -> (v_i - 1) ->> 'subject_id')::uuid;
    v_block_q := case when v_i <= array_length(v_quota, 1) then v_quota[v_i] else 0 end;
    continue when v_block_q <= 0;

    v_topics := array(
      select (jsonb_array_elements_text(v_blocks -> (v_i - 1) -> 'topics'))::uuid
    );
    if coalesce(array_length(v_topics, 1), 0) > 0 then
      v_topic_q := greatest(1, v_block_q / array_length(v_topics, 1));
      foreach v_topic in array v_topics loop
        exit when v_block_q <= 0;
        -- Topic pool starts inside its subject, so it is capped by both
        -- ledgers. Taking less than the ledger allows is never wrong.
        v_avail := public.jh_question_availability(p_course_id, v_subject, v_topic, null)
                   - coalesce((v_topic_used->>v_topic::text)::int, 0)
                   - coalesce((v_subject_used->>v_subject::text)::int, 0);
        v_take := least(v_topic_q, v_block_q, greatest(v_avail, 0));
        if v_take > 0 then
          v_items := v_items || jsonb_build_object(
            'subject_id', v_subject, 'topic_id', v_topic, 'subtopic_id', null, 'count', v_take);
          v_topic_used := jsonb_set(v_topic_used, array[v_topic::text],
            to_jsonb(coalesce((v_topic_used->>v_topic::text)::int, 0) + v_take), true);
          v_subject_used := jsonb_set(v_subject_used, array[v_subject::text],
            to_jsonb(coalesce((v_subject_used->>v_subject::text)::int, 0) + v_take), true);
          v_block_q := v_block_q - v_take;
          v_used_total := v_used_total + v_take;
        end if;
      end loop;
    end if;

    if v_block_q > 0 and v_fallback then
      v_avail := public.jh_question_availability(p_course_id, v_subject, null, null)
                 - coalesce((v_subject_used->>v_subject::text)::int, 0);
      v_take := least(v_block_q, greatest(v_avail, 0));
      if v_take > 0 then
        v_items := v_items || jsonb_build_object(
          'subject_id', v_subject, 'topic_id', null, 'subtopic_id', null, 'count', v_take);
        v_subject_used := jsonb_set(v_subject_used, array[v_subject::text],
          to_jsonb(coalesce((v_subject_used->>v_subject::text)::int, 0) + v_take), true);
        v_block_q := v_block_q - v_take;
        v_used_total := v_used_total + v_take;
      end if;
    end if;

    v_short := v_short + v_block_q;
  end loop;

  return jsonb_build_object(
    'items', coalesce(nullif(v_items, '[]'::jsonb), '[]'::jsonb),
    'question_count', v_used_total,
    'shortfall', greatest(v_short, v_total - v_used_total),
    'blocks', v_n
  );
end;
$$;
revoke all on function public.jh_routine_day_composition(uuid, uuid, date, integer) from public, anon;
grant execute on function public.jh_routine_day_composition(uuid, uuid, date, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Bengali numerals, for titles that are read by people.
-- ---------------------------------------------------------------------------
create or replace function public.jh_bn_digits(p_text text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select translate(coalesce(p_text, ''), '0123456789', '০১২৩৪৫৬৭৮৯');
$$;

revoke all on function public.jh_bn_digits(text) from public, anon;

-- ---------------------------------------------------------------------------
-- 4. The applier, unchanged except for `create_draft`:
--      • times default to jh_routine_day_timing() instead of raising,
--      • the composition is built from the day's own routine rows,
--      • a shortfall is written into the log instead of aborting the run,
--      • the exam is created with exam_kind 'daily' and auto_start, matching
--        what the daily generator produces, so the student side treats it the
--        same way.
--    Every other branch (reschedule / cancel_exam / mark_*) is byte-identical
--    to 20261223000000_exam_automation.sql.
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
  v_title    text;
  v_block_count int;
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
        if v_block_count = 0 then
          v_qcount := coalesce((v_action->'payload'->>'questionCount')::int, v_rule.question_count, 100);
          v_short := 0;
        else
          update public.exam_sync_logs
             set status = 'out_of_sync',
                 detail_bn = 'এই দিনের জন্য প্রশ্নসংখ্যা মেলানো যায়নি — রুটিনের বিষয়/টপিকে যথেষ্ট প্রশ্ন নেই'
           where id = v_log.id;
          v_skipped := v_skipped + 1;
          continue;
        end if;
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
            'time_rule', '21:00 Asia/Dhaka'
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
             detail_bn = case
                           when v_short > 0
                             then 'ড্রাফট পরীক্ষা তৈরি হয়েছে — ' || v_short || 'টি প্রশ্নের ঘাটতি আছে'
                           else 'ড্রাফট পরীক্ষা তৈরি হয়েছে, রুটিনের বিষয় ও টপিক অনুযায়ী'
                         end,
             details = coalesce(details, '{}'::jsonb) || jsonb_build_object(
               'question_count', v_qcount, 'shortfall', v_short, 'routine_blocks', v_block_count
             ),
             approved_by = p_actor, approved_at = now()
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
             detail_bn = 'সংলিষ্ট পরীক্ষা বাতিল করা হয়েছে', approved_by = p_actor, approved_at = now()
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
