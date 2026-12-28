-- Opt-in foundations for the advanced builder. No changes to historical exams,
-- original question metadata, or the legacy generation paths.
create table if not exists public.exam_builder_question_review (
  question_id uuid primary key references public.questions(id) on delete restrict,
  source_class text check (source_class in ('previous','editorial')),
  difficulty_class text check (difficulty_class in ('hard','easy')),
  question_version jsonb not null,
  reviewed_by uuid not null references public.profiles(id) on delete restrict,
  reviewed_at timestamptz not null default clock_timestamp(),
  reason text not null check (length(btrim(reason)) between 3 and 1000),
  check (source_class is not null or difficulty_class is not null)
);
alter table public.exam_builder_question_review enable row level security;
alter table public.exam_builder_question_review force row level security;
revoke all on public.exam_builder_question_review from public, anon, authenticated, service_role;

create or replace function public.jh_review_exam_builder_question(
  p_question_id uuid, p_source_class text, p_difficulty_class text, p_reason text
) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare v_old public.exam_builder_question_review; v_q public.questions; v_actor uuid := auth.uid();
begin
  if v_actor is null or not public.jh_has_permission('question.edit') then
    raise exception 'Question review requires question.edit' using errcode='42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) not between 3 and 1000
     or (p_source_class is null and p_difficulty_class is null)
     or (p_source_class is not null and p_source_class not in ('previous','editorial'))
     or (p_difficulty_class is not null and p_difficulty_class not in ('hard','easy')) then
    raise exception 'Invalid classification or reason' using errcode='22023';
  end if;
  select * into v_q from public.questions where id=p_question_id for update;
  if not found then raise exception 'Question not found' using errcode='P0002'; end if;
  if p_source_class='previous' and (
    v_q.source_type <> 'previous'
    or not exists (select 1 from public.evidence_records e where e.question_id=p_question_id
                   and e.match_kind='exact' and e.verified_by is not null
                   and nullif(btrim(e.exam_name),'') is not null
                   and (nullif(btrim(v_q.exam_name),'') is null or lower(btrim(e.exam_name))=lower(btrim(v_q.exam_name))))) then
    raise exception 'Previous-year requires exam name and verified exact evidence' using errcode='23514';
  end if;
  if p_source_class='editorial' and (v_q.source_type='previous' or v_q.question_kind='exact_pyq') then
    raise exception 'Previous-year metadata must be reviewed before assigning editorial' using errcode='23514';
  end if;
  select * into v_old from public.exam_builder_question_review where question_id=p_question_id;
  insert into public.exam_builder_question_review(question_id,source_class,difficulty_class,question_version,reviewed_by,reviewed_at,reason)
    values(p_question_id,p_source_class,p_difficulty_class,to_jsonb(v_q),v_actor,clock_timestamp(),btrim(p_reason))
  on conflict(question_id) do update set source_class=excluded.source_class,difficulty_class=excluded.difficulty_class,
    question_version=excluded.question_version,reviewed_by=excluded.reviewed_by,reviewed_at=excluded.reviewed_at,reason=excluded.reason;
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,details)
    values(v_actor,'exam_builder.question_review','question',p_question_id::text,
      jsonb_build_object('previous',to_jsonb(v_old),'source_class',p_source_class,
        'difficulty_class',p_difficulty_class,'reason',btrim(p_reason)));
end;
$$;
revoke all on function public.jh_review_exam_builder_question(uuid,text,text,text) from public,anon;
grant execute on function public.jh_review_exam_builder_question(uuid,text,text,text) to authenticated;

-- Current source evidence must still be valid when inventory is read. This
-- prevents a stale review from certifying a later metadata change.
create or replace function public.jh_exam_builder_source_class(p_question_id uuid)
returns text language sql stable security definer set search_path=public,pg_temp as $$
  select case
    when r.question_version = to_jsonb(q) and r.source_class='previous' and q.source_type='previous'
      and exists (
        select 1 from public.evidence_records e where e.question_id=q.id and e.match_kind='exact' and e.verified_by is not null
          and nullif(btrim(e.exam_name),'') is not null
          and (nullif(btrim(q.exam_name),'') is null or lower(btrim(e.exam_name))=lower(btrim(q.exam_name))))
      then 'previous'
    when r.question_version = to_jsonb(q) and r.source_class='editorial' and q.source_type <> 'previous' and q.question_kind <> 'exact_pyq' then 'editorial'
    else null end
  from public.questions q left join public.exam_builder_question_review r on r.question_id=q.id where q.id=p_question_id;
