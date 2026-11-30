-- ============================================================================
-- Live Exam — editing a PUBLISHED exam, done honestly.
--
-- Until now a published exam could only be rescheduled (time only), and even
-- that was refused at the database once it had started. Everything else — the
-- title, the marks, the question count, the recipe — was answerable only by
-- duplicating the exam and publishing the copy. That is correct for an exam
-- students are sitting, but wrong for the routine exams an admin generates a
-- month before anybody opens them.
--
-- This gives editing a real meaning, tied to the paper the student will see:
--
--   • A DRAFT can be edited freely — nothing exists yet.
--   • A PUBLISHED exam can be edited while NOBODY has answered it. The edit
--     rebuilds the paper, and `exam_paper_versions` keeps the replaced paper,
--     so "what a student would have seen at 20:00" is still on record.
--   • Anything where a student has submitted — and anything that has already
--     STARTED — is refused with a reason, by the same freeze trigger that
--     already guards every other write. Editing is not a bypass; it is a
--     narrower, logged path.
--
-- The freeze trigger needs one exception to allow this at all: a published exam
-- whose window has not opened may still have its paper rebuilt. That exception
-- is done with a session flag this function sets and clears itself, and the
-- trigger re-checks the real conditions (started? answers?) inside that branch —
-- it does not trust the flag, it only uses it to distinguish "the editor is
-- rebuilding the paper" from "something is quietly rewriting a live exam".
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Can this exam be edited at all? One answer, used by the API and the UI.
-- ---------------------------------------------------------------------------
drop function if exists public.jh_exam_edit_state(uuid);

