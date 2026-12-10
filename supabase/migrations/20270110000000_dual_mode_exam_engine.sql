-- ============================================================================
-- JobHub — Dual-mode exam engine (routine-driven + manual creator)
--
-- The old builders were all-or-nothing: every scope had to be approved AND
-- verified, every requested count had to exist, and a single missing question
-- raised P0001 and aborted the whole paper. In practice that meant a routine
-- day whose subject held 13 verified PYQs could not produce a 100-question
-- live exam at all — the admin saw "0 ready" and the change queue deadlocked.
--
-- This migration adds the missing capability without weakening the existing
-- guarantees (published papers stay immutable; student practice still only
-- uses approved+verified unless a course opts in):
--
--  1. `questions.micro_topic_id` — the 4th taxonomy level, nullable, so a
--     question can live at subject / topic / subtopic / micro-topic depth.
--
--  2. `jh_question_coverage(...)` — one call returns approved / pending /
--     draft / total counts for a scope at any depth. The UI needs all four
--     numbers to show the green "sufficient" / yellow "fallback" badges; the
--     old `jh_question_availability` only answered "approved+verified".
--
--  3. `jh_pick_questions_soft(...)` — best-effort selection. Approved+verified
--     first, then `pending_review`, then `draft` when `p_allow_pending`; any
--     number of subject/topic/subtopic/micro-topic filters (empty = whole
--     level), optional difficulty, optional "least used in past papers first"
--     (that ordering IS the least-tested backfill). It never raises for a
--     short pool: it returns what exists, which is what lets the caller decide
--     whether to widen the scope instead of crashing.
--
--  4. `jh_build_dual_mode_paper(...)` — the paper builder the studio calls.
--     For every section it tries, in order:
--        a. the section's own 4-level scope, honouring difficulty quotas as
--           targets (never as requirements);
--        b. the whole subject, least-tested first (previously covered routine
--           topics therefore backfill today's paper);
--        c. the whole course, least-tested first (last resort, flagged).
--     The paper is always built from whatever the bank holds and the achieved
--     totals are recorded in `exam_papers.composition`, so the caller can tell
--     the admin exactly which fallbacks were used. The only failure is an
--     empty bank, which is a real error and not a ratio mismatch.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The fourth taxonomy level on questions
-- ---------------------------------------------------------------------------
alter table public.questions
  add column if not exists micro_topic_id uuid references public.micro_topics(id) on delete set null;

create index if not exists questions_micro_topic_idx
  on public.questions (micro_topic_id, status);

comment on column public.questions.micro_topic_id is
  'Optional 4th taxonomy level (micro topic inside a subtopic). NULL means the question sits at subtopic/topic/subject depth and is selected by that scope.';

-- ---------------------------------------------------------------------------
-- 2. Coverage at any depth — approved / pending / draft / total
-- ---------------------------------------------------------------------------
create or replace function public.jh_question_coverage(
  p_course_id uuid,
  p_subject_id uuid default null,
  p_topic_ids uuid[] default null,
  p_subtopic_ids uuid[] default null,
  p_micro_topic_ids uuid[] default null
)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'approved', count(*) filter (where q.status = 'approved' and q.is_verified),
    'pending',  count(*) filter (where q.status = 'pending_review'),
    'draft',    count(*) filter (where q.status = 'draft'),
    'total',    count(*)
  )
  from public.questions q
  where q.course_id = p_course_id
    and q.archived_at is null
    and q.status in ('approved', 'pending_review', 'draft')
    and (p_subject_id is null or q.subject_id = p_subject_id)
    and (p_topic_ids is null or cardinality(p_topic_ids) = 0 or q.topic_id = any (p_topic_ids))
    and (p_subtopic_ids is null or cardinality(p_subtopic_ids) = 0 or q.subtopic_id = any (p_subtopic_ids))
    and (p_micro_topic_ids is null or cardinality(p_micro_topic_ids) = 0
         or q.micro_topic_id = any (p_micro_topic_ids));
$$;

