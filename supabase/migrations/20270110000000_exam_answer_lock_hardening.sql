-- A transaction may wait behind a submit lock. Check the wall clock only
-- after that lock is acquired, not at the beginning of the transaction.
create or replace function public.jh_save_answer(
  p_attempt_id uuid,
  p_question_id uuid,
  p_selected_option integer,
  p_marked_for_review boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_attempt public.exam_attempts;
  v_exists integer;
  v_now timestamptz;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_selected_option is not null and (p_selected_option < 0 or p_selected_option > 3) then
    raise exception 'Invalid option index' using errcode = '22023';
  end if;

  select * into v_attempt from public.exam_attempts where id = p_attempt_id for update;
  if not found or v_attempt.user_id <> v_user then
    raise exception 'Attempt not found' using errcode = 'P0002';
  end if;
  v_now := clock_timestamp();
  if v_attempt.status <> 'in_progress' then
    raise exception 'This attempt has already been submitted' using errcode = 'P0001';
  end if;
  if v_now >= v_attempt.deadline_at then
    raise exception 'Time is up for this attempt' using errcode = 'P0001';
  end if;

  select 1 into v_exists from public.exam_questions
   where paper_id = v_attempt.paper_id and question_id = p_question_id;
  if not found then
    raise exception 'Question is not part of this paper' using errcode = '22023';
  end if;

  insert into public.student_answers (attempt_id, question_id, selected_option, marked_for_review, answered_at, updated_at)
  values (p_attempt_id, p_question_id, p_selected_option::smallint, coalesce(p_marked_for_review, false), v_now, v_now)
  on conflict (attempt_id, question_id) do update
    set selected_option = excluded.selected_option,
        marked_for_review = excluded.marked_for_review,
        updated_at = v_now;

  update public.exam_attempts set updated_at = v_now where id = p_attempt_id;

  return jsonb_build_object(
    'saved', true,
    'server_now', v_now,
    'deadline_at', v_attempt.deadline_at,
    'remaining_seconds', greatest(0, floor(extract(epoch from v_attempt.deadline_at - v_now))::int)
  );
end;
$$;

create or replace function public.jh_set_answer_mark(
  p_attempt_id uuid,
  p_question_id uuid,
  p_mark text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_attempt public.exam_attempts;
  v_marks jsonb;
  v_now timestamptz;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_mark is not null and p_mark not in ('correct', 'wrong', 'not_answered') then
    raise exception 'Unsupported self-check mark' using errcode = '22023';
  end if;

  select * into v_attempt from public.exam_attempts where id = p_attempt_id for update;
  if not found or v_attempt.user_id <> v_user then
    raise exception 'Attempt not found' using errcode = 'P0002';
  end if;
  v_now := clock_timestamp();
  if v_attempt.status <> 'in_progress' then
    raise exception 'This attempt has already been submitted' using errcode = 'P0001';
  end if;
  if v_now >= v_attempt.deadline_at then
    raise exception 'Time is up for this attempt' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from public.exam_questions
     where paper_id = v_attempt.paper_id and question_id = p_question_id
  ) then
    raise exception 'Question is not part of this paper' using errcode = '22023';
  end if;

  -- One mark at a time: choosing "wrong" clears "correct". Selecting the active
  -- mark again clears it, so a mis-tap is one tap to undo.
  if p_mark is null then
    v_marks := '{}'::jsonb;
  else
    v_marks := jsonb_build_object(p_mark, true);
  end if;

  insert into public.student_answers
    (attempt_id, question_id, selected_option, marked_for_review, student_marks, answered_at, updated_at)
  values (p_attempt_id, p_question_id, null, false, v_marks, v_now, v_now)
  on conflict (attempt_id, question_id) do update
    set student_marks = case
          when public.student_answers.student_marks ? p_mark then '{}'::jsonb
          else v_marks
        end,
        updated_at = v_now
  returning student_marks into v_marks;

  return jsonb_build_object('saved', true, 'student_marks', v_marks, 'server_now', v_now);
end;
$$;

revoke all on function public.jh_set_answer_mark(uuid, uuid, text) from public, anon;
grant execute on function public.jh_set_answer_mark(uuid, uuid, text) to authenticated, service_role;

-- Paper rebuild is an internal helper. Staff use jh_edit_exam / jh_publish_one,
-- which apply permissions and freeze checks before invoking it as their owner.
revoke execute on function public.jh_rebuild_paper(uuid, uuid) from authenticated, service_role;