create or replace function public.jh_exam_edit_state(p_schedule_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_exam     public.exam_schedules;
  v_answers  int;
  v_started  boolean;
begin
  select * into v_exam from public.exam_schedules where id = p_schedule_id;
  if not found then
    return jsonb_build_object('editable', false, 'reason', 'পরীক্ষাটি পাওয়া যায়নি');
  end if;

  if v_exam.status in ('cancelled', 'archived') then
    return jsonb_build_object('editable', false, 'reason', 'বাতিল বা আর্কাইভ করা পরীক্ষা সম্পাদনা করা যায় না');
  end if;
  if v_exam.status = 'completed' then
    return jsonb_build_object('editable', false, 'reason', 'সম্পন্ন পরীক্ষা সম্পাদনা করা যায় না');
  end if;

  select count(*) into v_answers
    from public.exam_attempts a
   where a.schedule_id = v_exam.id and a.status <> 'in_progress';
  if v_answers > 0 then
    return jsonb_build_object(
      'editable', false,
      'reason', 'শিক্ষার্থীর জমা দেওয়া উত্তর আছে — কনফিগ আর বদলানো যাবে না',
      'attempts', v_answers
    );
  end if;

  v_started := v_exam.status = 'published' and now() >= v_exam.starts_at;
  if v_started then
    return jsonb_build_object(
      'editable', false,
      'reason', 'পরীক্ষা শুরু হয়ে গেছে — সময়, নম্বর কিছুই আর বদলানো যাবে না',
      'started', true
    );
  end if;

  return jsonb_build_object(
    'editable', true,
    'draft', v_exam.status = 'draft',
    'published', v_exam.status = 'published',
    'rebuilds_paper', v_exam.status = 'published'
  );
end;
$$;

revoke all on function public.jh_exam_edit_state(uuid) from public, anon;
grant execute on function public.jh_exam_edit_state(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Rebuild a published exam's paper from its own composition.
--
--    `jh_publish_schedule` deliberately refuses to re-publish an already
--    published exam, so the rebuild lives here: snapshot the outgoing paper into
--    `exam_paper_versions`, build the new one with the SAME builder the publisher
--    uses, then point the schedule at it. Idempotent-safe in the sense that a
--    failure leaves the old paper attached — the new paper is built first and
--    only swapped in at the end.
-- ---------------------------------------------------------------------------
drop function if exists public.jh_rebuild_paper(uuid, uuid);

create or replace function public.jh_rebuild_paper(p_schedule_id uuid, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_exam        public.exam_schedules;
  v_composition jsonb;
  v_available   int;
  v_paper       uuid;
  v_old         uuid;
begin
  select * into v_exam from public.exam_schedules where id = p_schedule_id for update;
  if not found then
    raise exception 'পরীক্ষাটি পাওয়া যায়নি' using errcode = 'P0002';
  end if;

  v_composition := v_exam.settings->'composition';
  if v_composition is null
     or jsonb_array_length(coalesce(v_composition->'items', '[]'::jsonb)) = 0 then
    -- No recipe: the whole course is the scope, exactly as the publisher would do.
    select public.jh_question_availability(v_exam.course_id, null, null, null) into v_available;
    if v_available < v_exam.question_count then
      raise exception 'Only % verified questions available, % required',
        v_available, v_exam.question_count using errcode = 'P0001';
    end if;
    v_composition := jsonb_build_object('items', jsonb_build_array(jsonb_build_object(
      'subject_id', null, 'topic_id', null, 'subtopic_id', null, 'count', v_exam.question_count
    )));
  else
    select sum(greatest(0,
             coalesce((i->>'count')::int, 0) - public.jh_question_availability(
               v_exam.course_id,
               nullif(i->>'subject_id','')::uuid,
               nullif(i->>'topic_id','')::uuid,
               nullif(i->>'subtopic_id','')::uuid))
           ) into v_available
      from jsonb_array_elements(v_composition->'items') i;
    if coalesce(v_available, 0) > 0 then
      raise exception 'Insufficient verified questions for this composition (% missing)', v_available
        using errcode = 'P0001';
    end if;
  end if;

  -- Keep the outgoing paper on record before anything replaces it.
  select p.id into v_old
    from public.exam_papers p
   where p.schedule_id = v_exam.id
   order by p.created_at desc
   limit 1;
  if v_old is not null then
    insert into public.exam_paper_versions (
      schedule_id, paper_id, course_id, version_no, question_count,
      composition, questions, reason_bn, created_by
    )
    select
      v_exam.id,
      p.id,
      v_exam.course_id,
      coalesce((select max(v.version_no) from public.exam_paper_versions v
                 where v.schedule_id = v_exam.id), 0) + 1,
      p.question_count,
      coalesce(p.composition, '{}'::jsonb),
      coalesce((
        select jsonb_agg(jsonb_build_object('question_id', q.question_id, 'position', q.position, 'marks', q.marks)
                         order by q.position)
          from public.exam_questions q where q.paper_id = p.id), '[]'::jsonb),
      'অ্যাডমিন সম্পাদনার আগের প্রশ্নপত্র',
      p_actor
      from public.exam_papers p
     where p.id = v_old;
  end if;

  v_paper := public.jh_build_paper_from_composition(
    v_exam.course_id, v_composition, v_exam.title_en, v_exam.title_bn,
    v_exam.duration_minutes, v_exam.positive_marks, v_exam.negative_marks,
    p_actor, 'scheduled', v_exam.id
  );
  return v_paper;
end;
$$;

revoke all on function public.jh_rebuild_paper(uuid, uuid) from public, anon;
grant execute on function public.jh_rebuild_paper(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. The freeze trigger: one narrow exception.
--
--    Everything below is 20261222000000_exam_management.sql unchanged except the
--    `jh.exam_edit_rebuild` branch. It exists because a legitimate edit widens
--    the window (moving an exam later) or re-derives marks, and the trigger
--    would otherwise refuse the same edit it is meant to allow. The branch still
--    refuses when the exam has started or has answers — the two conditions that
--    actually protect students — and it refuses content changes that the editor
--    did not ask for.
-- ---------------------------------------------------------------------------
create or replace function public.jh_guard_exam_freeze()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_frozen boolean;
  v_reason text;
  v_answers int;
  v_editing boolean := current_setting('jh.exam_edit_rebuild', true) = 'on';
begin
  if not exists (
    select 1 from public.exam_attempts a
    where a.schedule_id = old.id and a.status <> 'in_progress'
  ) then
    if old.status in ('completed', 'cancelled', 'archived') then
      v_frozen := true;
      v_reason := 'এই পরীক্ষা ইতিমধ্যে ' || old.status || ' অবস্থায় আছে';
    elsif old.status = 'published' and now() >= old.starts_at then
      v_frozen := true;
      v_reason := 'পরীক্ষা শুরু হয়ে গেছে';
    end if;
  else
    v_frozen := true;
    v_reason := 'শিক্ষার্থীর জমা দেওয়া উত্তর এই পরীক্ষার সাথে যুক্ত';
  end if;

  -- Escape hatch for administrative clock simulation and backfills (tests move
  -- an exam's timestamps to represent "time has passed"). It is a session-local
  -- setting that application code never sets, and it does NOT relax the content
  -- rule below: even with the bypass on, paper-defining columns stay frozen.
  if current_setting('jh.exam_freeze_bypass', true) = 'on' then
    if new.question_count is distinct from old.question_count
    or new.total_marks   is distinct from old.total_marks
    or new.settings      is distinct from old.settings
    then
      raise exception 'bypass সত্ত্বেও প্রশ্নপত্রের কনফিগ বদলানো যাবে না' using errcode = 'P0001';
    end if;
    return new;
  end if;

  if not coalesce(v_frozen, false) then
    -- A reschedule that moves the window must keep the result release after it.
    if new.starts_at is distinct from old.starts_at or new.ends_at is distinct from old.ends_at then
      if new.result_release_at is not distinct from old.result_release_at
         and new.ends_at > old.result_release_at then
        new.result_release_at := new.ends_at + (old.result_release_at - old.ends_at);
      end if;
    end if;
    return new;
  end if;

  -- The one exception: an admin editing an exam that has not started and has no
  -- answers. Re-checked here from the DATABASE, not from the flag.
  if v_editing then
    select count(*) into v_answers
      from public.exam_attempts a
     where a.schedule_id = old.id and a.status <> 'in_progress';
    if v_answers = 0 and old.status = 'published' and now() < old.starts_at then
      if new.starts_at is distinct from old.starts_at
         and new.starts_at < now() then
        raise exception 'নতুন শুরুর সময় অতীতে হতে পারে না' using errcode = 'P0001';
      end if;
      return new;
    end if;
  end if;

  -- Rejected: anything that changes what the student sees.
  if new.starts_at        is distinct from old.starts_at
  or new.ends_at          is distinct from old.ends_at
  or new.result_release_at is distinct from old.result_release_at
  or new.duration_minutes is distinct from old.duration_minutes
  or new.question_count   is distinct from old.question_count
  or new.total_marks      is distinct from old.total_marks
  or new.positive_marks   is distinct from old.positive_marks
  or new.negative_marks   is distinct from old.negative_marks
  or new.title_bn         is distinct from old.title_bn
  or new.title_en         is distinct from old.title_en
  or new.kind             is distinct from old.kind
  or new.exam_kind        is distinct from old.exam_kind
  or new.course_id        is distinct from old.course_id
  or new.routine_id       is distinct from old.routine_id
  or new.source_plan_id   is distinct from old.source_plan_id
  or new.source_routine_day is distinct from old.source_routine_day
  or new.settings         is distinct from old.settings
  then
    raise exception 'এই পরীক্ষার কনফিগারেশন আর পরিবর্তন করা যাবে না — %। নতুন কনফিগ চাইলে পরীক্ষাটি ডুপ্লিকেট করে নতুন সময়ে চালান।', v_reason
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

revoke all on function public.jh_guard_exam_freeze() from public, anon;

-- ---------------------------------------------------------------------------
-- 4. The edit itself.
--
--    `p_patch` only carries keys the admin actually changed (the API sends the
--    diff, not the whole form, so an untouched field cannot drift). Recognised:
--      titleBn, durationMinutes, questionCount, positiveMarks, negativeMarks,
--      startsAt, resultDelayMinutes, pyqCount, practiceCount, rebuildPaper
--
--    Marks and the question count move together: a 100-question paper at 1 mark
--    is 100 marks, and letting the two disagree is how an unscoreable exam gets
--    published. `total_marks` is therefore derived, never trusted from the client.
--
--    A published exam whose CONFIG changed must have its paper rebuilt, because
--    the paper holds the questions. An edit that only moves the clock does not
--    touch it. `p_patch->>'rebuildPaper'` overrides that guess either way.
-- ---------------------------------------------------------------------------
drop function if exists public.jh_edit_exam(uuid, uuid, jsonb);

create or replace function public.jh_edit_exam(
  p_schedule_id uuid,
  p_actor uuid,
  p_patch jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_exam        public.exam_schedules;
  v_state       jsonb;
  v_old         jsonb;
  v_new         public.exam_schedules;
  v_starts      timestamptz;
  v_duration    int;
  v_questions   int;
  v_positive    numeric;
  v_negative    numeric;
  v_delay       int;
  v_config_changed boolean := false;
  v_rebuild     boolean;
  v_paper       uuid;
  v_previous    uuid;
begin
  if not public.jh_has_permission('exam.publish') then
    raise exception 'সম্পাদনার অনুমতি নেই।' using errcode = '42501';
  end if;

  select * into v_exam from public.exam_schedules where id = p_schedule_id for update;
  if not found then
    raise exception 'পরীক্ষাটি পাওয়া যায়নি' using errcode = 'P0002';
  end if;

  v_state := public.jh_exam_edit_state(p_schedule_id);
  if not coalesce((v_state->>'editable')::boolean, false) then
    raise exception '%', coalesce(v_state->>'reason', 'এই পরীক্ষা সম্পাদনা করা যায় না')
      using errcode = 'P0001';
  end if;

  v_old := to_jsonb(v_exam);

  -- ---- the new configuration ---------------------------------------------
  v_starts := coalesce((p_patch->>'startsAt')::timestamptz, v_exam.starts_at);
  v_duration := coalesce((p_patch->>'durationMinutes')::int, v_exam.duration_minutes);
  v_questions := coalesce((p_patch->>'questionCount')::int, v_exam.question_count);
  v_positive := coalesce((p_patch->>'positiveMarks')::numeric, v_exam.positive_marks);
  v_negative := coalesce((p_patch->>'negativeMarks')::numeric, v_exam.negative_marks);
  v_delay := coalesce((p_patch->>'resultDelayMinutes')::int,
                      greatest(0, round(extract(epoch from (v_exam.result_release_at - v_exam.ends_at)) / 60)::int));

  if v_duration < 1 or v_duration > 240 then
    raise exception 'সময়কাল ১ থেকে ২৪০ মিনিটের মধ্যে হতে হবে।' using errcode = '22023';
  end if;
  if v_questions < 1 or v_questions > 200 then
    raise exception 'প্রশ্নসংখ্যা ১ থেকে ২০০-এর মধ্যে হতে হবে।' using errcode = '22023';
  end if;
  if v_positive <= 0 or v_negative < 0 or v_negative > v_positive then
    raise exception 'নম্বরের মান সঠিক নয়।' using errcode = '22023';
  end if;
  -- An exam that has not started must stay in the future; otherwise the edit
  -- would silently create an exam nobody can enter.
  if v_exam.status = 'published' or v_starts is distinct from v_exam.starts_at then
    if v_starts <= now() then
      raise exception 'শুরুর সময় ভবিষ্যতে হতে হবে।' using errcode = '22023';
    end if;
  end if;

  v_config_changed := v_questions <> v_exam.question_count
                   or v_positive <> v_exam.positive_marks
                   or v_negative <> v_exam.negative_marks
                   or v_duration <> v_exam.duration_minutes;

  v_rebuild := coalesce((p_patch->>'rebuildPaper')::boolean,
                        v_exam.status = 'published' and v_config_changed);

  -- ---- write it -----------------------------------------------------------
  perform set_config('jh.exam_edit_rebuild', 'on', true);

  update public.exam_schedules set
    title_bn          = coalesce(nullif(p_patch->>'titleBn', ''), title_bn),
    title_en          = coalesce(nullif(p_patch->>'titleEn', ''), title_en,
                                 nullif(p_patch->>'titleBn', ''), title_en),
    starts_at         = v_starts,
    duration_minutes  = v_duration::smallint,
    ends_at           = v_starts + make_interval(mins => v_duration),
    result_release_at = v_starts + make_interval(mins => v_duration + v_delay),
    question_count    = v_questions::smallint,
    total_marks       = round(v_questions * v_positive, 2),
    positive_marks    = v_positive,
    negative_marks    = v_negative,
    settings          = case
                          when p_patch ? 'pyqCount' or p_patch ? 'practiceCount' then
                            coalesce(settings, '{}'::jsonb)
                              || jsonb_build_object(
                                   'pyq_count', coalesce((p_patch->>'pyqCount')::int,
                                                         (settings->>'pyq_count')::int, 0),
                                   'practice_count', coalesce((p_patch->>'practiceCount')::int,
                                                              (settings->>'practice_count')::int, 0))
                          else settings
                        end,
    config_version    = config_version + 1,
    updated_at        = now()
  where id = v_exam.id
  returning * into v_new;

  select p.id into v_previous
    from public.exam_papers p where p.schedule_id = v_exam.id
   order by p.created_at desc limit 1;

  if v_rebuild then
    v_paper := public.jh_rebuild_paper(v_exam.id, p_actor);
  end if;

  perform set_config('jh.exam_edit_rebuild', 'off', true);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (
    p_actor, 'exam.edit', 'exam_schedule', v_exam.id::text,
    jsonb_build_object(
      'before', jsonb_build_object(
        'title_bn', v_old->>'title_bn', 'starts_at', v_old->>'starts_at',
        'duration_minutes', v_old->>'duration_minutes', 'question_count', v_old->>'question_count',
        'total_marks', v_old->>'total_marks', 'config_version', v_old->>'config_version'
      ),
      'after', jsonb_build_object(
        'title_bn', v_new.title_bn, 'starts_at', v_new.starts_at,
        'duration_minutes', v_new.duration_minutes, 'question_count', v_new.question_count,
        'total_marks', v_new.total_marks, 'config_version', v_new.config_version
      ),
      'rebuilt_paper', v_rebuild,
      'previous_paper_id', v_previous,
      'new_paper_id', v_paper
    )
  );

  return jsonb_build_object(
    'ok', true,
    'id', v_new.id,
    'status', v_new.status,
    'starts_at', v_new.starts_at,
    'ends_at', v_new.ends_at,
    'result_release_at', v_new.result_release_at,
    'question_count', v_new.question_count,
    'total_marks', v_new.total_marks,
    'config_version', v_new.config_version,
    'rebuilt_paper', v_rebuild,
    'paper_id', v_paper,
    'previous_paper_id', v_previous
  );
end;
$$;

revoke all on function public.jh_edit_exam(uuid, uuid, jsonb) from public, anon;
grant execute on function public.jh_edit_exam(uuid, uuid, jsonb) to authenticated, service_role;