$$;
revoke all on function public.jh_exam_builder_source_class(uuid) from public,anon,authenticated,service_role;

-- Read-only counts. Manual sections must have non-overlapping subjects and a
-- complete 100-question allocation; auto is scoped strictly to published plan
-- topics/subtopics, never unrelated subjects. No question text or key is sent.
create or replace function public.jh_exam_builder_inventory(
  p_course_id uuid, p_plan_id uuid, p_date date, p_sections jsonb default null
) returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare
  v_s jsonb; v_subj uuid; v_topics uuid[]; v_subtopics uuid[]; v_count int; v_prev int; v_hard int;
  v_seen uuid[] := '{}'; v_total int := 0; v_result jsonb := '[]'::jsonb; v_counts jsonb;
begin
  if auth.uid() is null or not public.jh_has_permission('exam.publish') then
    raise exception 'Exam inventory requires exam.publish' using errcode='42501';
  end if;
  if p_course_id is null or p_date is null then raise exception 'Course and date required' using errcode='22023'; end if;
  if p_sections is not null then
    if jsonb_typeof(p_sections) <> 'array' or jsonb_array_length(p_sections) <> 3 then
      raise exception 'Exactly three sections required' using errcode='22023';
    end if;
    for v_s in select value from jsonb_array_elements(p_sections) loop
      v_subj := nullif(v_s->>'subject_id','')::uuid;
      v_count := (v_s->>'count')::int; v_prev := (v_s->>'previous_max')::int; v_hard := (v_s->>'hard_count')::int;
      if v_subj is null or v_subj=any(v_seen) or v_count is null or v_count < 1 or v_count > 100
        or v_prev is null or v_prev < 0 or v_prev > v_count or v_hard is null or v_hard < 0 or v_hard > v_count
        or not exists(select 1 from public.subjects where id=v_subj and course_id=p_course_id) then
        raise exception 'Invalid or duplicate section' using errcode='22023';
      end if;
      if jsonb_typeof(v_s->'topic_ids') is distinct from 'array' or jsonb_typeof(v_s->'subtopic_ids') is distinct from 'array' then
        raise exception 'Topic and subtopic arrays required' using errcode='22023';
      end if;
      v_topics := array(select distinct value::uuid from jsonb_array_elements_text(v_s->'topic_ids'));
      v_subtopics := array(select distinct value::uuid from jsonb_array_elements_text(v_s->'subtopic_ids'));
      if exists(select 1 from unnest(v_topics) t(id) where not exists(select 1 from public.topics where id=t.id and subject_id=v_subj))
         or exists(select 1 from unnest(v_subtopics) st(id) where not exists(select 1 from public.subtopics x
           join public.topics t on t.id=x.topic_id where x.id=st.id and t.subject_id=v_subj and (cardinality(v_topics)=0 or t.id=any(v_topics)))) then
        raise exception 'Topic or subtopic does not belong to the section' using errcode='22023';
      end if;
      select jsonb_build_object('available',count(*),'ready',count(*) filter(where src is not null and diff is not null),
        'previous_hard',count(*) filter(where src='previous' and diff='hard'),
        'previous_easy',count(*) filter(where src='previous' and diff='easy'),
        'editorial_hard',count(*) filter(where src='editorial' and diff='hard'),
        'editorial_easy',count(*) filter(where src='editorial' and diff='easy'),
        'unreviewed',count(*) filter(where src is null or diff is null)) into v_counts
      from (select public.jh_exam_builder_source_class(q.id) src,case when r.question_version=to_jsonb(q) then r.difficulty_class end diff
        from public.questions q left join public.exam_builder_question_review r on r.question_id=q.id
        where q.course_id=p_course_id and q.subject_id=v_subj and q.status='approved' and q.is_verified and q.archived_at is null
          and (cardinality(v_topics)=0 or q.topic_id=any(v_topics))
          and (cardinality(v_subtopics)=0 or q.subtopic_id=any(v_subtopics))) pool;
      v_seen := array_append(v_seen,v_subj); v_total := v_total + v_count;
      v_result := v_result || jsonb_build_array(v_counts || jsonb_build_object('subject_id',v_subj,'requested',v_count,'previous_max',v_prev,'hard_count',v_hard));
    end loop;
    if v_total <> 100 then raise exception 'Manual allocation must total 100' using errcode='22023'; end if;
    return jsonb_build_object('mode','manual','sections',v_result);
  end if;
  if p_plan_id is null or not exists(select 1 from public.routine_plans where id=p_plan_id and course_id=p_course_id) then
    raise exception 'Select a routine plan in this course' using errcode='22023';
  end if;
  with scope as (
    select q.id, public.jh_exam_builder_source_class(q.id) src, case when rev.question_version=to_jsonb(q) then rev.difficulty_class end diff,
      bool_or(r.routine_date=p_date) today
    from public.questions q join public.routines r on r.course_id=q.course_id and r.subject_id=q.subject_id
      and r.plan_id=p_plan_id and r.status='published' and r.routine_date<=p_date
      and ((cardinality(r.topic_ids)>0 and q.topic_id=any(r.topic_ids)) or (cardinality(r.topic_ids)=0 and (r.topic_id is null or r.topic_id=q.topic_id)))
      and ((cardinality(r.subtopic_ids)>0 and q.subtopic_id=any(r.subtopic_ids)) or
        (cardinality(r.subtopic_ids)=0 and (r.subtopic_id is null or r.subtopic_id=q.subtopic_id)))
    left join public.exam_builder_question_review rev on rev.question_id=q.id
    where q.course_id=p_course_id and q.status='approved' and q.is_verified and q.archived_at is null
    group by q.id,rev.difficulty_class,rev.question_version
  ), counts as (
    select case when today then 'today' else 'earlier' end scope, count(*) available,
      count(*) filter(where src is not null and diff is not null) ready,
      count(*) filter(where src='previous' and diff='hard') previous_hard,
      count(*) filter(where src='previous' and diff='easy') previous_easy,
      count(*) filter(where src='editorial' and diff='hard') editorial_hard,
      count(*) filter(where src='editorial' and diff='easy') editorial_easy,
      count(*) filter(where src is null or diff is null) unreviewed
    from scope group by today
  )
  select coalesce(jsonb_agg(to_jsonb(counts) order by scope desc),'[]'::jsonb) into v_result from counts;
  return jsonb_build_object('mode','automatic','scopes',v_result);
