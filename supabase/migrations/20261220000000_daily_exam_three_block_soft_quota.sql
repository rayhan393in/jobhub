-- ============================================================================
-- Daily live exam: three blocks (P1 / P2 / P3-P4) + soft PYQ quota
--
-- Two changes make the daily live exam follow the approved 90-day routine:
--
-- 1. `jh_build_paper_daily_soft` is the daily-rotation variant of
--    `jh_build_paper_7030`. It is a NEW name on purpose: the strict builder keeps
--    its exact signature and its core rule (a PYQ shortfall fails the build with
--    the real pool counts and is never padded), while the daily paper treats the
--    quota as a TARGET. Whatever verified PYQs the subject actually has are
--    taken and the remaining slots are filled with approved practice questions
--    from the SAME subject, so the day still has a complete paper. The paper is
--    still exactly `p_pyq_total + p_practice_total` questions; only the achieved
--    ratio varies per day, and it is recorded in the composition as
--    `pyq_total_achieved`.
--
-- 2. `daily_exam_config.pyq_mode` records the choice per course, so the admin
--    panel and the API agree without redeploying.
--
-- Why `fill` is needed here: the rotation can schedule mental reasoning, ethics,
-- geography or Bangladesh affairs as the main subject, and those verified PYQ
-- pools are 13–29 questions against a 70-question quota. Under `strict` those
-- days simply could not have a live exam at all.
-- ============================================================================

alter table public.daily_exam_config
  add column if not exists pyq_mode text not null default 'strict';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.daily_exam_config'::regclass
      and conname = 'daily_exam_config_pyq_mode_check'
  ) then
    alter table public.daily_exam_config
      add constraint daily_exam_config_pyq_mode_check
      check (pyq_mode in ('strict', 'fill'));
  end if;
end $$;

comment on column public.daily_exam_config.pyq_mode is
  'strict = PYQ quota is a hard floor (shortfall blocks publishing); fill = quota is a target, shortfall is covered with same-subject practice questions and reported.';

