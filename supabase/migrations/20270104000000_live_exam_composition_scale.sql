-- ============================================================================
-- Live Exam — an edit to `question_count` has to change the paper's recipe.
--
-- Found by exercising `jh_edit_exam` against production data: the routine exams
-- carry a fixed composition in `settings` —
--     [{বাংলা: 70}, {সাধারণ বিজ্ঞান: 20}, {English: 10}]
-- so editing the question count to 90 rewrote the schedule to 90 questions while
-- the rebuilt paper still had 100. The exam then claims 90 and serves 100, which
-- is worse than refusing the edit.
--
-- The composition is a RATIO (the subject split the routine defines), not a
-- list of immutable counts. So:
--
--   1. `jh_scale_composition()` re-proportions it to a new total with the
--      largest-remainder method, so the parts always add up to exactly the
--      target — no off-by-one after rounding, no "98 questions instead of 100".
--   2. `jh_edit_exam()` applies that scaling whenever `questionCount` changes,
--      for drafts as well, so a draft edited today cannot publish tomorrow with
--      a mismatched paper.
--   3. The rebuild verifies the finished paper against the schedule and raises
--      rather than leaving the two disagreeing.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Re-proportion a composition to `p_target` questions.
-- ---------------------------------------------------------------------------
create or replace function public.jh_scale_composition(p_composition jsonb, p_target integer)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_items   jsonb := coalesce(p_composition->'items', '[]'::jsonb);
  v_total   integer := 0;
  v_floors  jsonb := '[]'::jsonb;
  v_floor_n integer := 0;
  v_extra   integer;
  v_scaled  jsonb;
begin
  if p_target is null or p_target < 1 then
    return p_composition;
  end if;
  if jsonb_array_length(v_items) = 0 then
    return p_composition;
  end if;

  select coalesce(sum(greatest(0, coalesce((i->>'count')::int, 0))), 0)
    into v_total
    from jsonb_array_elements(v_items) i;

  -- Already the right size, or nothing to scale from.
  if v_total = p_target or v_total = 0 then
    return p_composition;
  end if;

  -- Proportional floor for each item, remembering the remainder for the
  -- largest-remainder pass below.
  select jsonb_agg(jsonb_build_object(
           'item', i,
           'floor', floor(greatest(0, coalesce((i->>'count')::int, 0))::numeric * p_target / v_total)::int,
           'rem', (greatest(0, coalesce((i->>'count')::int, 0))::numeric * p_target / v_total)
                  - floor(greatest(0, coalesce((i->>'count')::int, 0))::numeric * p_target / v_total),
           'ord', o.ord
         ) order by o.ord)
    into v_floors
    from jsonb_array_elements(v_items) with ordinality as o(i, ord);

  select coalesce(sum((f->>'floor')::int), 0) into v_floor_n from jsonb_array_elements(v_floors) f;
  v_extra := p_target - v_floor_n;

  -- Hand the leftover questions to the items with the largest fractional part
  -- (ties go to the earlier item, so the result is deterministic).
  select jsonb_agg(
           case when (f->>'ord')::int in (
             select (g->>'ord')::int
               from jsonb_array_elements(v_floors) g
              order by (g->>'rem')::numeric desc, (g->>'ord')::int
              limit greatest(0, v_extra)
           ) then (f->'item') || jsonb_build_object('count', (f->>'floor')::int + 1)
             else (f->'item') || jsonb_build_object('count', (f->>'floor')::int)
           end
           order by (f->>'ord')::int)
    into v_scaled
    from jsonb_array_elements(v_floors) f;

  return jsonb_set(p_composition, '{items}', coalesce(v_scaled, v_items));
end;
$$;

