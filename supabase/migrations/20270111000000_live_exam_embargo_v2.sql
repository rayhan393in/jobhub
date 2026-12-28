-- Embargo foundations for opt-in V2. Legacy exams retain their previous policy.
-- This is not a complete release mechanism: V2 remains disabled in the app
-- pending snapshots, autosubmit, reconciled progress, and worker tests.
create or replace function public.jh_lifecycle_result_embargoed(p_schedule_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select lifecycle_version = 2 and (now() < result_release_at or lifecycle_results_published_at is null)
    from public.exam_schedules where id = p_schedule_id), false);
$$;
revoke all on function public.jh_lifecycle_result_embargoed(uuid) from public, anon;
grant execute on function public.jh_lifecycle_result_embargoed(uuid) to authenticated, service_role;

-- No direct SELECT of a submitted V2 attempt while its score is embargoed.
-- The authenticated paper RPC returns a redacted representation instead.
drop policy if exists "students read own attempts" on public.exam_attempts;
create policy "students read own attempts" on public.exam_attempts for select to authenticated
  using (user_id = auth.uid() and (status = 'in_progress' or not public.jh_lifecycle_result_embargoed(schedule_id)));

drop policy if exists "students read own released results" on public.results;
create policy "students read own released results" on public.results for select to authenticated
  using (user_id = auth.uid() and is_released and not public.jh_lifecycle_result_embargoed(schedule_id));

