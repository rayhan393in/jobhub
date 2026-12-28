-- Restore the live-attempt reader to the repository's student_answers schema.
-- The supported persistence fields are selected_option, marked_for_review,
-- and student_marks; this function must not depend on is_flagged or
-- time_spent_seconds columns that are not part of this application's schema.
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
             'marked_for_review', sa.marked_for_review,
             'student_marks', sa.student_marks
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