revoke all on function public.jh_scale_composition(jsonb, integer) from public, anon;
grant execute on function public.jh_scale_composition(jsonb, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The rebuild keeps the paper and the schedule in agreement.
-- ---------------------------------------------------------------------------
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
  v_built       int;
begin
  select * into v_exam from public.exam_schedules where id = p_schedule_id for update;
  if not found then
    raise exception 'পরীক্ষাটি পাওয়া যায়নি' using errcode = 'P0002';
  end if;

  v_composition := v_exam.settings->'composition';
  if v_composition is null
     or jsonb_array_length(coalesce(v_composition->'items', '[]'::jsonb)) = 0 then
    select public.jh_question_availability(v_exam.course_id, null, null, null) into v_available;
    if v_available < v_exam.question_count then
      raise exception 'Only % verified questions available, % required',
        v_available, v_exam.question_count using errcode = 'P0001';
    end if;
    v_composition := jsonb_build_object('items', jsonb_build_array(jsonb_build_object(
      'subject_id', null, 'topic_id', null, 'subtopic_id', null, 'count', v_exam.question_count
    )));
  else
    -- The schedule's count wins: the paper must be exactly as long as the exam
    -- says it is, whatever the stored recipe was written for.
    v_composition := public.jh_scale_composition(v_composition, v_exam.question_count);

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

  -- A builder that returns a differently-sized paper than the exam claims is a
  -- defect, not a warning: the student would see the wrong exam. Fail the whole
  -- edit (the transaction rolls back, the schedule keeps its old paper).
  select count(*) into v_built from public.exam_questions q where q.paper_id = v_paper;
  if v_built <> v_exam.question_count then
    raise exception 'প্রশ্নপত্র তৈরি হয়েছে %টি প্রশ্ন নিয়ে, কিন্তু পরীক্ষায় %টি নির্ধারিত — সম্পাদনা বাতিল করা হয়েছে।',
      v_built, v_exam.question_count using errcode = 'P0001';
  end if;

  return v_paper;
end;
$$;

revoke all on function public.jh_rebuild_paper(uuid, uuid) from public, anon;
grant execute on function public.jh_rebuild_paper(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. `jh_edit_exam` keeps `settings.composition` in step with the new count.
--    (Only the composition body changes here; the rest of the function is
--    20270102000000_live_exam_edit.sql verbatim.)
-- ---------------------------------------------------------------------------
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
  v_settings    jsonb;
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

  -- settings: the PYQ/practice split if given, and the composition whenever the
  -- question count moved — otherwise tomorrow's rebuild would scale a stale
  -- recipe and the paper would disagree with the exam.
  v_settings := coalesce(v_exam.settings, '{}'::jsonb);
  if p_patch ? 'pyqCount' or p_patch ? 'practiceCount' then
    v_settings := v_settings || jsonb_build_object(
      'pyq_count', coalesce((p_patch->>'pyqCount')::int, (v_settings->>'pyq_count')::int, 0),
      'practice_count', coalesce((p_patch->>'practiceCount')::int, (v_settings->>'practice_count')::int, 0)
    );
  end if;
  if v_questions <> v_exam.question_count and v_settings ? 'composition' then
    v_settings := jsonb_set(v_settings, '{composition}',
      public.jh_scale_composition(v_settings->'composition', v_questions));
  end if;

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
    settings          = v_settings,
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

-- ---------------------------------------------------------------------------
-- 4. Repair any exam whose stored composition no longer matches its count.
--    (The edit above prevents new ones; this fixes anything already inconsistent.)
-- ---------------------------------------------------------------------------
do $$
declare
  v_exam record;
begin
  for v_exam in
    select e.id, e.question_count, e.settings->'composition' as composition
      from public.exam_schedules e
     where e.status in ('draft', 'published')
       and e.settings ? 'composition'
       and jsonb_array_length(coalesce(e.settings->'composition'->'items', '[]'::jsonb)) > 0
       and (select coalesce(sum((i->>'count')::int), 0)
              from jsonb_array_elements(e.settings->'composition'->'items') i) <> e.question_count
  loop
    update public.exam_schedules
       set settings = jsonb_set(settings, '{composition}',
             public.jh_scale_composition(v_exam.composition, v_exam.question_count)),
           updated_at = now()
     where id = v_exam.id;
  end loop;
end;
$$;