create or replace function public.jh_get_attempt_review(p_attempt_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_attempt public.exam_attempts;
  v_released boolean;
  v_release timestamptz;
  v_items jsonb;
  v_summary jsonb;
  v_policy jsonb;
  v_instant boolean := true;
  v_open_others int := 0;
  v_early boolean := false;
  v_v2 boolean := false;
begin
  select * into v_attempt from public.exam_attempts where id = p_attempt_id;
  if not found then
    raise exception 'Attempt not found' using errcode = 'P0002';
  end if;
  if v_attempt.user_id <> v_user and not public.jh_has_permission('attempt.inspect') then
    raise exception 'Not authorized for this attempt' using errcode = '42501';
  end if;

  v_released := v_attempt.is_released;
  if v_attempt.schedule_id is not null then
    select result_release_at, lifecycle_version = 2 into v_release, v_v2
      from public.exam_schedules where id = v_attempt.schedule_id;
    if v_v2 then
      v_released := not public.jh_lifecycle_result_embargoed(v_attempt.schedule_id) and v_attempt.status <> 'in_progress';
    else
      v_released := v_released or (now() >= coalesce(v_release, now()));
    end if;
  else
    v_release := null;
    v_released := v_released or true;  -- practice papers carry no embargo
  end if;

  -- Phase 1: the student's own numbers are theirs the moment they submit.
  -- Only the answer key (correct options + explanations) waits.
  if v_attempt.status = 'in_progress' or (v_v2 and not v_released) then
    v_summary := jsonb_build_object(
      'score', null, 'total_marks', v_attempt.total_marks,
      'correct', null, 'wrong', null, 'unanswered', null,
      'accuracy', null, 'duration_seconds', null, 'submitted_at', null
    );
  else
    v_summary := jsonb_build_object(
      'score', v_attempt.score,
      'total_marks', v_attempt.total_marks,
      'correct', v_attempt.correct_count,
      'wrong', v_attempt.wrong_count,
      'unanswered', v_attempt.unanswered_count,
      'accuracy', v_attempt.accuracy,
      'duration_seconds', v_attempt.duration_seconds,
      'submitted_at', v_attempt.submitted_at
    );
  end if;

  -- Early key release: allowed only when nobody else is still writing the same
  -- paper, and only if the admin left the switch on.
  if not v_v2 and not v_released and v_attempt.status <> 'in_progress' then
    select value into v_policy from public.system_settings where key = 'result_policy';
    v_instant := coalesce((v_policy->>'answer_sheet_on_submit')::boolean, true);

    if v_instant and v_attempt.schedule_id is not null then
      select count(*) into v_open_others
        from public.exam_attempts a
       where a.schedule_id = v_attempt.schedule_id
         and a.id <> p_attempt_id
         and a.status = 'in_progress';
      v_early := v_open_others = 0;
      v_released := v_early;
    end if;
  end if;

  if not v_released then
    return jsonb_build_object(
      'released', false,
      'result_release_at', v_release,
      'items', '[]'::jsonb,
      'key_available', false,
      'answer_sheet_instant', v_instant,
      'answer_sheet_pending_attempts', v_open_others
    ) || v_summary;
  end if;

  select jsonb_agg(jsonb_build_object(
      'question_id', q.id,
      'position', eq.position,
      'statement', q.statement,
      'statement_bn', q.statement_bn,
      'options', jsonb_build_array(q.option_a, q.option_b, q.option_c, q.option_d),
      'correct_option', q.correct_option,
      'selected_option', sa.selected_option,
      'is_correct', coalesce(sa.selected_option = q.correct_option, false),
      'explanation', q.explanation,
      'subject_id', q.subject_id,
      'topic_id', q.topic_id,
      'difficulty', q.difficulty,
      'source', q.source,
      'exam_name', q.exam_name,
      'source_title', q.source_title,
      'book_chapter', q.book_chapter,
      'book_page', q.book_page,
      'year', q.year
    ) order by eq.position)
  into v_items
  from public.exam_questions eq
  join lateral public.jh_question_for_exam(eq.paper_id, eq.question_id) q on true
  left join public.student_answers sa
    on sa.attempt_id = p_attempt_id and sa.question_id = eq.question_id
  where eq.paper_id = v_attempt.paper_id;

  return jsonb_build_object(
    'released', true,
    'result_release_at', v_release,
    'items', coalesce(v_items, '[]'::jsonb),
    'key_available', true,
    'answer_sheet_instant', v_instant,
    'answer_sheet_pending_attempts', v_open_others,
    'key_released_early', v_early
  ) || v_summary;
end;
$$;

revoke all on function public.jh_get_attempt_review(uuid) from public, anon;
grant execute on function public.jh_get_attempt_review(uuid) to authenticated, service_role;

create or replace function public.jh_get_attempt_paper(p_attempt_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_attempt public.exam_attempts;
  v_questions jsonb;
  v_answers jsonb;
  v_policy jsonb;
  v_redact boolean := false;
begin
  select * into v_attempt from public.exam_attempts where id = p_attempt_id;
  if not found then
    raise exception 'Attempt not found' using errcode = 'P0002';
  end if;
  if v_attempt.user_id <> v_user and not public.jh_has_permission('attempt.inspect') then
    raise exception 'Not authorized for this attempt' using errcode = '42501';
  end if;

  v_redact := public.jh_lifecycle_result_embargoed(v_attempt.schedule_id);

  select jsonb_agg(qjson order by position) into v_questions from (
    select eq.position,
      jsonb_build_object(
        'question_id', q.id,
        'position', eq.position,
        'statement', q.statement,
        'statement_bn', q.statement_bn,
        'options', jsonb_build_array(q.option_a, q.option_b, q.option_c, q.option_d),
        'difficulty', q.difficulty,
        'subject_id', q.subject_id,
        'topic_id', q.topic_id,
        'subtopic_id', q.subtopic_id,
        -- Unstructured notes can contain the answer even when labelled editorial.
        -- Keep the stored source unchanged and reveal it only after publication.
        'source', case when coalesce(v_redact, false) then null else q.source end,
        'exam_name', q.exam_name,
        'source_title', q.source_title,
        'year', q.year
      ) as qjson
    from public.exam_questions eq
    join lateral public.jh_question_for_exam(eq.paper_id, eq.question_id) q on true
    where eq.paper_id = v_attempt.paper_id
  ) s;

  select jsonb_agg(
           jsonb_build_object(
             'question_id', sa.question_id,
             'selected_option', sa.selected_option,
             'marked_for_review', sa.marked_for_review
           )
         )
    into v_answers
    from public.student_answers sa
   where sa.attempt_id = p_attempt_id;

  select value into v_policy from public.system_settings where key = 'result_policy';

  return jsonb_build_object(
    'attempt', case when coalesce(v_redact, false) then
      to_jsonb(v_attempt) - 'ip_hash' - 'user_agent' - 'idempotency_key'
        - 'score' - 'correct_count' - 'wrong_count' - 'unanswered_count' - 'accuracy'
      else to_jsonb(v_attempt) - 'ip_hash' - 'user_agent' - 'idempotency_key' end,
    'server_now', now(),
    'questions', coalesce(v_questions, '[]'::jsonb),
    'saved_answers', coalesce(v_answers, '[]'::jsonb),
    'answer_sheet_on_submit', coalesce((v_policy->>'answer_sheet_on_submit')::boolean, true)
  );
end;
$$;

revoke all on function public.jh_get_attempt_paper(uuid) from public, anon;
grant execute on function public.jh_get_attempt_paper(uuid) to authenticated, service_role;

create or replace function public.jh_submit_attempt_internal(
  p_attempt_id uuid,
  p_reason text,
  p_system boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_attempt public.exam_attempts;
  v_schedule public.exam_schedules;
  v_correct int := 0;
  v_wrong int := 0;
  v_unanswered int := 0;
  v_score numeric := 0;
  v_positive numeric;
  v_negative numeric;
  v_release timestamptz;
  v_released boolean;
  v_result uuid;
  v_snapshot jsonb;
  v_now timestamptz;
  v_elapsed int;
  v_v2 boolean := false;
  v_redact boolean := false;
begin
  if not p_system and v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_reason not in ('manual','timeout','admin') then
    raise exception 'Invalid submit reason' using errcode = '22023';
  end if;
  if not p_system and p_reason = 'admin' and not public.jh_has_permission('attempt.inspect') then
    raise exception 'Administrative submission requires permission' using errcode = '42501';
  end if;

  select * into v_attempt from public.exam_attempts where id = p_attempt_id for update;
  if not found then
    raise exception 'Attempt not found' using errcode = 'P0002';
  end if;
  v_now := clock_timestamp();
  if not p_system and v_attempt.user_id <> v_user and not public.jh_has_permission('attempt.inspect') then
    raise exception 'Not authorized for this attempt' using errcode = '42501';
  end if;

  select coalesce(lifecycle_version = 2, false),
         public.jh_lifecycle_result_embargoed(v_attempt.schedule_id)
    into v_v2, v_redact from public.exam_schedules where id = v_attempt.schedule_id;
  v_v2 := coalesce(v_v2, false);
  v_redact := coalesce(v_redact, false);
  if v_v2 and not exists (select 1 from public.exam_frozen_papers_v2 where schedule_id = v_attempt.schedule_id and paper_id = v_attempt.paper_id) then
    raise exception 'V2 paper has not been frozen' using errcode = 'P0001';
  end if;
  if v_v2 and (select count(*) from public.exam_frozen_questions_v2 where paper_id=v_attempt.paper_id)
      <> v_attempt.total_questions then
    raise exception 'V2 snapshot is incomplete' using errcode = 'P0001';
  end if;
  if p_system and (not v_v2 or p_reason <> 'timeout' or v_now < v_attempt.deadline_at) then
    raise exception 'Only expired V2 attempts may be submitted by the worker' using errcode = '42501';
  end if;

  -- Already submitted: return the same authoritative result (no duplicates).
  if v_attempt.status <> 'in_progress' then
    select r.id into v_result from public.results r where r.attempt_id = p_attempt_id;
    return jsonb_build_object(
      'already_submitted', true,
      'result_id', v_result,
      'score', case when v_redact then null else v_attempt.score end,
      'is_released', v_attempt.is_released,
      'submitted_at', v_attempt.submitted_at
    );
  end if;

  select positive_marks, negative_marks into v_positive, v_negative
  from public.exam_papers where id = v_attempt.paper_id;

  select
    coalesce(count(*) filter (where sa.selected_option = q.correct_option), 0),
    coalesce(count(*) filter (where sa.selected_option is not null and sa.selected_option <> q.correct_option), 0),
    coalesce(count(*) filter (where sa.selected_option is null), 0)
  into v_correct, v_wrong, v_unanswered
  from public.exam_questions eq
  join lateral public.jh_question_for_exam(eq.paper_id, eq.question_id) q on true
  left join public.student_answers sa
    on sa.attempt_id = p_attempt_id and sa.question_id = eq.question_id
  where eq.paper_id = v_attempt.paper_id;

  v_score := round(v_correct * v_positive - v_wrong * v_negative, 2);

  v_elapsed := greatest(0, floor(extract(epoch from
    (case when v_v2 then least(v_now, v_attempt.deadline_at) else v_now end) - v_attempt.started_at))::int);

  if v_attempt.schedule_id is not null then
    select * into v_schedule from public.exam_schedules where id = v_attempt.schedule_id;
    v_release := coalesce(v_schedule.result_release_at, v_now);
    v_released := case when v_v2 then not v_redact else v_now >= v_release end;
  else
    v_release := v_now;
    v_released := true;
  end if;

  update public.exam_attempts set
    status = 'submitted',
    submitted_at = v_now,
    submit_reason = p_reason,
    duration_seconds = v_elapsed,
    correct_count = v_correct,
    wrong_count = v_wrong,
    unanswered_count = v_unanswered,
    score = v_score,
    accuracy = case when (v_correct + v_wrong) > 0
                    then round(v_correct::numeric * 100 / (v_correct + v_wrong), 2) else 0 end,
    is_released = v_released,
    released_at = case when v_released then v_now else null end,
    submission_seq = v_attempt.submission_seq + 1,
    updated_at = v_now
  where id = p_attempt_id;

  select jsonb_agg(jsonb_build_object(
      'question_id', q.id,
      'position', eq.position,
      'selected_option', sa.selected_option,
      'correct_option', q.correct_option,
      'is_correct', coalesce(sa.selected_option = q.correct_option, false),
      'marked_for_review', coalesce(sa.marked_for_review, false)
    ) order by eq.position)
  into v_snapshot
  from public.exam_questions eq
  join lateral public.jh_question_for_exam(eq.paper_id, eq.question_id) q on true
  left join public.student_answers sa
    on sa.attempt_id = p_attempt_id and sa.question_id = eq.question_id
  where eq.paper_id = v_attempt.paper_id;

  insert into public.results (
    attempt_id, user_id, paper_id, schedule_id, course_id, score, total_marks,
    correct_count, wrong_count, unanswered_count, accuracy, is_released, released_at, snapshot
  ) values (
    p_attempt_id, v_attempt.user_id, v_attempt.paper_id, v_attempt.schedule_id,
    v_attempt.course_id, v_score, v_attempt.total_marks, v_correct, v_wrong,
    v_unanswered,
    case when (v_correct + v_wrong) > 0 then round(v_correct::numeric * 100 / (v_correct + v_wrong), 2) else 0 end,
    v_released, case when v_released then v_now else null end, v_snapshot
  )
  on conflict (attempt_id) do nothing
  returning id into v_result;

  if v_result is null then
    select id into v_result from public.results where attempt_id = p_attempt_id;
  end if;

  if not v_v2 then
  update public.study_progress sp set
    questions_attempted = sp.questions_attempted + v_correct + v_wrong,
    questions_correct = sp.questions_correct + v_correct,
    last_practiced_at = v_now,
    updated_at = v_now
  from (
    select q.subject_id, q.topic_id, q.subtopic_id,
      count(*) filter (where sa.selected_option is not null) as attempted,
      count(*) filter (where sa.selected_option = q.correct_option) as correct
    from public.exam_questions eq
    join lateral public.jh_question_for_exam(eq.paper_id, eq.question_id) q on true
    left join public.student_answers sa
      on sa.attempt_id = p_attempt_id and sa.question_id = eq.question_id
    where eq.paper_id = v_attempt.paper_id
    group by q.subject_id, q.topic_id, q.subtopic_id
  ) agg
  where sp.user_id = v_attempt.user_id
    and sp.course_id = v_attempt.course_id
    and sp.subject_id = agg.subject_id
    and sp.topic_id is not distinct from agg.topic_id
    and sp.subtopic_id is not distinct from agg.subtopic_id;
  end if;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (v_user, 'attempt.submit', 'exam_attempt', p_attempt_id::text,
          jsonb_build_object('reason', p_reason, 'score', v_score, 'correct', v_correct,
                             'wrong', v_wrong, 'unanswered', v_unanswered, 'released', v_released));

  return jsonb_build_object(
    'already_submitted', false,
    'result_id', v_result,
    'score', case when v_redact then null else v_score end,
    'total_marks', v_attempt.total_marks,
    'correct', case when v_redact then null else v_correct end,
    'wrong', case when v_redact then null else v_wrong end,
    'unanswered', case when v_redact then null else v_unanswered end,
    'accuracy', case when v_redact then null when (v_correct + v_wrong) > 0 then round(v_correct::numeric*100/(v_correct+v_wrong),2) else 0 end,
    'is_released', v_released,
    'result_release_at', v_release,
    'submitted_at', v_now
  );
end;
$$;

revoke all on function public.jh_submit_attempt_internal(uuid,text,boolean) from public, anon, authenticated, service_role;

create or replace function public.jh_submit_attempt(p_attempt_id uuid, p_reason text default 'manual')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return public.jh_submit_attempt_internal(p_attempt_id, p_reason, false);
end;
$$;
revoke all on function public.jh_submit_attempt(uuid,text) from public, anon;
grant execute on function public.jh_submit_attempt(uuid,text) to authenticated, service_role;

create or replace function public.jh_student_analytics(p_course_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_summary jsonb;
  v_subjects jsonb;
  v_topics jsonb;
  v_weekly jsonb;
  v_history jsonb;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'attempts', count(*),
    'released', count(*) filter (where r.is_released and not public.jh_lifecycle_result_embargoed(r.schedule_id)),
    'avg_score', coalesce(round(avg(r.score) filter (where r.is_released and not public.jh_lifecycle_result_embargoed(r.schedule_id)), 2), 0),
    'avg_accuracy', coalesce(round(avg(r.accuracy) filter (where r.is_released and not public.jh_lifecycle_result_embargoed(r.schedule_id)), 2), 0),
    'correct', coalesce(sum(r.correct_count) filter (where r.is_released and not public.jh_lifecycle_result_embargoed(r.schedule_id)), 0),
    'wrong', coalesce(sum(r.wrong_count) filter (where r.is_released and not public.jh_lifecycle_result_embargoed(r.schedule_id)), 0),
    'unanswered', coalesce(sum(r.unanswered_count) filter (where r.is_released and not public.jh_lifecycle_result_embargoed(r.schedule_id)), 0),
    'best_score', coalesce(max(r.score) filter (where r.is_released and not public.jh_lifecycle_result_embargoed(r.schedule_id)), 0)
  ) into v_summary
  from public.results r
  where r.user_id = v_user and (p_course_id is null or r.course_id = p_course_id);

  select coalesce(jsonb_agg(row order by (row->>'accuracy')::numeric asc), '[]'::jsonb) into v_subjects
  from (
    select jsonb_build_object(
      'subject_id', q.subject_id,
      'title_bn', s.title_bn,
      'title_en', s.title_en,
      'attempted', count(*) filter (where sa.selected_option is not null),
      'correct', count(*) filter (where sa.selected_option = q.correct_option),
      'accuracy', case when count(*) filter (where sa.selected_option is not null) > 0
        then round(count(*) filter (where sa.selected_option = q.correct_option)::numeric * 100
                   / count(*) filter (where sa.selected_option is not null), 2) else 0 end
    ) as row
    from public.results r
    join public.exam_attempts a on a.id = r.attempt_id
    join public.exam_questions eq on eq.paper_id = a.paper_id
    join lateral public.jh_question_for_exam(eq.paper_id, eq.question_id) q on true
    join public.subjects s on s.id = q.subject_id
    left join public.student_answers sa
      on sa.attempt_id = a.id and sa.question_id = q.id
    where r.user_id = v_user and r.is_released and not public.jh_lifecycle_result_embargoed(r.schedule_id)
      and (p_course_id is null or r.course_id = p_course_id)
    group by q.subject_id, s.title_bn, s.title_en
    having count(*) filter (where sa.selected_option is not null) > 0
  ) sub;

  select coalesce(jsonb_agg(row order by (row->>'accuracy')::numeric asc), '[]'::jsonb) into v_topics
  from (
    select jsonb_build_object(
      'topic_id', q.topic_id,
      'title_bn', t.title_bn,
      'title_en', t.title_en,
      'subject_bn', s.title_bn,
      'attempted', count(*) filter (where sa.selected_option is not null),
      'correct', count(*) filter (where sa.selected_option = q.correct_option),
      'accuracy', round(count(*) filter (where sa.selected_option = q.correct_option)::numeric * 100
                 / greatest(count(*) filter (where sa.selected_option is not null), 1), 2)
    ) as row
    from public.results r
    join public.exam_attempts a on a.id = r.attempt_id
    join public.exam_questions eq on eq.paper_id = a.paper_id
    join lateral public.jh_question_for_exam(eq.paper_id, eq.question_id) q on true
    join public.topics t on t.id = q.topic_id
    join public.subjects s on s.id = q.subject_id
    left join public.student_answers sa
      on sa.attempt_id = a.id and sa.question_id = q.id
    where r.user_id = v_user and r.is_released and not public.jh_lifecycle_result_embargoed(r.schedule_id)
      and (p_course_id is null or r.course_id = p_course_id)
    group by q.topic_id, t.title_bn, t.title_en, s.title_bn
    having count(*) filter (where sa.selected_option is not null) >= 1
  ) sub;

  -- Weekly chart: both the series AND the filter use Asia/Dhaka day
  -- boundaries, so edge days are complete (previously the filter was a UTC
  -- rolling window that cut the first 6 hours of the oldest Dhaka day).
  select coalesce(jsonb_agg(jsonb_build_object(
      'date', gs.d::date,
      'score', coalesce(x.avg_score, 0),
      'attempts', coalesce(x.attempts, 0)
    ) order by gs.d), '[]'::jsonb) into v_weekly
  from generate_series(
        (now() at time zone 'Asia/Dhaka')::date - 6,
        (now() at time zone 'Asia/Dhaka')::date,
        interval '1 day'
      ) as gs(d)
  left join (
    select (a.submitted_at at time zone 'Asia/Dhaka')::date as day,
           round(avg(r.score), 2) as avg_score, count(*) as attempts
    from public.results r
    join public.exam_attempts a on a.id = r.attempt_id
    where r.user_id = v_user
      and not public.jh_lifecycle_result_embargoed(r.schedule_id)
      and (p_course_id is null or r.course_id = p_course_id)
      and a.submitted_at >= (((now() at time zone 'Asia/Dhaka')::date - 6)::timestamp at time zone 'Asia/Dhaka')
    group by 1
  ) x on x.day = gs.d::date;

  select coalesce(jsonb_agg(row order by submitted_at desc), '[]'::jsonb) into v_history
  from (
    select jsonb_build_object(
      'attempt_id', a.id,
      'result_id', r.id,
      'score', r.score,
      'total_marks', r.total_marks,
      'accuracy', r.accuracy,
      'correct', r.correct_count,
      'wrong', r.wrong_count,
      'unanswered', r.unanswered_count,
      'mode', a.mode,
      'is_released', r.is_released,
      'submitted_at', a.submitted_at,
      'title_bn', es.title_bn,
      'title_en', es.title_en,
      'course_id', r.course_id
    ) as row, a.submitted_at
    from public.results r
    join public.exam_attempts a on a.id = r.attempt_id
    left join public.exam_schedules es on es.id = r.schedule_id
    where r.user_id = v_user and not public.jh_lifecycle_result_embargoed(r.schedule_id)
      and (p_course_id is null or r.course_id = p_course_id)
    order by a.submitted_at desc
    limit 20
  ) sub;

  return jsonb_build_object(
    'summary', v_summary,
    'subjects', v_subjects,
    'topics', v_topics,
    'weekly', v_weekly,
    'history', v_history
  );
end;
$$;


create or replace function public.jh_my_performance(p_course_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_json jsonb;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'attempts', (
      select count(*)::int from public.exam_attempts a
      where a.user_id = v_user and a.course_id = p_course_id and a.status in ('submitted','expired') and not public.jh_lifecycle_result_embargoed(a.schedule_id)
    ),
    'avg_score', (
      select round(avg(a.score), 2) from public.exam_attempts a
      where a.user_id = v_user and a.course_id = p_course_id and a.status in ('submitted','expired') and not public.jh_lifecycle_result_embargoed(a.schedule_id)
    ),
    'best_score', (
      select max(a.score) from public.exam_attempts a
      where a.user_id = v_user and a.course_id = p_course_id and a.status in ('submitted','expired') and not public.jh_lifecycle_result_embargoed(a.schedule_id)
    ),
    'avg_accuracy', (
      select round(avg(nullif(a.accuracy, 0)), 2) from public.exam_attempts a
      where a.user_id = v_user and a.course_id = p_course_id and a.status in ('submitted','expired') and not public.jh_lifecycle_result_embargoed(a.schedule_id)
    ),
    'released_results', (
      select count(*)::int from public.results r
      where r.user_id = v_user and r.course_id = p_course_id and r.is_released and not public.jh_lifecycle_result_embargoed(r.schedule_id)
    ),
    'topics', coalesce((
      select jsonb_agg(row_to_json(t) order by t.answered desc) from (
        select
          q.topic_id,
          coalesce(tp.title_bn, tp.title_en, '') as title,
          count(*)::int as answered,
          count(*) filter (where sa.selected_option = q.correct_option)::int as correct,
          round(count(*) filter (where sa.selected_option = q.correct_option)::numeric
                / nullif(count(*), 0) * 100, 1) as accuracy
        from public.student_answers sa
        join public.exam_attempts a on a.id = sa.attempt_id
         and a.user_id = v_user and a.course_id = p_course_id
         and a.status in ('submitted','expired') and not public.jh_lifecycle_result_embargoed(a.schedule_id)
        join lateral public.jh_question_for_exam(a.paper_id, sa.question_id) q on true
        left join public.topics tp on tp.id = q.topic_id
        where q.topic_id is not null
        group by q.topic_id, tp.title_bn, tp.title_en
        having count(*) >= 3
      ) t
    ), '[]'::jsonb),
    'exams', coalesce((
      select jsonb_agg(row_to_json(e) order by e.starts_at desc) from (
        select
          s.id, s.title_bn, s.starts_at, s.total_marks,
          a.score, a.accuracy, a.submitted_at,
          r.is_released,
          case when r.id is null then null else r.rank end as rank
        from public.exam_attempts a
        join public.exam_schedules s on s.id = a.schedule_id
        left join public.results r on r.attempt_id = a.id and r.is_released
        where a.user_id = v_user and a.course_id = p_course_id
          and a.status in ('submitted','expired') and not public.jh_lifecycle_result_embargoed(a.schedule_id)
        limit 40
      ) e
    ), '[]'::jsonb),
    'routine', (
      select jsonb_build_object(
        'done', count(*) filter (where rp.status = 'done')::int,
        'recorded', count(*)::int,
        'minutes', coalesce(sum(rp.minutes_spent), 0)::int
      )
      from public.routine_progress rp
      where rp.user_id = v_user and rp.course_id = p_course_id
    )
  ) into v_json;

  return v_json;
end;
$$;

revoke all on function public.jh_my_performance(uuid) from public, anon;
grant execute on function public.jh_my_performance(uuid) to authenticated;

create or replace function public.jh_seed_revision_from_attempt(p_attempt_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_attempt record;
  v_inserted integer := 0;
begin
  select a.id, a.user_id, a.course_id, a.paper_id, a.status, a.schedule_id
    into v_attempt
  from public.exam_attempts a
  where a.id = p_attempt_id;

  if v_attempt.id is null then
    raise exception 'Attempt not found' using errcode = 'P0002';
  end if;
  if auth.role() is distinct from 'service_role' then
    if v_user is null or v_attempt.user_id is distinct from v_user then
      raise exception 'Not your attempt' using errcode = '42501';
    end if;
  end if;
  if public.jh_lifecycle_result_embargoed(v_attempt.schedule_id) then
    raise exception 'Result is not released' using errcode = '42501';
  end if;
  if v_attempt.status not in ('submitted', 'expired') then
    raise exception 'Attempt is not submitted yet' using errcode = 'P0001';
  end if;

  with wrong as (
    select q.id as question_id, q.subject_id, q.topic_id, q.subtopic_id,
           case
             when sa.selected_option is null then 'unattempted'
             else 'incorrect'
           end as reason
    from public.exam_questions eq
    join lateral public.jh_question_for_exam(eq.paper_id, eq.question_id) q on true
    left join public.student_answers sa
      on sa.attempt_id = v_attempt.id and sa.question_id = q.id
    where eq.paper_id = v_attempt.paper_id
      and (sa.selected_option is null or sa.selected_option <> q.correct_option)
  ),
  steps(step, offset_days) as (
    values (0, 0), (1, 1), (2, 3), (3, 7), (4, 15)
  ),
  ins as (
    insert into public.revision_items
      (user_id, course_id, question_id, subject_id, topic_id, subtopic_id,
       source_attempt_id, reason, interval_step, due_date)
    select v_attempt.user_id, v_attempt.course_id, w.question_id, w.subject_id,
           w.topic_id, w.subtopic_id, v_attempt.id, w.reason,
           s.step, current_date + s.offset_days
    from wrong w cross join steps s
    on conflict (user_id, question_id, interval_step, reason) do nothing
    returning 1
  )
  select count(*) into v_inserted from ins;

  return v_inserted;
end;
$$;

comment on function public.jh_seed_revision_from_attempt is
  'Builds the spaced-revision queue (0/1/3/7/15 days) from a submitted attempt''s real incorrect + unattempted answers. Owner or service role only.';

revoke all on function public.jh_seed_revision_from_attempt(uuid) from public, anon;
grant execute on function public.jh_seed_revision_from_attempt(uuid) to authenticated, service_role;
create or replace function public.jh_leaderboard(
  p_scope text,
  p_course_id uuid default null,
  p_schedule_id uuid default null,
  p_limit integer default 20
)
returns table(
  rank integer, user_id uuid, full_name text, avatar_url text,
  score numeric, total_marks numeric, accuracy numeric,
  duration_seconds integer, submitted_at timestamptz, course_id uuid
)
language sql
stable security definer
set search_path = public, pg_temp
as $$
  with scoped as (
    select r.*, a.duration_seconds, a.submitted_at as attempt_submitted_at
    from public.results r
    join public.exam_attempts a on a.id = r.attempt_id
    left join public.exam_schedules es on es.id = r.schedule_id
    where (
        r.is_released
        or (es.result_release_at is not null and now() >= es.result_release_at)
      )
      and not public.jh_lifecycle_result_embargoed(r.schedule_id)
      and (p_scope <> 'course'   or r.course_id = p_course_id)
      and (p_scope <> 'exam'     or r.schedule_id = p_schedule_id)
      and (p_scope <> 'daily'    or (a.submitted_at at time zone 'Asia/Dhaka')::date = (now() at time zone 'Asia/Dhaka')::date)
      and (p_scope <> 'weekly'   or a.submitted_at >= date_trunc('week', now() at time zone 'Asia/Dhaka') at time zone 'Asia/Dhaka')
      and (p_course_id is null or r.course_id = p_course_id)
  ), ranked as (
    select
      rank() over (
        order by s.score desc,
                 s.accuracy desc,
                 s.attempt_submitted_at asc
      )::int as rank,
      s.user_id, p.full_name, p.avatar_url, s.score, s.total_marks, s.accuracy,
      s.duration_seconds, s.attempt_submitted_at, s.course_id
    from scoped s
    join public.profiles p on p.id = s.user_id
    where p.is_active
  )
  select rank, user_id, coalesce(full_name, 'শিক্ষার্থী'), avatar_url, score,
         total_marks, accuracy, duration_seconds, attempt_submitted_at, course_id
  from ranked
  where rank <= greatest(1, least(coalesce(p_limit, 20), 100))
  order by rank, attempt_submitted_at, user_id;
$$;


create or replace function public.jh_my_rank(
  p_scope text,
  p_course_id uuid default null,
  p_schedule_id uuid default null
)
returns jsonb
language sql
stable security definer
set search_path = public, pg_temp
as $$
  with scoped as (
    select r.*, a.submitted_at as attempt_submitted_at
    from public.results r
    join public.exam_attempts a on a.id = r.attempt_id
    left join public.exam_schedules es on es.id = r.schedule_id
    where (
        r.is_released
        or (es.result_release_at is not null and now() >= es.result_release_at)
      )
      and not public.jh_lifecycle_result_embargoed(r.schedule_id)
      and (p_scope <> 'course'   or r.course_id = p_course_id)
      and (p_scope <> 'exam'     or r.schedule_id = p_schedule_id)
      and (p_scope <> 'daily'    or (a.submitted_at at time zone 'Asia/Dhaka')::date = (now() at time zone 'Asia/Dhaka')::date)
      and (p_scope <> 'weekly'   or a.submitted_at >= date_trunc('week', now() at time zone 'Asia/Dhaka') at time zone 'Asia/Dhaka')
      and (p_course_id is null or r.course_id = p_course_id)
  ), ranked as (
    select
      rank() over (order by s.score desc, s.accuracy desc, s.attempt_submitted_at asc)::int as rank,
      count(*) over ()::int as total,
      s.user_id, s.score, s.total_marks, s.accuracy, s.attempt_submitted_at
    from scoped s
    join public.profiles p on p.id = s.user_id
    where p.is_active
  )
  select coalesce(
    (select jsonb_build_object(
       'rank', rank, 'total', total, 'score', score, 'total_marks', total_marks,
       'accuracy', accuracy, 'submitted_at', attempt_submitted_at)
     from ranked where user_id = auth.uid()
     order by rank asc limit 1),
    jsonb_build_object('rank', null, 'total', coalesce((select max(total) from ranked), 0))
  );
$$;
revoke all on function public.jh_my_rank(text,uuid,uuid) from public;
grant execute on function public.jh_my_rank(text,uuid,uuid) to authenticated;

