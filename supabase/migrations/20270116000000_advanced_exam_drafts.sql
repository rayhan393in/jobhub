-- Serialize creation with legacy schedule insertions whenever a V2 routine exam
-- is involved. Existing legacy duplicates are not rewritten or constrained.
create or replace function public.jh_guard_advanced_routine_slot()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.kind='daily_live' and new.source_routine_day is not null
     and new.status not in ('archived','cancelled') then
    perform 1 from public.courses where id=new.course_id for no key update;
    if exists (select 1 from public.exam_schedules e where e.course_id=new.course_id
      and e.kind='daily_live' and e.source_plan_id is not distinct from new.source_plan_id
      and e.source_routine_day=new.source_routine_day and e.status not in ('archived','cancelled')
      and e.id is distinct from new.id and (new.lifecycle_version=2 or e.lifecycle_version=2)) then
      raise exception 'A routine exam already exists for this course, plan and date' using errcode='23505';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists jh_guard_advanced_routine_slot on public.exam_schedules;
create trigger jh_guard_advanced_routine_slot before insert or update of course_id,kind,source_plan_id,source_routine_day,status,lifecycle_version
on public.exam_schedules for each row execute function public.jh_guard_advanced_routine_slot();
revoke all on function public.jh_guard_advanced_routine_slot() from public,anon,authenticated,service_role;

-- A new draft and its paper are one transaction. Insufficient reviewed source /
-- difficulty evidence returns a preview failure before creating any record.
create or replace function public.jh_create_advanced_exam_draft(
  p_course_id uuid,p_plan_id uuid,p_date date,p_sections jsonb default null
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_preview jsonb; v_timing jsonb; v_id uuid; v_result jsonb;
begin
  if auth.uid() is null or not public.jh_has_permission('exam.publish') then
    raise exception 'Exam generation requires exam.publish' using errcode='42501';
  end if;
  if p_course_id is null or p_date is null or not exists(select 1 from public.courses where id=p_course_id and status='published') then
    raise exception 'A published course and date are required' using errcode='22023';
  end if;
  if p_plan_id is not null and not exists(select 1 from public.routine_plans where id=p_plan_id and course_id=p_course_id) then
    raise exception 'Routine plan does not belong to course' using errcode='22023';
  end if;
  v_timing := public.jh_routine_day_timing_v2(p_date,60);
  if (v_timing->>'startsAt')::timestamptz <= clock_timestamp() then
    raise exception 'Draft exam start must be in the future' using errcode='22023';
  end if;
  -- The course-row lock is also taken by the schedule guard. Take it before
  -- the check so repeated requests cannot both create a routine-day exam.
  perform 1 from public.courses where id=p_course_id for no key update;
  if exists(select 1 from public.exam_schedules where course_id=p_course_id and kind='daily_live'
      and source_plan_id is not distinct from p_plan_id and source_routine_day=p_date
      and status not in ('archived','cancelled')) then
    raise exception 'A routine exam already exists for this course, plan and date' using errcode='23505';
  end if;
  v_preview:=public.jh_preview_advanced_exam(p_course_id,p_plan_id,p_date,p_sections);
  if coalesce((v_preview->>'valid')::boolean,false) is not true then return v_preview; end if;
  insert into public.exam_schedules(course_id,kind,exam_kind,title_en,title_bn,starts_at,ends_at,result_release_at,
    duration_minutes,question_count,total_marks,positive_marks,negative_marks,status,lifecycle_version,
    source_plan_id,source_routine_day,created_by,settings)
  values(p_course_id,'daily_live','daily','Daily live exam — '||p_date::text,'দৈনিক লাইভ পরীক্ষা — '||public.jh_bn_digits(to_char(p_date,'DD/MM/YYYY')),
    (v_timing->>'startsAt')::timestamptz,(v_timing->>'endsAt')::timestamptz,(v_timing->>'resultReleaseAt')::timestamptz,
    60,100,100,1,coalesce((select negative_marks from public.daily_exam_config where course_id=p_course_id),0.5),
    'draft',2,p_plan_id,p_date,auth.uid(),jsonb_build_object('source','advanced_builder')) returning id into v_id;
  v_result := public.jh_save_advanced_exam_draft(v_id,p_sections);
  if coalesce((v_result->>'valid')::boolean,false) is not true then
    raise exception 'Availability changed during draft creation; retry' using errcode='40001';
  end if;
  return v_result || jsonb_build_object('created',true);
end;
$$;
revoke all on function public.jh_create_advanced_exam_draft(uuid,uuid,date,jsonb) from public,anon;
grant execute on function public.jh_create_advanced_exam_draft(uuid,uuid,date,jsonb) to authenticated;

-- Shared preview of the actual saved paper, not a newly generated selection.
create or replace function public.jh_get_advanced_exam_draft(p_schedule_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_s public.exam_schedules; v_p public.exam_papers; v_items jsonb;
begin
  if auth.uid() is null or not public.jh_has_permission('exam.publish') then
    raise exception 'Exam preview requires exam.publish' using errcode='42501';
  end if;
  select * into v_s from public.exam_schedules where id=p_schedule_id;
  if not found then raise exception 'V2 draft not found' using errcode='P0002'; end if;
  select * into v_p from public.exam_papers where schedule_id=v_s.id order by created_at desc,id desc limit 1;
  if not found then raise exception 'Advanced paper not found' using errcode='P0002'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'position',eq.position,'statement',q.statement,
    'statement_bn',q.statement_bn,'option_a',q.option_a,'option_b',q.option_b,'option_c',q.option_c,'option_d',q.option_d,
    'correct_option',q.correct_option,'explanation',q.explanation,
    'exam_name',coalesce(nullif(btrim(q.exam_name),''), (select e.exam_name from public.evidence_records e where e.question_id=q.id and e.match_kind='exact' and e.verified_by is not null order by e.created_at desc limit 1)),
    'source_title',q.source_title,
    'source_class',coalesce(public.jh_exam_builder_source_class(q.id), case when q.source_type='previous' then 'previous' else 'editorial' end),
    'difficulty_class',coalesce(case when r.question_version=to_jsonb(q) then r.difficulty_class end, case when q.difficulty in ('hard','easy') then q.difficulty else 'easy' end),
    'subject_id',q.subject_id,'topic_id',q.topic_id,'subtopic_id',q.subtopic_id) order by eq.position),'[]'::jsonb)
    into v_items from public.exam_questions eq join public.questions q on q.id=eq.question_id
    left join public.exam_builder_question_review r on r.question_id=q.id where eq.paper_id=v_p.id;
  return jsonb_build_object('valid',jsonb_array_length(v_items)=100,'mode',coalesce(v_p.composition->>'advanced_builder','automatic'),
    'items',v_items,'schedule_id',v_s.id,'paper_id',v_p.id,'status',v_s.status,'lifecycle_version',v_s.lifecycle_version,
    'editable',v_s.status in ('draft','published') and clock_timestamp()<v_s.starts_at and not exists(select 1 from public.exam_attempts where schedule_id=v_s.id));
