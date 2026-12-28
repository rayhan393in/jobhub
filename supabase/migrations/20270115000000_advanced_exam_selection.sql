-- Staged server-side selection. This function only previews and never writes a
-- paper or changes a schedule. It deliberately fails closed on unreviewed data.
create or replace function public.jh_preview_advanced_exam(
  p_course_id uuid, p_plan_id uuid, p_date date, p_sections jsonb default null
) returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare
  v_inventory jsonb; v_scope jsonb; v_scopes jsonb; v_mode text;
  v_subject uuid; v_topics uuid[]; v_subtopics uuid[];
  v_count int; v_hard int; v_easy int; v_prev_cap int; v_candidates jsonb; v_items jsonb := '[]'::jsonb;
  v_ph int; v_pe int; v_eh int; v_ee int; v_tph int; v_tpe int; v_teh int; v_tee int;
  v_i int; v_j int; v_try_hard int; v_best_hard int; v_best_i int; v_best_j int; v_best_today int; v_best_prev int; v_best_distance int; v_today int;
  v_pick jsonb; v_n int;
begin
  if auth.uid() is null or not public.jh_has_permission('exam.publish') then
    raise exception 'Exam preview requires exam.publish' using errcode='42501';
  end if;
  -- Reuse all course, plan, date, taxonomy and manual-allocation validation.
  v_inventory := public.jh_exam_builder_inventory(p_course_id,p_plan_id,p_date,p_sections);
  if p_sections is null then
    v_mode := 'automatic';
    v_scopes := jsonb_build_array(jsonb_build_object('count',100,'hard_count',70,'previous_max',60));
  else
    v_mode := 'manual'; v_scopes := p_sections;
  end if;
  for v_scope in select value from jsonb_array_elements(v_scopes) loop
    v_count := (v_scope->>'count')::int;
    v_hard := (v_scope->>'hard_count')::int;
    v_easy := v_count-v_hard;
    v_prev_cap := (v_scope->>'previous_max')::int;
    v_subject := nullif(v_scope->>'subject_id','')::uuid;
    v_topics := case when v_mode='manual' then array(select value::uuid from jsonb_array_elements_text(v_scope->'topic_ids')) else '{}'::uuid[] end;
    v_subtopics := case when v_mode='manual' then array(select value::uuid from jsonb_array_elements_text(v_scope->'subtopic_ids')) else '{}'::uuid[] end;

    -- Exactly the selected manual scope or a published routine topic up to the
    -- requested day. A question matching today's scope is never treated as old.
    -- Recent-paper usage and topic usage break ties without widening scope.
    with recent_items as materialized (
      select eq.question_id,pq.topic_id from public.exam_questions eq
      join public.exam_papers ep on ep.id=eq.paper_id
      join public.exam_schedules es on es.id=ep.schedule_id
      join public.questions pq on pq.id=eq.question_id
      where es.course_id=p_course_id and es.starts_at>=clock_timestamp()-interval '30 days' and es.starts_at<clock_timestamp()
    ), question_usage as (
      select question_id,count(*) n from recent_items group by question_id
    ), topic_usage as (
      select topic_id,count(*) n from recent_items where topic_id is not null group by topic_id
    )
    select coalesce(jsonb_agg(to_jsonb(x) order by x.today desc,x.topic_recent,x.question_recent,
      case when nullif(current_setting('jh.builder_regeneration_seed',true),'') is null then x.id::text
        else md5(x.id::text || current_setting('jh.builder_regeneration_seed',true)) end,x.id),'[]'::jsonb)
    into v_candidates from (
      select q.id,q.subject_id,q.topic_id,q.subtopic_id,q.statement,q.statement_bn,
        q.option_a,q.option_b,q.option_c,q.option_d,q.correct_option,q.explanation,
        coalesce(nullif(btrim(q.exam_name),''), (select e.exam_name from public.evidence_records e where e.question_id=q.id and e.match_kind='exact' and e.verified_by is not null order by e.created_at desc limit 1)) as exam_name,
        q.source_title,q.source,
        public.jh_exam_builder_source_class(q.id) as source_class,
        rev.difficulty_class as difficulty_class,
        case when v_mode='automatic' then exists (
          select 1 from public.routines r where r.course_id=q.course_id and r.plan_id=p_plan_id and r.status='published'
          and r.routine_date=p_date and r.subject_id=q.subject_id
          and ((cardinality(r.topic_ids)>0 and q.topic_id=any(r.topic_ids)) or (cardinality(r.topic_ids)=0 and (r.topic_id is null or r.topic_id=q.topic_id)))
          and ((cardinality(r.subtopic_ids)>0 and q.subtopic_id=any(r.subtopic_ids)) or (cardinality(r.subtopic_ids)=0 and (r.subtopic_id is null or r.subtopic_id=q.subtopic_id)))
        ) else true end as today,
        coalesce(qu.n,0) as question_recent, coalesce(tu.n,0) as topic_recent
      from public.questions q join public.exam_builder_question_review rev on rev.question_id=q.id and rev.question_version=to_jsonb(q)
      left join question_usage qu on qu.question_id=q.id left join topic_usage tu on tu.topic_id=q.topic_id
      where q.course_id=p_course_id and q.status='approved' and q.is_verified and q.archived_at is null
        and rev.difficulty_class in ('hard','easy') and public.jh_exam_builder_source_class(q.id) in ('previous','editorial')
        and ((v_mode='manual' and q.subject_id=v_subject and (cardinality(v_topics)=0 or q.topic_id=any(v_topics))
          and (cardinality(v_subtopics)=0 or q.subtopic_id=any(v_subtopics)))
        or (v_mode='automatic' and exists (
          select 1 from public.routines r where r.course_id=q.course_id and r.plan_id=p_plan_id and r.status='published'
          and r.routine_date<=p_date and r.subject_id=q.subject_id
          and ((cardinality(r.topic_ids)>0 and q.topic_id=any(r.topic_ids)) or (cardinality(r.topic_ids)=0 and (r.topic_id is null or r.topic_id=q.topic_id)))
          and ((cardinality(r.subtopic_ids)>0 and q.subtopic_id=any(r.subtopic_ids)) or (cardinality(r.subtopic_ids)=0 and (r.subtopic_id is null or r.subtopic_id=q.subtopic_id)))
        )))
    ) x;
    select count(*) filter(where x->>'source_class'='previous' and x->>'difficulty_class'='hard'),
      count(*) filter(where x->>'source_class'='previous' and x->>'difficulty_class'='easy'),
      count(*) filter(where x->>'source_class'='editorial' and x->>'difficulty_class'='hard'),
      count(*) filter(where x->>'source_class'='editorial' and x->>'difficulty_class'='easy'),
      count(*) filter(where x->>'source_class'='previous' and x->>'difficulty_class'='hard' and (x->>'today')::boolean),
      count(*) filter(where x->>'source_class'='previous' and x->>'difficulty_class'='easy' and (x->>'today')::boolean),
      count(*) filter(where x->>'source_class'='editorial' and x->>'difficulty_class'='hard' and (x->>'today')::boolean),
      count(*) filter(where x->>'source_class'='editorial' and x->>'difficulty_class'='easy' and (x->>'today')::boolean)
    into v_ph,v_pe,v_eh,v_ee,v_tph,v_tpe,v_teh,v_tee from jsonb_array_elements(v_candidates) x;

    -- Every selected question has reviewed source and difficulty. Automatic
    -- mode prioritizes today's scope, then the closest achievable 70/30 split,
    -- then previous-year up to 60. Manual difficulty targets remain exact.
    v_best_i := null; v_best_j := null; v_best_today := -1; v_best_prev := -1; v_best_distance := 101;
    for v_try_hard in 0..v_count loop
      if v_mode='manual' and v_try_hard<>v_hard then continue; end if;
      for v_i in 0..v_try_hard loop
        for v_j in 0..(v_count-v_try_hard) loop
          if v_i<=v_ph and v_j<=v_pe and v_i+v_j<=v_prev_cap
            and v_try_hard-v_i<=v_eh and v_count-v_try_hard-v_j<=v_ee then
            v_today := least(v_i,v_tph)+least(v_j,v_tpe)+least(v_try_hard-v_i,v_teh)+least(v_count-v_try_hard-v_j,v_tee);
            if v_today>v_best_today or (v_today=v_best_today and abs(v_try_hard-v_hard)<v_best_distance)
              or (v_today=v_best_today and abs(v_try_hard-v_hard)=v_best_distance and v_i+v_j>v_best_prev)
              or (v_today=v_best_today and abs(v_try_hard-v_hard)=v_best_distance and v_i+v_j=v_best_prev and v_try_hard>v_best_hard) then
              v_best_i:=v_i; v_best_j:=v_j; v_best_hard:=v_try_hard;
              v_best_today:=v_today; v_best_prev:=v_i+v_j; v_best_distance:=abs(v_try_hard-v_hard);
            end if;
          end if;
        end loop;
      end loop;
    end loop;
    if v_best_i is null then
      return jsonb_build_object('valid',false,'mode',v_mode,'inventory',v_inventory,
        'reason','Insufficient reviewed questions for source and difficulty targets','required',v_count,
        'subject_id',v_subject,'reviewed_available',jsonb_array_length(v_candidates));
    end if;
    -- Candidate list was already ordered by current day, recent topic use and
    -- recent question use. A row can belong to exactly one source/difficulty.
    select coalesce(jsonb_agg(value order by ord),'[]'::jsonb) into v_pick from (
      select value, ord, row_number() over (partition by value->>'source_class',value->>'difficulty_class' order by ord) rn
      from jsonb_array_elements(v_candidates) with ordinality c(value,ord)
    ) ranked where rn <= case
      when value->>'source_class'='previous' and value->>'difficulty_class'='hard' then v_best_i
      when value->>'source_class'='previous' and value->>'difficulty_class'='easy' then v_best_j
      when value->>'source_class'='editorial' and value->>'difficulty_class'='hard' then v_best_hard-v_best_i
      else v_count-v_best_hard-v_best_j end;
    v_n := jsonb_array_length(v_pick);
    if v_n<>v_count then raise exception 'Question selection is incomplete' using errcode='P0001'; end if;
    v_items := v_items || v_pick;
  end loop;
  if jsonb_array_length(v_items) <> 100 or (select count(distinct value->>'id') from jsonb_array_elements(v_items))<>100 then
    raise exception 'Question selection must contain 100 distinct questions' using errcode='P0001';
  end if;
  return jsonb_build_object('valid',true,'mode',v_mode,'inventory',v_inventory,'items',v_items);