end;
$$;
revoke all on function public.jh_exam_builder_inventory(uuid,uuid,date,jsonb) from public,anon;
grant execute on function public.jh_exam_builder_inventory(uuid,uuid,date,jsonb) to authenticated;

-- Seed initial review records only for existing staff-verified questions that
-- already carry explicit hard/easy difficulty and valid source evidence.
insert into public.exam_builder_question_review (
  question_id, source_class, difficulty_class, question_version, reviewed_by, reviewed_at, reason
)
select
  q.id,
  case
    when q.source_type = 'previous' and exists (
      select 1 from public.evidence_records e
      where e.question_id = q.id and e.match_kind = 'exact' and e.verified_by is not null
        and nullif(btrim(e.exam_name), '') is not null
        and (nullif(btrim(q.exam_name), '') is null or lower(btrim(e.exam_name)) = lower(btrim(q.exam_name)))
    ) then 'previous'
    when q.source_type <> 'previous' and q.question_kind <> 'exact_pyq' then 'editorial'
    else null
  end as source_class,
  q.difficulty as difficulty_class,
  to_jsonb(q) as question_version,
  q.verified_by as reviewed_by,
  coalesce(q.verified_at, q.updated_at, clock_timestamp()) as reviewed_at,
  'প্রশ্নব্যাংকে পূর্ব-যাচাইকৃত উৎস ও কঠিনতা থেকে সংরক্ষিত'
from public.questions q
where q.status = 'approved'
  and q.is_verified
  and q.archived_at is null
  and q.verified_by is not null
  and q.difficulty in ('hard', 'easy')
  and (
    (q.source_type = 'previous' and exists (
      select 1 from public.evidence_records e
      where e.question_id = q.id and e.match_kind = 'exact' and e.verified_by is not null
        and nullif(btrim(e.exam_name), '') is not null
        and (nullif(btrim(q.exam_name), '') is null or lower(btrim(e.exam_name)) = lower(btrim(q.exam_name)))
    ))
    or (q.source_type <> 'previous' and q.question_kind <> 'exact_pyq')
  )
on conflict (question_id) do nothing;