-- ---------------------------------------------------------------------------
-- 3. Best-effort selection
--
-- Returns uuid[] — possibly shorter than asked for, never an exception.
-- `p_exclude` prevents the same question appearing twice in one paper.
-- Status order is part of the contract: approved+verified is always consumed
-- before a pending question is even considered.
-- ---------------------------------------------------------------------------
create or replace function public.jh_pick_questions_soft(
  p_course_id uuid,
  p_subject_ids uuid[] default null,
  p_topic_ids uuid[] default null,
  p_subtopic_ids uuid[] default null,
  p_micro_topic_ids uuid[] default null,
  p_count integer default 0,
  p_allow_pending boolean default true,
  p_exclude uuid[] default '{}',
  p_difficulty text default null,
  p_least_used boolean default false
)
returns uuid[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(picked.id), '{}'::uuid[])
  from (
    select q.id
    from public.questions q
    left join (
      select eq.question_id, count(*) as used
      from public.exam_questions eq
      group by eq.question_id
    ) u on u.question_id = q.id
    where q.course_id = p_course_id
      and q.archived_at is null
      and q.status in ('approved', 'pending_review', 'draft')
      -- The status fallback is a permission, not a default: with it off this
      -- behaves exactly like the old verified-only picker.
      and (p_allow_pending or (q.status = 'approved' and q.is_verified))
      and (p_subject_ids is null or cardinality(p_subject_ids) = 0
           or q.subject_id = any (p_subject_ids))
      and (p_topic_ids is null or cardinality(p_topic_ids) = 0
           or q.topic_id = any (p_topic_ids))
      and (p_subtopic_ids is null or cardinality(p_subtopic_ids) = 0
           or q.subtopic_id = any (p_subtopic_ids))
      and (p_micro_topic_ids is null or cardinality(p_micro_topic_ids) = 0
           or q.micro_topic_id = any (p_micro_topic_ids))
      and (p_difficulty is null or q.difficulty = p_difficulty)
      and not (q.id = any (coalesce(p_exclude, '{}'::uuid[])))
    order by
      case
        when q.status = 'approved' and q.is_verified then 0
        when q.status = 'pending_review' then 1
        else 2
      end,
      case when p_least_used then coalesce(u.used, 0) end asc,
      random()
    limit greatest(coalesce(p_count, 0), 0)
  ) picked;
$$;