end;
$$;
revoke all on function public.jh_preview_advanced_exam(uuid,uuid,date,jsonb) from public,anon;
grant execute on function public.jh_preview_advanced_exam(uuid,uuid,date,jsonb) to authenticated;

-- Private idempotency ledger for explicit regeneration requests. Replayed keys
-- never overwrite a newer paper, even if another administrator has edited it.
create table if not exists public.exam_builder_regeneration_requests (
  schedule_id uuid not null references public.exam_schedules(id) on delete restrict,
  request_key uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(schedule_id,request_key)
);
alter table public.exam_builder_regeneration_requests enable row level security;
alter table public.exam_builder_regeneration_requests force row level security;
revoke all on public.exam_builder_regeneration_requests from public,anon,authenticated,service_role;

-- Persist a complete selected paper only on a future V2 draft. The schedule row
-- serializes generation requests. Publishing is deliberately blocked until the
-- V2 worker, scheduler and publication-validation workflow are production ready.
drop function if exists public.jh_save_advanced_exam_draft(uuid,jsonb);
create or replace function public.jh_save_advanced_exam_draft(
  p_schedule_id uuid, p_sections jsonb default null, p_request_key uuid default null
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_s public.exam_schedules; v_preview jsonb; v_ids uuid[]; v_paper public.exam_papers;
  v_count integer; v_old_ids uuid[]; v_mode text; v_previous_seed text; v_timing jsonb;
begin
  if auth.uid() is null or not public.jh_has_permission('exam.publish') then
    raise exception 'Exam generation requires exam.publish' using errcode='42501';
  end if;
  select * into v_s from public.exam_schedules where id=p_schedule_id for update;
  if not found then raise exception 'Schedule not found' using errcode='P0002'; end if;
  if v_s.status not in ('draft','published') or v_s.question_count<>100
    or v_s.starts_at<=clock_timestamp() or v_s.source_routine_day is null
    or exists(select 1 from public.exam_attempts where schedule_id=v_s.id) then
    raise exception 'A future 100-question V2 draft without attempts is required' using errcode='22023';
  end if;
  if p_request_key is not null and exists(select 1 from public.exam_builder_regeneration_requests
      where schedule_id=v_s.id and request_key=p_request_key) then
    v_preview:=public.jh_get_advanced_exam_draft(v_s.id);
    return jsonb_build_object('valid',v_preview->'valid','schedule_id',v_s.id,'paper_id',v_preview->'paper_id',
      'unchanged',true,'replayed',true,'preview',v_preview);
  end if;
  -- Lock all existing routine rows so an edit cannot change the selected scope
  -- while this transaction builds. Explicit manual sections do not use them.
  if p_sections is null then
    perform 1 from public.routines where course_id=v_s.course_id and plan_id=v_s.source_plan_id
      and routine_date<=v_s.source_routine_day order by id for share;
  end if;
  v_previous_seed:=current_setting('jh.builder_regeneration_seed',true);
  perform set_config('jh.builder_regeneration_seed',coalesce(p_request_key::text,''),true);
  v_preview := public.jh_preview_advanced_exam(v_s.course_id,v_s.source_plan_id,v_s.source_routine_day,p_sections);
  perform set_config('jh.builder_regeneration_seed',coalesce(v_previous_seed,''),true);
  if coalesce((v_preview->>'valid')::boolean,false) is not true then return v_preview; end if;
  v_mode := v_preview->>'mode';
  v_ids := array(select (value->>'id')::uuid from jsonb_array_elements(v_preview->'items'));
  -- Re-check the exact records after locking them. Question edits and reviews
  -- acquire a conflicting row lock; stale or withdrawn evidence fails closed.
  perform 1 from public.questions where id=any(v_ids) order by id for share;
  perform 1 from public.evidence_records where question_id=any(v_ids) order by id for share;
  if exists (
    select 1 from jsonb_array_elements(v_preview->'items') i
    left join public.questions q on q.id=(i->>'id')::uuid
    left join public.exam_builder_question_review r on r.question_id=q.id
    where q.id is null or q.status<>'approved' or not q.is_verified or q.archived_at is not null
      or r.question_version is distinct from to_jsonb(q)
      or r.difficulty_class is distinct from i->>'difficulty_class'
      or public.jh_exam_builder_source_class(q.id) is distinct from i->>'source_class'
  ) then raise exception 'Question review changed during generation; retry' using errcode='40001'; end if;
  if clock_timestamp()>=v_s.starts_at then raise exception 'Exam start reached' using errcode='42501'; end if;
  if v_s.lifecycle_version<>2 or v_s.status<>'draft' then
    v_timing := public.jh_routine_day_timing_v2(v_s.source_routine_day, v_s.duration_minutes);
    update public.exam_schedules
       set lifecycle_version = 2,
           status = 'draft',
           starts_at = (v_timing->>'startsAt')::timestamptz,
           ends_at = (v_timing->>'endsAt')::timestamptz,
           result_release_at = (v_timing->>'resultReleaseAt')::timestamptz,
           settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('source', 'advanced_builder'),
           updated_at = clock_timestamp()
     where id = v_s.id
     returning * into v_s;
  end if;
  select count(*) into v_count from public.exam_papers where schedule_id=v_s.id;
  if v_count>1 then raise exception 'Draft has multiple papers and requires manual review' using errcode='22023'; end if;
  select * into v_paper from public.exam_papers where schedule_id=v_s.id for update;
  if v_paper.id is not null then
    select array_agg(question_id order by position) into v_old_ids from public.exam_questions where paper_id=v_paper.id;
    if (v_paper.composition ? 'advanced_builder') and v_old_ids=v_ids and coalesce(v_paper.composition->'sections','null'::jsonb) = coalesce(p_sections,'null'::jsonb) then
      if p_request_key is not null then insert into public.exam_builder_regeneration_requests(schedule_id,request_key) values(v_s.id,p_request_key); end if;
      return jsonb_build_object('valid',true,'schedule_id',v_s.id,'paper_id',v_paper.id,'unchanged',true,'preview',v_preview);
    end if;
    insert into public.exam_paper_versions(schedule_id,paper_id,course_id,version_no,question_count,composition,questions,reason_bn,created_by)
      select v_s.id,v_paper.id,v_s.course_id,coalesce((select max(version_no) from public.exam_paper_versions where schedule_id=v_s.id),0)+1,
        v_paper.question_count,v_paper.composition,
        coalesce((select jsonb_agg(jsonb_build_object('question_id',eq.question_id,'position',eq.position,'marks',eq.marks,'content',to_jsonb(q)) order by eq.position)
          from public.exam_questions eq join public.questions q on q.id=eq.question_id where eq.paper_id=v_paper.id),'[]'::jsonb),
        'পুনরায় তৈরি করার আগের ড্রাফট',auth.uid();
    delete from public.exam_questions where paper_id=v_paper.id;
    update public.exam_papers set composition=jsonb_build_object('advanced_builder',v_mode,'sections',p_sections),
      difficulty_mix=jsonb_build_object('hard', (select count(*) from jsonb_array_elements(v_preview->'items') q where q->>'difficulty_class'='hard'), 'easy', (select count(*) from jsonb_array_elements(v_preview->'items') q where q->>'difficulty_class'='easy')),
      question_count=100,duration_minutes=v_s.duration_minutes,total_marks=v_s.total_marks,
      positive_marks=v_s.positive_marks,negative_marks=v_s.negative_marks where id=v_paper.id;
  else
    insert into public.exam_papers(schedule_id,course_id,paper_type,title_en,title_bn,question_count,duration_minutes,
      total_marks,positive_marks,negative_marks,composition,difficulty_mix,created_by)
    values(v_s.id,v_s.course_id,'scheduled',v_s.title_en,v_s.title_bn,100,v_s.duration_minutes,
      v_s.total_marks,v_s.positive_marks,v_s.negative_marks,jsonb_build_object('advanced_builder',v_mode,'sections',p_sections),
      jsonb_build_object('hard', (select count(*) from jsonb_array_elements(v_preview->'items') q where q->>'difficulty_class'='hard'), 'easy', (select count(*) from jsonb_array_elements(v_preview->'items') q where q->>'difficulty_class'='easy')),auth.uid()) returning * into v_paper;
  end if;
  insert into public.exam_questions(paper_id,question_id,position,marks)
    select v_paper.id,id,ord::smallint,v_s.positive_marks from unnest(v_ids) with ordinality t(id,ord);
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,details)
    values(auth.uid(),'exam_builder.draft_save','exam_schedule',v_s.id::text,
      jsonb_build_object('paper_id',v_paper.id,'mode',v_mode,'count',100));
  if p_request_key is not null then insert into public.exam_builder_regeneration_requests(schedule_id,request_key) values(v_s.id,p_request_key); end if;
  return jsonb_build_object('valid',true,'schedule_id',v_s.id,'paper_id',v_paper.id,'unchanged',false,'status',v_s.status,'preview',v_preview);
end;
$$;
revoke all on function public.jh_save_advanced_exam_draft(uuid,jsonb,uuid) from public,anon;
grant execute on function public.jh_save_advanced_exam_draft(uuid,jsonb,uuid) to authenticated;

-- Prevent existing legacy publish buttons from rebuilding a different paper or
-- publishing without going through jh_publish_advanced_exam_draft preflight.
create or replace function public.jh_block_advanced_exam_publication()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if old.status='draft' and new.status='published' and exists (
    select 1 from public.exam_papers p where p.schedule_id=old.id and p.composition ? 'advanced_builder'
  ) and coalesce(current_setting('jh.advanced_publish_authorized', true), '') <> old.id::text then
    raise exception 'Advanced exam publication is not enabled yet' using errcode='42501';
  end if;
  return new;
end;
$$;
drop trigger if exists jh_block_advanced_exam_publication on public.exam_schedules;
create trigger jh_block_advanced_exam_publication before update of status on public.exam_schedules
for each row execute function public.jh_block_advanced_exam_publication();
revoke all on function public.jh_block_advanced_exam_publication() from public,anon,authenticated,service_role;