-- ---------------------------------------------------------------------------
-- jh_build_paper_7030 — one new trailing argument, defaults to 'strict'.
-- ---------------------------------------------------------------------------
create or replace function public.jh_build_paper_daily_soft(
  p_course_id        uuid,
  p_sections         jsonb,   -- [{subject_id, count, topic_ids?: uuid[]}, ...]
  p_pyq_total        integer,
  p_practice_total   integer,
  p_title_en         text,
  p_title_bn         text,
  p_duration_minutes integer,
  p_total_marks      numeric,
  p_negative_marks   numeric,
  p_created_by       uuid,
  p_paper_type       text default 'scheduled',
  p_schedule_id      uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_n            integer;
  v_i            integer;
  v_total        integer := 0;
  v_counts       integer[] := '{}';
  v_subjects     uuid[] := '{}';
  v_topic_lists  jsonb[] := '{}';
  v_pyq_alloc    integer[] := '{}';
  v_rem          numeric[] := '{}';
  v_share        numeric;
  v_floor_sum    integer := 0;
  v_left         integer;
  v_best         integer;
  v_topic_ids    uuid[] := '{}';
  v_selected     uuid[] := '{}';
  v_pyq_ids      uuid[] := '{}';
  v_sec_pyq      uuid[];
  v_sec_practice uuid[];
  v_need_pyq     integer;
  v_need_prac    integer;
  v_got_pyq      integer;
  v_pyq_done     integer := 0;
  v_ready        bigint;
  v_prac_pool    bigint;
  v_paper        uuid;
  v_positive     numeric;
  v_order        uuid[] := '{}';
  v_section      jsonb;
begin
  if jsonb_typeof(coalesce(p_sections, 'null'::jsonb)) <> 'array'
     or jsonb_array_length(p_sections) < 1 then
    raise exception 'Sections must be a non-empty array' using errcode = '22023';
  end if;
  if coalesce(p_pyq_total, -1) < 0 or coalesce(p_practice_total, -1) < 0 then
    raise exception 'PYQ and practice totals must be >= 0' using errcode = '22023';
  end if;
  v_n := jsonb_array_length(p_sections);
  for v_i in 0 .. v_n - 1 loop
    v_section := p_sections -> v_i;
    if (v_section ->> 'subject_id') is null
       or coalesce((v_section ->> 'count')::int, 0) < 1 then
      raise exception 'Every section needs a subject_id and a positive count'
        using errcode = '22023';
    end if;
    v_subjects := v_subjects || (v_section ->> 'subject_id')::uuid;
    v_counts := v_counts || (v_section ->> 'count')::int;
    v_topic_lists := v_topic_lists || coalesce(v_section -> 'topic_ids', 'null'::jsonb);
    v_total := v_total + (v_section ->> 'count')::int;
  end loop;

  if v_total <> p_pyq_total + p_practice_total then
    raise exception
      'Section counts (%) must equal pyq (%) + practice (%)',
      v_total, p_pyq_total, p_practice_total using errcode = '22023';
  end if;

  -- Largest-remainder split of the PYQ quota across sections. For the
  -- standard two-block 90/10 paper at 70 PYQs this is exactly 63 + 7.
  for v_i in 1 .. v_n loop
    v_share := v_counts[v_i]::numeric * p_pyq_total / v_total;
    v_pyq_alloc := v_pyq_alloc || floor(v_share)::int;
    v_rem := v_rem || (v_share - floor(v_share));
    v_floor_sum := v_floor_sum + floor(v_share)::int;
  end loop;
  v_left := p_pyq_total - v_floor_sum;
  while v_left > 0 loop
    v_best := 1;
    for v_i in 2 .. v_n loop
      if v_rem[v_i] > v_rem[v_best] then v_best := v_i; end if;
    end loop;
    v_pyq_alloc[v_best] := v_pyq_alloc[v_best] + 1;
    v_rem[v_best] := -1;
    v_left := v_left - 1;
  end loop;
  -- A section's PYQ share can never exceed the section size.
  for v_i in 1 .. v_n loop
    if v_pyq_alloc[v_i] > v_counts[v_i] then
      raise exception 'PYQ allocation exceeds section size (section %)', v_i
        using errcode = '22023';
    end if;
  end loop;

  for v_i in 1 .. v_n loop
    v_topic_ids := '{}';
    if jsonb_typeof(v_topic_lists[v_i]) = 'array' then
      select coalesce(array_agg(value::uuid), '{}') into v_topic_ids
      from jsonb_array_elements_text(v_topic_lists[v_i]);
    end if;

    v_need_pyq  := v_pyq_alloc[v_i];
    v_need_prac := v_counts[v_i] - v_need_pyq;

    -- ---- PYQ slice: publish-ready PYQs only, least-used first ----
    v_sec_pyq := '{}';
    if v_need_pyq > 0 then
      select coalesce(array_agg(id), '{}') into v_sec_pyq from (
        select q.id
        from public.questions q
        where q.course_id = p_course_id
          and q.subject_id = v_subjects[v_i]
          and q.status = 'approved' and q.is_verified and q.archived_at is null
          and q.source_type = 'previous'
          and q.exam_name is not null
          and q.year is not null
          and q.question_type is not null
          and coalesce(q.source_url, q.source_title, q.source,
                       q.source_locator, q.source_file_id) is not null
          and (cardinality(v_topic_ids) = 0 or q.topic_id = any (v_topic_ids))
          and not (q.id = any (v_selected))
        order by (select count(*) from public.exam_questions eq
                  where eq.question_id = q.id) asc,
                 random()
        limit v_need_pyq
      ) sel;

      v_got_pyq := coalesce(array_length(v_sec_pyq, 1), 0);
      if v_got_pyq < v_need_pyq then
        -- The quota is a TARGET here: take whatever verified PYQs exist and let
        -- same-subject practice questions cover the rest. The achieved ratio is
        -- recorded in the paper composition, never claimed as the target one.
        v_need_prac := v_need_prac + (v_need_pyq - v_got_pyq);
      end if;
      v_pyq_done := v_pyq_done + v_got_pyq;
    end if;
    v_selected := v_selected || v_sec_pyq;
    v_pyq_ids := v_pyq_ids || v_sec_pyq;

    -- ---- practice slice: real practice questions only ----
    v_sec_practice := '{}';
    if v_need_prac > 0 then
      select coalesce(array_agg(id), '{}') into v_sec_practice from (
        select q.id
        from public.questions q
        where q.course_id = p_course_id
          and q.subject_id = v_subjects[v_i]
          and q.status = 'approved' and q.is_verified and q.archived_at is null
          and q.source_type is distinct from 'previous'
          and (cardinality(v_topic_ids) = 0 or q.topic_id = any (v_topic_ids))
          and not (q.id = any (v_selected))
        order by (select count(*) from public.exam_questions eq
                  where eq.question_id = q.id) asc,
                 random()
        limit v_need_prac
      ) sel;

      if coalesce(array_length(v_sec_practice, 1), 0) < v_need_prac then
        select practice_pool into v_prac_pool
        from public.jh_pyq_availability(
          p_course_id, v_subjects[v_i],
          case when cardinality(v_topic_ids) = 0 then null else v_topic_ids end);
        raise exception
          'Practice ঘাটতি: এই সেকশনে প্রকাশযোগ্য practice প্রশ্ন আছে %টি, প্রয়োজন %টি (subject %)',
          coalesce(v_prac_pool, 0), v_need_prac, v_subjects[v_i]
          using errcode = 'P0001';
      end if;
    end if;
    v_selected := v_selected || v_sec_practice;

    -- Section order: PYQs first, then practice.
    v_order := v_order || v_sec_pyq || v_sec_practice;
  end loop;

  v_positive := round(p_total_marks / v_total, 2);

  insert into public.exam_papers (
    schedule_id, course_id, paper_type, title_en, title_bn, question_count,
    duration_minutes, total_marks, positive_marks, negative_marks, composition,
    difficulty_mix, created_by
  ) values (
    p_schedule_id, p_course_id, p_paper_type,
    coalesce(p_title_en, ''), coalesce(p_title_bn, ''), v_total,
    p_duration_minutes, p_total_marks, v_positive, p_negative_marks,
    jsonb_build_object(
      'mode', '70_30_strict',
      'pyq_mode', 'fill',
      'pyq_total', p_pyq_total,
      'pyq_total_achieved', v_pyq_done,
      'practice_total', p_practice_total,
      'practice_total_achieved', v_total - v_pyq_done,
      'sections', p_sections,
      'pyq_question_ids', to_jsonb(v_pyq_ids)
    ),
    null, p_created_by
  ) returning id into v_paper;

  insert into public.exam_questions (paper_id, question_id, position, marks)
  select v_paper, q, row_number() over (order by ord), v_positive
  from unnest(v_order) with ordinality as t(q, ord);

  return v_paper;
end;
$$;

revoke all on function public.jh_build_paper_daily_soft(
  uuid, jsonb, integer, integer, text, text, integer, numeric, numeric, uuid, text, uuid
) from public, anon;

grant execute on function public.jh_build_paper_daily_soft(
  uuid, jsonb, integer, integer, text, text, integer, numeric, numeric, uuid, text, uuid
) to authenticated, service_role;
