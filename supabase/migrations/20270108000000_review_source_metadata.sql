-- Carry structured source fields to released answer reviews.
-- The bank records and existing editorial source text remain unchanged.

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
    select result_release_at into v_release from public.exam_schedules where id = v_attempt.schedule_id;
    v_released := v_released or (now() >= coalesce(v_release, now()));
  else
    v_release := null;
    v_released := v_released or true;  -- practice papers carry no embargo
  end if;

  -- Phase 1: the student's own numbers are theirs the moment they submit.
  -- Only the answer key (correct options + explanations) waits.
  if v_attempt.status = 'in_progress' then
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
  if not v_released and v_attempt.status <> 'in_progress' then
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
  join public.questions q on q.id = eq.question_id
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