end;
$$;
revoke all on function public.jh_get_advanced_exam_draft(uuid) from public,anon;
grant execute on function public.jh_get_advanced_exam_draft(uuid) to authenticated;

-- Suggest replacements only within the paper's original scope, preserving
-- BOTH the selected question's source and difficulty bucket.
create or replace function public.jh_advanced_replacement_candidates(p_schedule_id uuid,p_question_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_s public.exam_schedules; v_p public.exam_papers; v_old public.questions; v_source text; v_diff text; v_items jsonb;
begin
  if auth.uid() is null or not public.jh_has_permission('exam.publish') then
    raise exception 'Exam replacement requires exam.publish' using errcode='42501';
  end if;
  select * into v_s from public.exam_schedules where id=p_schedule_id;
  if not found or v_s.lifecycle_version<>2 or v_s.status not in ('draft','published') or clock_timestamp()>=v_s.starts_at
     or exists(select 1 from public.exam_attempts where schedule_id=p_schedule_id) then
    raise exception 'Exam paper is locked' using errcode='42501';
  end if;
  select * into v_p from public.exam_papers where schedule_id=p_schedule_id order by created_at desc,id desc limit 1;
  if not found or not (v_p.composition ? 'advanced_builder') then raise exception 'Advanced paper not found' using errcode='P0002'; end if;
  select q.* into v_old from public.questions q join public.exam_questions eq on eq.question_id=q.id
    where eq.paper_id=v_p.id and q.id=p_question_id;
  if not found then raise exception 'Question not on the paper' using errcode='P0002'; end if;
  select public.jh_exam_builder_source_class(v_old.id),r.difficulty_class into v_source,v_diff
    from public.exam_builder_question_review r where r.question_id=v_old.id and r.question_version=to_jsonb(v_old);
  if v_source is null or v_diff is null then raise exception 'Original question requires a new review' using errcode='22023'; end if;
  select coalesce(jsonb_agg(to_jsonb(c) order by c.id),'[]'::jsonb) into v_items from (
    select q.id,q.statement,q.statement_bn,q.option_a,q.option_b,q.option_c,q.option_d,q.correct_option,
      q.explanation,
      coalesce(nullif(btrim(q.exam_name),''), (select e.exam_name from public.evidence_records e where e.question_id=q.id and e.match_kind='exact' and e.verified_by is not null order by e.created_at desc limit 1)) as exam_name,
      q.source_title,public.jh_exam_builder_source_class(q.id) source_class,r.difficulty_class
    from public.questions q join public.exam_builder_question_review r on r.question_id=q.id and r.question_version=to_jsonb(q)
    where q.course_id=v_s.course_id and q.status='approved' and q.is_verified and q.archived_at is null
      and public.jh_exam_builder_source_class(q.id)=v_source and r.difficulty_class=v_diff
      and not exists(select 1 from public.exam_questions eq where eq.paper_id=v_p.id and eq.question_id=q.id)
      and ((v_p.composition->>'advanced_builder'='manual' and q.subject_id=v_old.subject_id and exists(
        select 1 from jsonb_array_elements(v_p.composition->'sections') s
        where (s->>'subject_id')::uuid=q.subject_id
          and (jsonb_array_length(s->'topic_ids')=0 or q.topic_id in (select value::uuid from jsonb_array_elements_text(s->'topic_ids')))
          and (jsonb_array_length(s->'subtopic_ids')=0 or q.subtopic_id in (select value::uuid from jsonb_array_elements_text(s->'subtopic_ids')))))
      or (v_p.composition->>'advanced_builder'='automatic' and exists(select 1 from public.routines rt
        where rt.course_id=q.course_id and rt.plan_id=v_s.source_plan_id and rt.status='published'
          and rt.routine_date<=v_s.source_routine_day and rt.subject_id=q.subject_id
          and ((cardinality(rt.topic_ids)>0 and q.topic_id=any(rt.topic_ids)) or (cardinality(rt.topic_ids)=0 and (rt.topic_id is null or rt.topic_id=q.topic_id)))
          and ((cardinality(rt.subtopic_ids)>0 and q.subtopic_id=any(rt.subtopic_ids)) or
            (cardinality(rt.subtopic_ids)=0 and (rt.subtopic_id is null or rt.subtopic_id=q.subtopic_id))))))
    order by q.id limit 51
  ) c;
  return jsonb_build_object('items',v_items,'limit',50);
end;
$$;
revoke all on function public.jh_advanced_replacement_candidates(uuid,uuid) from public,anon;
grant execute on function public.jh_advanced_replacement_candidates(uuid,uuid) to authenticated;

create or replace function public.jh_replace_advanced_draft_question(p_schedule_id uuid,p_old_question_id uuid,p_new_question_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_s public.exam_schedules; v_p public.exam_papers; v_candidates jsonb;
begin
  if auth.uid() is null or not public.jh_has_permission('exam.publish') then
    raise exception 'Exam replacement requires exam.publish' using errcode='42501';
  end if;
  select * into v_s from public.exam_schedules where id=p_schedule_id for update;
  if not found or v_s.lifecycle_version<>2 or v_s.status not in ('draft','published') or clock_timestamp()>=v_s.starts_at
     or exists(select 1 from public.exam_attempts where schedule_id=p_schedule_id) then
    raise exception 'Exam paper is locked' using errcode='42501';
  end if;
  select * into v_p from public.exam_papers where schedule_id=p_schedule_id order by created_at desc,id desc limit 1 for update;
  if not found or not (v_p.composition ? 'advanced_builder') then raise exception 'Advanced paper not found' using errcode='P0002'; end if;
  if v_p.composition->>'advanced_builder'='automatic' then
    perform 1 from public.routines where course_id=v_s.course_id and plan_id=v_s.source_plan_id and routine_date<=v_s.source_routine_day order by id for share;
  end if;
  perform 1 from public.questions where id in (p_old_question_id,p_new_question_id) order by id for share;
  perform 1 from public.evidence_records where question_id in (p_old_question_id,p_new_question_id) order by id for share;
  v_candidates:=public.jh_advanced_replacement_candidates(p_schedule_id,p_old_question_id);
  if not exists(select 1 from jsonb_array_elements(v_candidates->'items') c where (c->>'id')::uuid=p_new_question_id) then
    raise exception 'Replacement is not eligible for this question' using errcode='22023';
  end if;
  if clock_timestamp()>=v_s.starts_at then raise exception 'Exam paper is locked' using errcode='42501'; end if;
  insert into public.exam_paper_versions(schedule_id,paper_id,course_id,version_no,question_count,composition,questions,reason_bn,created_by)
    select v_s.id,v_p.id,v_s.course_id,coalesce((select max(version_no) from public.exam_paper_versions where schedule_id=v_s.id),0)+1,
      v_p.question_count,v_p.composition,coalesce((select jsonb_agg(jsonb_build_object('question_id',eq.question_id,'position',eq.position,
      'marks',eq.marks,'content',to_jsonb(q)) order by eq.position) from public.exam_questions eq join public.questions q on q.id=eq.question_id
      where eq.paper_id=v_p.id),'[]'::jsonb),'অ্যাডমিন প্রশ্ন পরিবর্তনের আগের ড্রাফট',auth.uid();
  update public.exam_questions set question_id=p_new_question_id where paper_id=v_p.id and question_id=p_old_question_id;
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,details)
    values(auth.uid(),'exam_builder.question_replace','exam_schedule',v_s.id::text,
      jsonb_build_object('paper_id',v_p.id,'old_question_id',p_old_question_id,'new_question_id',p_new_question_id));
  return public.jh_get_advanced_exam_draft(p_schedule_id);
end;
$$;
revoke all on function public.jh_replace_advanced_draft_question(uuid,uuid,uuid) from public,anon;
grant execute on function public.jh_replace_advanced_draft_question(uuid,uuid,uuid) to authenticated;

-- An editor can inspect the stored review without granting table access or
-- exposing the saved question snapshot. A stale review is displayed as such.
create or replace function public.jh_get_exam_builder_review(p_question_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_q public.questions; v_r public.exam_builder_question_review;
begin
  if auth.uid() is null or not public.jh_has_permission('question.edit') then
    raise exception 'Question review requires question.edit' using errcode='42501';
  end if;
  select * into v_q from public.questions where id=p_question_id;
  if not found then raise exception 'Question not found' using errcode='P0002'; end if;
  select * into v_r from public.exam_builder_question_review where question_id=p_question_id;
  if not found then return jsonb_build_object('reviewed',false); end if;
  return jsonb_build_object('reviewed',true,'source_class',v_r.source_class,'difficulty_class',v_r.difficulty_class,
    'reason',v_r.reason,'reviewed_at',v_r.reviewed_at,
    'stale',v_r.question_version is distinct from to_jsonb(v_q),
    'source_valid',v_r.source_class is not null and public.jh_exam_builder_source_class(v_q.id) is not null);
end;
$$;
revoke all on function public.jh_get_exam_builder_review(uuid) from public,anon;
grant execute on function public.jh_get_exam_builder_review(uuid) to authenticated;

-- Read-only release preflight; does not enable publication. A later publish
-- transaction must take the same locks and repeat validation immediately before
-- changing status. This function never infers source or difficulty labels.
create or replace function public.jh_validate_advanced_exam_draft(p_schedule_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare
  v_s public.exam_schedules; v_p public.exam_papers; v_mode text; v_section jsonb;
  v_reasons text[] := '{}'; v_count int; v_distinct int; v_previous int; v_editorial int;
  v_hard int; v_easy int; v_unreviewed int; v_invalid int; v_section_count int;
  v_section_previous int; v_section_hard int; v_total int:=0;
begin
  if auth.uid() is null or not public.jh_has_permission('exam.publish') then
    raise exception 'Exam validation requires exam.publish' using errcode='42501';
  end if;
  select * into v_s from public.exam_schedules where id=p_schedule_id;
  if not found or v_s.lifecycle_version<>2 then raise exception 'V2 draft not found' using errcode='P0002'; end if;
  if v_s.status not in ('draft','published') or v_s.starts_at<=clock_timestamp()
     or exists(select 1 from public.exam_attempts where schedule_id=v_s.id) then
    v_reasons:=array_append(v_reasons,'draft_locked');
  end if;
  if (select count(*) from public.exam_papers where schedule_id=v_s.id)<>1 then
    return jsonb_build_object('valid',false,'reasons',array['paper_count']);
  end if;
  select * into v_p from public.exam_papers where schedule_id=v_s.id;
  v_mode:=v_p.composition->>'advanced_builder';
  if v_mode not in ('manual','automatic') or v_mode is null then
    return jsonb_build_object('valid',false,'reasons',array['not_advanced']);
  end if;
  select count(*),count(distinct q.id),
    count(*) filter(where public.jh_exam_builder_source_class(q.id)='previous'),
    count(*) filter(where public.jh_exam_builder_source_class(q.id)='editorial'),
    count(*) filter(where r.question_version=to_jsonb(q) and r.difficulty_class='hard'),
    count(*) filter(where r.question_version=to_jsonb(q) and r.difficulty_class='easy'),
    count(*) filter(where public.jh_exam_builder_source_class(q.id) is null
       or r.question_version is distinct from to_jsonb(q) or r.difficulty_class is null),
    count(*) filter(where q.course_id<>v_s.course_id or q.status<>'approved' or not q.is_verified or q.archived_at is not null)
  into v_count,v_distinct,v_previous,v_editorial,v_hard,v_easy,v_unreviewed,v_invalid
  from public.exam_questions eq join public.questions q on q.id=eq.question_id
  left join public.exam_builder_question_review r on r.question_id=q.id where eq.paper_id=v_p.id;
  if v_count<>100 or v_s.question_count<>100 or v_p.question_count<>100 or v_distinct<>100 then
    v_reasons:=array_append(v_reasons,'incomplete_or_duplicate');
  end if;
  if v_invalid>0 then v_reasons:=array_append(v_reasons,'ineligible_question'); end if;
  if v_unreviewed>0 then v_reasons:=array_append(v_reasons,'review_required'); end if;
  if v_mode='automatic' then
    if v_previous>60 or v_editorial<40 then v_reasons:=array_append(v_reasons,'automatic_source_quota'); end if;
    if exists(select 1 from public.exam_questions eq join public.questions q on q.id=eq.question_id
      where eq.paper_id=v_p.id and not exists(select 1 from public.routines rt
        where rt.course_id=q.course_id and rt.plan_id=v_s.source_plan_id and rt.status='published'
          and rt.routine_date<=v_s.source_routine_day and rt.subject_id=q.subject_id
          and ((cardinality(rt.topic_ids)>0 and q.topic_id=any(rt.topic_ids)) or (cardinality(rt.topic_ids)=0 and (rt.topic_id is null or rt.topic_id=q.topic_id)))
          and ((cardinality(rt.subtopic_ids)>0 and q.subtopic_id=any(rt.subtopic_ids)) or
            (cardinality(rt.subtopic_ids)=0 and (rt.subtopic_id is null or rt.subtopic_id=q.subtopic_id))))) then
      v_reasons:=array_append(v_reasons,'outside_routine_scope');
    end if;
  else
    if jsonb_typeof(v_p.composition->'sections') is distinct from 'array'
       or jsonb_array_length(v_p.composition->'sections')<>3 then
      v_reasons:=array_append(v_reasons,'invalid_sections');
    else
      -- Reuse section/taxonomy validation, including distinct subjects and total.
      begin
        perform public.jh_exam_builder_inventory(v_s.course_id,v_s.source_plan_id,v_s.source_routine_day,v_p.composition->'sections');
      exception when others then
        v_reasons:=array_append(v_reasons,'invalid_sections');
      end;
      for v_section in select value from jsonb_array_elements(v_p.composition->'sections') loop
        select count(*),count(*) filter(where public.jh_exam_builder_source_class(q.id)='previous'),
          count(*) filter(where r.question_version=to_jsonb(q) and r.difficulty_class='hard')
          into v_section_count,v_section_previous,v_section_hard
        from public.exam_questions eq join public.questions q on q.id=eq.question_id
        left join public.exam_builder_question_review r on r.question_id=q.id
        where eq.paper_id=v_p.id and q.subject_id=(v_section->>'subject_id')::uuid
          and (jsonb_array_length(v_section->'topic_ids')=0 or q.topic_id in (select value::uuid from jsonb_array_elements_text(v_section->'topic_ids')))
          and (jsonb_array_length(v_section->'subtopic_ids')=0 or q.subtopic_id in (select value::uuid from jsonb_array_elements_text(v_section->'subtopic_ids')));
        v_total:=v_total+v_section_count;
        if v_section_count<>(v_section->>'count')::int or v_section_previous>(v_section->>'previous_max')::int
           or v_section_hard<>(v_section->>'hard_count')::int then
          v_reasons:=array_append(v_reasons,'manual_section_mismatch');
        end if;
      end loop;
      if v_total<>v_count then v_reasons:=array_append(v_reasons,'outside_manual_scope'); end if;
    end if;
  end if;
  return jsonb_build_object('valid',cardinality(v_reasons)=0,'reasons',to_jsonb(v_reasons),'mode',v_mode,
    'count',v_count,'distinct',v_distinct,'previous',v_previous,'editorial',v_editorial,'hard',v_hard,'easy',v_easy,
    'unreviewed',v_unreviewed,'publication_enabled',false);
end;
$$;
revoke all on function public.jh_validate_advanced_exam_draft(uuid) from public,anon;
grant execute on function public.jh_validate_advanced_exam_draft(uuid) to authenticated;

-- Guarded publication: locks the schedule, paper, questions, evidence and
-- routine scope, re-runs full validation, and atomically publishes the V2 exam.
create or replace function public.jh_publish_advanced_exam_draft(p_schedule_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_s public.exam_schedules;
  v_p public.exam_papers;
  v_validation jsonb;
begin
  if auth.uid() is null or not public.jh_has_permission('exam.publish') then
    raise exception 'Exam publication requires exam.publish' using errcode='42501';
  end if;
  select * into v_s from public.exam_schedules where id=p_schedule_id for update;
  if not found or v_s.lifecycle_version<>2 then
    raise exception 'V2 draft not found' using errcode='P0002';
  end if;
  if v_s.status not in ('draft','published') or v_s.starts_at<=clock_timestamp()
     or exists(select 1 from public.exam_attempts where schedule_id=v_s.id) then
    raise exception 'Exam paper is locked' using errcode='42501';
  end if;
  select * into v_p from public.exam_papers where schedule_id=v_s.id order by created_at desc,id desc limit 1 for update;
  if not found or not (v_p.composition ? 'advanced_builder') then
    raise exception 'Advanced paper not found' using errcode='P0002';
  end if;
  if v_p.composition->>'advanced_builder'='automatic' then
    perform 1 from public.routines where course_id=v_s.course_id and plan_id=v_s.source_plan_id
      and routine_date<=v_s.source_routine_day order by id for share;
  end if;
  perform 1 from public.questions q join public.exam_questions eq on eq.question_id=q.id
    where eq.paper_id=v_p.id order by q.id for share of q;
  perform 1 from public.evidence_records e join public.exam_questions eq on eq.question_id=e.question_id
    where eq.paper_id=v_p.id order by e.id for share of e;
  v_validation := public.jh_validate_advanced_exam_draft(v_s.id);
  if coalesce((v_validation->>'valid')::boolean,false) is not true then
    return v_validation || jsonb_build_object('published',false,'schedule_id',v_s.id);
  end if;
  if clock_timestamp()>=v_s.starts_at then
    raise exception 'Exam paper is locked' using errcode='42501';
  end if;
  perform set_config('jh.advanced_publish_authorized', v_s.id::text, true);
  update public.exam_schedules
     set status = 'published',
         published_at = coalesce(published_at, clock_timestamp()),
         published_by = coalesce(published_by, auth.uid()),
         updated_at = clock_timestamp()
   where id = v_s.id;
  perform set_config('jh.advanced_publish_authorized', '', true);
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,details)
    values(auth.uid(),'exam_builder.draft_publish','exam_schedule',v_s.id::text,
      jsonb_build_object('paper_id',v_p.id,'mode',v_p.composition->>'advanced_builder','count',100));
  return v_validation || jsonb_build_object(
    'published', true,
    'schedule_id', v_s.id,
    'paper_id', v_p.id,
    'status', 'published',
    'preview', public.jh_get_advanced_exam_draft(v_s.id)
  );
end;
$$;
revoke all on function public.jh_publish_advanced_exam_draft(uuid) from public,anon;
grant execute on function public.jh_publish_advanced_exam_draft(uuid) to authenticated;

-- Enable pg_cron 1-minute V2 lifecycle worker when running on Supabase Postgres.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule(
      'jobhub-live-exam-worker-v2',
      '* * * * *',
      $cron$select set_config('request.jwt.claim.role', 'service_role', true), public.jh_run_live_exam_worker(100);$cron$
    );
  end if;
exception when others then
  null;
end;
$$;
