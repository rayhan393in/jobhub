-- ---------------------------------------------------------------------------
-- Evidence-driven priority: expose per-subtopic frequency to the syllabus page
-- ---------------------------------------------------------------------------
-- Why: `question_frequency` has held real per-paper counts since
-- 20261121160000, but nothing public read them at subtopic level, so the
-- P1/P2/P3 badge on /syllabus/[course] stayed a hand-assigned label while the
-- evidence sat unread. `jh_topic_frequency` aggregates at TOPIC level and is
-- used by the routine planner; this adds the SUBTOPIC granularity the badge
-- needs.
--
-- Design notes
--   * A subtopic with no rows is absent from the result, NOT returned as zero.
--     The reader treats "absent" as "no evidence" and keeps the human badge;
--     returning zeros would demote every uncounted subtopic.
--   * Subtopic rows are counted on their own; rows recorded only against a
--     topic (no subtopic) are deliberately not spread across children — that
--     would invent a distribution nobody measured.
--   * Security definer with an explicit grant, matching the rest of the
--     frequency surface, because `questions` and the raw counts are not anon-
--     readable directly.
-- ---------------------------------------------------------------------------

create or replace function public.jh_subtopic_frequency(p_course_id uuid)
returns table (
  subject_id       uuid,
  topic_id         uuid,
  subtopic_id      uuid,
  total_questions  bigint,
  paper_count      bigint,
  last_year        smallint,
  band             text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with counted as (
    select
      f.subject_id,
      f.topic_id,
      f.subtopic_id,
      sum(f.question_count)::bigint                       as total_questions,
      count(distinct (f.exam_name, f.exam_year))::bigint  as paper_count,
      max(f.exam_year)                                    as last_year
    from public.question_frequency f
    where f.course_id = p_course_id
      and f.subtopic_id is not null
    group by f.subject_id, f.topic_id, f.subtopic_id
    having sum(f.question_count) > 0
  )
  select
    c.subject_id,
    c.topic_id,
    c.subtopic_id,
    c.total_questions,
    c.paper_count,
    c.last_year,
    -- Same absolute thresholds as src/lib/exams/priority-derivation.ts:
    -- 8+ papers and 12+ questions = high, 4+ papers = medium, else low.
    -- 0–1 papers is "none": too little to justify a claim either way.
    case
      when c.paper_count < 2 then 'none'
      when c.paper_count >= 8 and c.total_questions >= 12 then 'high'
      when c.paper_count >= 4 then 'medium'
      else 'low'
    end as band
  from counted c;
$$;

revoke all on function public.jh_subtopic_frequency(uuid) from public, anon;
grant execute on function public.jh_subtopic_frequency(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Apply derived badges to the syllabus tree.
--
-- Writes `subtopics.metadata.priority` (what the page renders) and
-- `metadata.priority_source`, and recomputes `topics.metadata.priority_mix` so
-- the caption under each topic stays truthful.
--
-- Subtopic-level badges only move, and only within the course asked for:
--   * `p_overwrite_human = false` (the default) still applies derived badges to
--     subtopics that have NO hand-assigned priority, and skips anything a human
--     set. This is the safe first run.
--   * `p_overwrite_human = true` replaces hand-assigned badges with measured
--     ones. Rows whose evidence is `none` are never touched in either mode.
--
-- Returns a JSON summary so an admin sees the blast radius before trusting it.
-- ---------------------------------------------------------------------------
create or replace function public.jh_apply_derived_priorities(
  p_course_id uuid,
  p_overwrite_human boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_updated integer := 0;
  v_skipped integer := 0;
  v_none    integer := 0;
begin
  if auth.role() is distinct from 'service_role'
     and not public.jh_has_permission('routine.manage') then
    raise exception 'routine.manage permission required' using errcode = '42501';
  end if;

  create temp table jh_derived on commit drop as
  select
    f.subtopic_id,
    case f.band when 'high' then 'P1' when 'medium' then 'P2' when 'low' then 'P3' end as priority,
    f.band,
    f.total_questions,
    f.paper_count
  from public.jh_subtopic_frequency(p_course_id) f
  where f.band <> 'none';

  select count(*) into v_none
    from public.jh_subtopic_frequency(p_course_id) f
   where f.band = 'none';

  with target as (
    select d.subtopic_id, d.priority
      from jh_derived d
      join public.subtopics st on st.id = d.subtopic_id
     where st.is_active
       and (
         p_overwrite_human
         or (st.metadata ->> 'priority') is null
       )
  ), upd as (
    update public.subtopics st
       set metadata = coalesce(st.metadata, '{}'::jsonb) || jsonb_build_object(
             'priority', t.priority,
             'priority_source', 'frequency',
             'priority_papers', (select d.paper_count from jh_derived d where d.subtopic_id = t.subtopic_id),
             'priority_questions', (select d.total_questions from jh_derived d where d.subtopic_id = t.subtopic_id)
           ),
           updated_at = now()
      from target t
     where st.id = t.subtopic_id
    returning 1
  )
  select count(*) into v_updated from upd;

  select count(*) into v_skipped
    from jh_derived d
    join public.subtopics st on st.id = d.subtopic_id
   where st.is_active
     and not p_overwrite_human
     and (st.metadata ->> 'priority') is not null;

  -- Caption repair: only the topics whose subtopics actually moved.
  with touched as (
    select distinct st.topic_id
      from public.subtopics st
     where st.metadata ->> 'priority_source' = 'frequency'
       and st.is_active
  ), mix as (
    select tc.topic_id as id,
           count(st.id) as total,
           count(st.id) filter (where st.metadata ->> 'priority' = 'P1') as p1,
           count(st.id) filter (where st.metadata ->> 'priority' = 'P2') as p2,
           count(st.id) filter (where st.metadata ->> 'priority' = 'P3') as p3
      from touched tc
      join public.subtopics st on st.topic_id = tc.topic_id and st.is_active
     group by tc.topic_id
  )
  update public.topics tp
     set metadata = tp.metadata || jsonb_build_object(
           'priority_mix',
           format('%s subtopic · P1: %s · P2: %s', mix.total, mix.p1, mix.p2)
             || case when mix.p3 > 0 then format(' · P3: %s', mix.p3) else '' end),
         updated_at = now()
    from mix
   where tp.id = mix.id;

  return jsonb_build_object(
    'updated', v_updated,
    'skipped_human', v_skipped,
    'no_signal', v_none,
    'overwrote_human', p_overwrite_human
  );
end $$;

revoke all on function public.jh_apply_derived_priorities(uuid, boolean) from public, anon;
grant execute on function public.jh_apply_derived_priorities(uuid, boolean) to authenticated, service_role;
