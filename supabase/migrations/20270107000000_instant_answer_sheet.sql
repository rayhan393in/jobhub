-- ---------------------------------------------------------------------------
-- ২০২৭-০১-০৭ · জমা দিলেই উত্তরপত্র
--
-- চাওয়া: "exam submit korlei uttorpotro dio, leaderboard publish hhowar agy"।
--
-- নিয়ম (সততা আগে, তারপর গতি)
--   ১. শিক্ষার্থী পরীক্ষা জমা দিলেই তার নিজের উত্তরপত্র (OMR ধাঁচে) তৈরি —
--      এতে তার দেওয়া উত্তর থাকল, সঠিক উত্তর নয়।
--   ২. সঠিক উত্তর/ভের্ডিক্ট তখনই দেখানো যায় যখন তা নিরাপদ: হয় ফলাফল প্রকাশের
--      সময় হয়ে গেছে, নয়তো (অ্যাডমিনের সম্মতিতে) ওই পরীক্ষার আর কেউ লিখছে না।
--      অন্য কেউ তখনো লিখছে — এমন অবস্থায় কী দেখাবেন আগে জমা দেওয়া শিক্ষার্থী
--      বাকিদের উত্তর বলে দিতে পারে। তাই এই অবস্থায় শুধু নিজের উত্তরপত্র।
--   ৩. লিডারবোর্ড আলাদা — আগের মতোই `result_release_at`-এ প্রকাশ পায়।
--
-- অ্যাডমিন সুইচ: system_settings.result_policy
--   { "answer_sheet_on_submit": true }
-- ---------------------------------------------------------------------------

insert into public.system_settings (key, value)
values ('result_policy', '{"answer_sheet_on_submit": true}'::jsonb)
on conflict (key) do nothing;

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

-- ---------------------------------------------------------------------------
-- উত্তরপত্রের জন্য প্রয়োজনীয় তথ্য জমা দেওয়ার আগেই পাঠানো হয়
--
-- `jh_get_attempt_paper` এখন `answer_sheet_on_submit` চাবিটিও দেয়, যাতে UI
-- জানতে পারে অ্যাডমিন এই সুবিধা চালু রেখেছেন কি না (বন্ধ থাকলে ফলাফল পাতায়
-- "আপনার উত্তরপত্র" অংশটি দেখানো হয় না — বিভ্রান্তি নয়)।
-- সঠিক উত্তর এখানে কখনোই যায় না — সেটি আলাদা ফাংশনে, প্রকাশের নিয়ম মেনে।
-- ---------------------------------------------------------------------------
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
begin
  select * into v_attempt from public.exam_attempts where id = p_attempt_id;
  if not found then
    raise exception 'Attempt not found' using errcode = 'P0002';
  end if;
  if v_attempt.user_id <> v_user and not public.jh_has_permission('attempt.inspect') then
    raise exception 'Not authorized for this attempt' using errcode = '42501';
  end if;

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
        'source', q.source,
        'year', q.year
      ) as qjson
    from public.exam_questions eq
    join public.questions q on q.id = eq.question_id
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
    'attempt', to_jsonb(v_attempt) - 'ip_hash' - 'user_agent' - 'idempotency_key',
    'server_now', now(),
    'questions', coalesce(v_questions, '[]'::jsonb),
    'saved_answers', coalesce(v_answers, '[]'::jsonb),
    'answer_sheet_on_submit', coalesce((v_policy->>'answer_sheet_on_submit')::boolean, true)
  );
end;
$$;

revoke all on function public.jh_get_attempt_paper(uuid) from public, anon;
grant execute on function public.jh_get_attempt_paper(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- শিক্ষার্থীর নিজের মূল্যায়ন (self-check)
--
-- চাওয়া: "checkbox dia ekta checkbox a right wrong not answered, others
-- option add korio" — অর্থাৎ উত্তরপত্রে শিক্ষার্থী নিজেই টিক দিতে পারবে:
-- সঠিক / ভুল / দেওয়া হয়নি, আর সাথে "পরে দেখব" (review)।
--
-- এই টিক সম্পূর্ণ শিক্ষার্থীর নিজের — স্কোর, র‍্যাঙ্ক বা ভের্ডিক্টে এর কোনো
-- প্রভাব নেই। তাই এটি প্রশ্নের উত্তরের পাশে আলাদা jsonb-তে রাখা হয়, যাতে
-- ভবিষ্যতে কোনো হিসাব ভুল করে এটিকে "উত্তর" ভেবে না ফেলে।
--   { "correct": true } | { "wrong": true } | { "not_answered": true } | {}
--   review চিহ্ন আগের মতোই `marked_for_review`-এ থাকে।
-- ---------------------------------------------------------------------------
alter table public.student_answers
  add column if not exists student_marks jsonb not null default '{}'::jsonb;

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
  v_now timestamptz := now();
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