-- ---------------------------------------------------------------------------
-- 4. The paper builder
--
-- p_sections: [{ subject_id, count, topic_ids?, subtopic_ids?, micro_topic_ids? }, ...]
-- p_difficulty_mix: { hard: %, medium: %, easy: % } — targets, best effort.
-- p_backfill: when false, a short section stays short instead of widening
--   (used by callers that must be strict). The studio passes true.
-- ---------------------------------------------------------------------------
create or replace function public.jh_build_dual_mode_paper(
  p_course_id uuid,
  p_sections jsonb,
  p_allow_pending boolean,
  p_title_en text,
  p_title_bn text,
  p_duration_minutes integer,
  p_total_marks numeric,
  p_negative_marks numeric,
  p_created_by uuid,
  p_difficulty_mix jsonb default null,
  p_paper_type text default 'scheduled',
  p_schedule_id uuid default null,
  p_backfill boolean default true,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_section      jsonb;
  v_i            integer;
  v_n            integer;
  v_subject      uuid;
  v_need         integer;
  v_count        integer;
  v_topic_ids    uuid[];
  v_subtopic_ids uuid[];
  v_micro_ids    uuid[];
  v_picked       uuid[];
  v_selected     uuid[] := '{}';
  v_order        uuid[] := '{}';
  v_requested    integer := 0;
  v_alloc        jsonb := '[]'::jsonb;
  v_warnings     jsonb := '[]'::jsonb;
  v_short        integer;
  v_section_pick integer;
  v_from_topic   integer;
  v_from_subject integer;
  v_from_course  integer;
  v_course_fill  uuid[];
  v_paper        uuid;
  v_total        integer := 0;
  v_positive     numeric;
  v_pending_used integer := 0;
  v_approved_used integer := 0;
  v_pending_ids  uuid[];
  v_hard_need    integer := 0;
  v_medium_need  integer := 0;
  v_easy_need    integer := 0;
  v_hard_got     integer := 0;
  v_medium_got   integer := 0;
  v_easy_got     integer := 0;
  v_tier         text;
  v_tier_need    integer;
  v_tier_pick    uuid[];
  v_mix_pct      numeric;
begin
  if jsonb_typeof(coalesce(p_sections, 'null'::jsonb)) <> 'array'
     or jsonb_array_length(p_sections) < 1 then
    raise exception 'Sections must be a non-empty array' using errcode = '22023';
  end if;

  v_n := jsonb_array_length(p_sections);
  for v_i in 0 .. v_n - 1 loop
    v_section := p_sections -> v_i;
    if (v_section ->> 'subject_id') is null
       or coalesce((v_section ->> 'count')::int, 0) < 1 then
      raise exception 'Every section needs a subject_id and a positive count'
        using errcode = '22023';
    end if;
    v_requested := v_requested + (v_section ->> 'count')::int;
  end loop;

  -- ---------------------------------------------------------------- sections
  for v_i in 0 .. v_n - 1 loop
    v_section      := p_sections -> v_i;
    v_subject      := (v_section ->> 'subject_id')::uuid;
    v_need         := (v_section ->> 'count')::int;
    v_topic_ids    := case when jsonb_typeof(v_section -> 'topic_ids') = 'array'
                           then array(select jsonb_array_elements_text(v_section -> 'topic_ids')::uuid)
                           else null end;
    v_subtopic_ids := case when jsonb_typeof(v_section -> 'subtopic_ids') = 'array'
                           then array(select jsonb_array_elements_text(v_section -> 'subtopic_ids')::uuid)
                           else null end;
    v_micro_ids    := case when jsonb_typeof(v_section -> 'micro_topic_ids') = 'array'
                           then array(select jsonb_array_elements_text(v_section -> 'micro_topic_ids')::uuid)
                           else null end;

    v_picked := '{}';
    v_from_topic := 0;

    -- (a1) difficulty quotas as TARGETS. Each tier is a soft pick; whatever a
    -- tier cannot supply simply leaves room for the next tier, and the
    -- unscoped fill at (a2) covers the remainder.
    if jsonb_typeof(coalesce(p_difficulty_mix, 'null'::jsonb)) = 'object' then
      foreach v_tier in array array['hard', 'medium', 'easy'] loop
        v_mix_pct := coalesce((p_difficulty_mix ->> v_tier)::numeric, 0);
        if v_mix_pct <= 0 then
          continue;
        end if;
        v_tier_need := greatest(0, round(v_need * v_mix_pct / 100.0)::int);
        if v_tier_need = 0 then
          continue;
        end if;
        v_tier_pick := public.jh_pick_questions_soft(
          p_course_id,
          array[v_subject],
          v_topic_ids,
          v_subtopic_ids,
          v_micro_ids,
          least(v_tier_need, v_need - coalesce(array_length(v_picked, 1), 0)),
          p_allow_pending,
          v_selected || v_picked,
          v_tier,
          false
        );
        if v_tier = 'hard' then
          v_hard_need := v_hard_need + v_tier_need;
          v_hard_got := v_hard_got + coalesce(array_length(v_tier_pick, 1), 0);
        elsif v_tier = 'medium' then
          v_medium_need := v_medium_need + v_tier_need;
          v_medium_got := v_medium_got + coalesce(array_length(v_tier_pick, 1), 0);
        else
          v_easy_need := v_easy_need + v_tier_need;
          v_easy_got := v_easy_got + coalesce(array_length(v_tier_pick, 1), 0);
        end if;
        v_picked := v_picked || v_tier_pick;
      end loop;
    end if;

    -- (a2) the section's own 4-level scope, any difficulty
    if coalesce(array_length(v_picked, 1), 0) < v_need then
      v_tier_pick := public.jh_pick_questions_soft(
        p_course_id,
        array[v_subject],
        v_topic_ids,
        v_subtopic_ids,
        v_micro_ids,
        v_need - coalesce(array_length(v_picked, 1), 0),
        p_allow_pending,
        v_selected || v_picked,
        null,
        true
      );
      v_from_topic := coalesce(array_length(v_tier_pick, 1), 0);
      v_picked := v_picked || v_tier_pick;
    end if;

    v_section_pick := coalesce(array_length(v_picked, 1), 0);
    v_from_subject := 0;
    v_from_course := 0;

    -- (b) inside the same subject, least-tested first. Questions from earlier
    -- routine days live here, which is exactly the documented backfill.
    if p_backfill and v_section_pick < v_need then
      v_tier_pick := public.jh_pick_questions_soft(
        p_course_id,
        array[v_subject],
        null, null, null,
        v_need - v_section_pick,
        p_allow_pending,
        v_selected || v_picked,
        null,
        true
      );
      v_from_subject := coalesce(array_length(v_tier_pick, 1), 0);
      v_picked := v_picked || v_tier_pick;
      if v_from_subject > 0 then
        v_warnings := v_warnings || jsonb_build_object(
          'code', 'subject_backfill',
          'subject_id', v_subject,
          'count', v_from_subject,
          'message', format('নির্বাচিত স্কোপে যথেষ্ট প্রশ্ন নেই — একই বিষয়ের আগের রুটিনের %sটি প্রশ্ন যোগ হয়েছে', v_from_subject)
        );
      end if;
    end if;

    v_selected := v_selected || v_picked;

    v_alloc := v_alloc || jsonb_build_object(
      'subject_id', v_subject,
      'requested', v_need,
      'achieved', coalesce(array_length(v_picked, 1), 0),
      'from_scope', v_from_topic,
      'from_subject_backfill', v_from_subject,
      'from_course_backfill', v_from_course,
      'topic_ids', v_topic_ids,
      'subtopic_ids', v_subtopic_ids,
      'micro_topic_ids', v_micro_ids
    );
    v_order := v_order || v_picked;
  end loop;

  -- (c) still short of the requested total: widen to the whole course,
  -- least-tested first. This is the last resort that makes "100 questions"
  -- achievable on a young bank; it is always reported.
  v_total := coalesce(array_length(v_order, 1), 0);
  if p_backfill and v_total < v_requested then
    v_course_fill := public.jh_pick_questions_soft(
      p_course_id,
      null, null, null, null,
      v_requested - v_total,
      p_allow_pending,
      v_selected,
      null,
      true
    );
    if coalesce(array_length(v_course_fill, 1), 0) > 0 then
      v_warnings := v_warnings || jsonb_build_object(
        'code', 'course_backfill',
        'count', coalesce(array_length(v_course_fill, 1), 0),
        'message', format('বিষয়ভিত্তিক পুল শেষ — পুরো প্রশ্নব্যাংক থেকে %sটি প্রশ্ন যোগ করা হয়েছে', coalesce(array_length(v_course_fill, 1), 0))
      );
      v_order := v_order || v_course_fill;
      v_total := coalesce(array_length(v_order, 1), 0);
    end if;
  end if;

  -- The one honest failure: nothing at all to build from, or fewer than one.
  if v_total = 0 then
    raise exception 'প্রশ্নব্যাংক খালি — এই কোর্সে কোনো ব্যবহারযোগ্য প্রশ্ন নেই'
      using errcode = 'P0001';
  end if;

  if v_total < v_requested then
    v_warnings := v_warnings || jsonb_build_object(
      'code', 'short_paper',
      'count', v_requested - v_total,
      'message', format('প্রশ্নব্যাংকে মোট %sটি প্রশ্ন আছে — %sটির বদলে %sটি দিয়ে কাগজ তৈরি হয়েছে',
                        v_total, v_requested, v_total)
    );
  end if;

  -- Status accounting, so the admin knows when the paper leans on fallbacks.
  select count(*) into v_pending_used
  from public.questions q
  where q.id = any (v_order)
    and not (q.status = 'approved' and q.is_verified);
  v_approved_used := v_total - v_pending_used;

  if v_pending_used > 0 then
    v_warnings := v_warnings || jsonb_build_object(
      'code', 'pending_used',
      'count', v_pending_used,
      'message', format('অনুমোদিত প্রশ্ন পর্যাপ্ত নয় — %sটি রিভিউ-অপেক্ষমাণ/ড্রাফট প্রশ্ন যোগ হয়েছে', v_pending_used)
    );
  end if;

  -- Difficulty accounting is measured, not assumed.
  select
    count(*) filter (where q.difficulty = 'hard'),
    count(*) filter (where q.difficulty = 'medium'),
    count(*) filter (where q.difficulty = 'easy')
  into v_hard_got, v_medium_got, v_easy_got
  from public.questions q
  where q.id = any (v_order);

  v_positive := round(coalesce(p_total_marks, v_total) / greatest(v_total, 1), 2);

  insert into public.exam_papers (
    schedule_id, course_id, paper_type, title_en, title_bn, question_count,
    duration_minutes, total_marks, positive_marks, negative_marks, composition,
    difficulty_mix, created_by
  ) values (
    p_schedule_id, p_course_id, coalesce(p_paper_type, 'scheduled'),
    coalesce(p_title_en, ''), coalesce(p_title_bn, ''), v_total,
    p_duration_minutes, coalesce(p_total_marks, v_total), v_positive,
    coalesce(p_negative_marks, 0), 
    jsonb_build_object(
      'mode', 'dual_mode',
      'allow_pending', p_allow_pending,
      'requested_total', v_requested,
      'achieved_total', v_total,
      'sections', v_alloc,
      'warnings', v_warnings,
      'status_mix', jsonb_build_object('approved', v_approved_used, 'pending_used', v_pending_used),
      'difficulty', jsonb_build_object(
        'target', jsonb_build_object('hard', v_hard_need, 'medium', v_medium_need, 'easy', v_easy_need),
        'achieved', jsonb_build_object('hard', v_hard_got, 'medium', v_medium_got, 'easy', v_easy_got)
      ),
      'meta', coalesce(p_meta, '{}'::jsonb)
    ),
    null, p_created_by
  ) returning id into v_paper;

  insert into public.exam_questions (paper_id, question_id, position, marks)
  select v_paper, q, row_number() over (order by ord), v_positive
  from unnest(v_order) with ordinality as t(q, ord);

  return jsonb_build_object(
    'paper_id', v_paper,
    'requested_total', v_requested,
    'achieved_total', v_total,
    'approved_used', v_approved_used,
    'pending_used', v_pending_used,
    'sections', v_alloc,
    'warnings', v_warnings,
    'difficulty', jsonb_build_object(
      'target', jsonb_build_object('hard', v_hard_need, 'medium', v_medium_need, 'easy', v_easy_need),
      'achieved', jsonb_build_object('hard', v_hard_got, 'medium', v_medium_got, 'easy', v_easy_got)
    )
  );
end;
$$;

revoke all on function public.jh_question_coverage(uuid, uuid, uuid[], uuid[], uuid[]) from public, anon;
revoke all on function public.jh_pick_questions_soft(uuid, uuid[], uuid[], uuid[], uuid[], integer, boolean, uuid[], text, boolean) from public, anon;
revoke all on function public.jh_build_dual_mode_paper(
  uuid, jsonb, boolean, text, text, integer, numeric, numeric, uuid, jsonb, text, uuid, boolean, jsonb
) from public, anon;

grant execute on function public.jh_question_coverage(uuid, uuid, uuid[], uuid[], uuid[]) to authenticated, service_role;
grant execute on function public.jh_pick_questions_soft(uuid, uuid[], uuid[], uuid[], uuid[], integer, boolean, uuid[], text, boolean) to authenticated, service_role;
grant execute on function public.jh_build_dual_mode_paper(
  uuid, jsonb, boolean, text, text, integer, numeric, numeric, uuid, jsonb, text, uuid, boolean, jsonb
) to authenticated, service_role;
