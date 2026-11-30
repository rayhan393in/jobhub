-- ============================================================================
-- Live Exam — publishing actually makes the exam a real, answerable paper; and
-- "publish all" is one honest transaction.
--
-- Two defects were reported from the admin UI:
--
--   1. The registry's "প্রকাশ" button only flipped `status` to 'published'. It
--      never called `jh_publish_schedule()`, so no paper was built, no
--      composition was validated and the availability gate never ran. The
--      student side opens an attempt against the SCHEDULE's paper — publishing
--      that way produced an exam nobody could sit. (The detail drawer's button
--      had the same gap; only the old /api/admin/exams route used the RPC.)
--
--   2. There was no way to publish a whole routine at once. Doing it in the
--      browser means N requests against an endpoint that accepts one id, which
--      half-finishes and leaves the admin guessing. `jh_publish_schedules()`
--      publishes a batch in ONE transaction, in date order, and reports each
--      exam's outcome instead of stopping at the first failure.
--
-- Nothing here weakens the freeze rule: a published exam that has started, or
-- that anybody has answered, is still refused by `jh_guard_exam_freeze`. This
-- function pre-checks the same conditions only to produce a readable per-exam
-- reason rather than an exception.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Precise publish failures.
--
--    `jh_publish_schedule` raises the same way whoever calls it (the daily
--    generator, the automation, this module), so its Bengali messages are mapped
--    here rather than duplicated. The English pattern is the stable part; the
--    numbers in it are kept so the admin can see how short the bank is.
-- ---------------------------------------------------------------------------
drop function if exists public.jh_publish_failure_bn(text);

create or replace function public.jh_publish_failure_bn(p_message text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_message is null or btrim(p_message) = '' then 'প্রকাশ করা যায়নি'
    when p_message ~* 'start time must be in the future'
      then 'শুরুর সময় পার হয়ে গেছে — সময় বদলে ভবিষ্যতে নিয়ে যান'
    when p_message ~* 'course is not published'
      then 'কোর্সটি প্রকাশিত নয় — আগে কোর্স প্রকাশ করুন'
    when p_message ~* 'insufficient verified questions'
      then 'প্রশ্নপত্র তৈরিতে ' || coalesce(substring(p_message from '[(]([0-9]+) missing'), '?')
           || 'টি প্রশ্ন কম আছে'
    when p_message ~* 'only ([0-9]+) verified questions available'
      then 'ব্যাংকে মাত্র ' || coalesce(substring(p_message from 'Only ([0-9]+)'), '?')
           || 'টি যাচাইকৃত প্রশ্ন আছে — প্রয়োজন '
           || coalesce(substring(p_message from '([0-9]+) required'), '?') || 'টি'
    when p_message ~* 'paper composition produced no questions'
      then 'কোনো প্রশ্ন মেলেনি — রুটিনের বিষয়/টপিকে যথেষ্ট প্রশ্ন নেই'
    when p_message ~* 'only draft schedules'
      then 'এটি ড্রাফট নয় — আগেই প্রকাশিত বা বাতিল'
    when p_message ~* 'results cannot be released before'
      then 'ফলাফল প্রকাশের সময় পরীক্ষা শেষের পরে হতে হবে'
    when p_message ~* 'end time must be after'
      then 'শেষের সময় শুরুর সময়ের পরে হতে হবে'
    else 'প্রকাশ করা যায়নি: ' || btrim(p_message)
  end;
$$;

revoke all on function public.jh_publish_failure_bn(text) from public, anon;

-- ---------------------------------------------------------------------------
-- 2. One exam, with the failure translated.
--    Returns { id, published, already, error }.
-- ---------------------------------------------------------------------------
drop function if exists public.jh_publish_one(uuid);

create or replace function public.jh_publish_one(p_schedule_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
begin
  -- Same permission the route requires, checked again in the database so the
  -- function is safe to call from anywhere. `jh_publish_schedule` checks it too,
  -- but this way the refusal is about the action, not the RPC.
  if not public.jh_has_permission('exam.publish') then
    raise exception 'প্রকাশের অনুমতি নেই।' using errcode = '42501';
  end if;

  begin
    v_result := public.jh_publish_schedule(p_schedule_id);
    return jsonb_build_object(
      'id', p_schedule_id,
      'published', true,
      'already', coalesce((v_result->>'already_published')::boolean, false),
      'paper_id', v_result->>'paper_id'
    );
  exception when others then
    -- Translatable, per-exam failure. The caller decides whether to stop; a
    -- batch keeps going and reports this one.
    return jsonb_build_object(
      'id', p_schedule_id,
      'published', false,
      'already', false,
      'error', public.jh_publish_failure_bn(sqlerrm)
    );
  end;
end;
$$;

revoke all on function public.jh_publish_one(uuid) from public, anon;
grant execute on function public.jh_publish_one(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. A batch, in ONE transaction, in date order.
--
--    `p_ids` may hold up to 200 ids; they must all belong to `p_course_id`, and
--    that is verified — the ids came from the browser.
--
--    Failure policy: keep going. Publishing 90 days where day 12 has an empty
--    question pool must not roll back the 11 that were fine, so each exam's
--    result is collected and nothing is raised for a per-exam refusal. The whole
--    call still fails atomically if the CALLER is not allowed or the ids are not
--    this course's.
-- ---------------------------------------------------------------------------
drop function if exists public.jh_publish_schedules(uuid, uuid[]);

create or replace function public.jh_publish_schedules(p_course_id uuid, p_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id        uuid;
  v_other     int;
  v_published int := 0;
  v_failed    int := 0;
  v_already   int := 0;
  v_one       jsonb;
  v_results   jsonb := '[]'::jsonb;
begin
  if not public.jh_has_permission('exam.publish') then
    raise exception 'প্রকাশের অনুমতি নেই।' using errcode = '42501';
  end if;

  if p_ids is null or array_length(p_ids, 1) is null then
    raise exception 'কোনো পরীক্ষা বাছাই করা হয়নি।' using errcode = '22023';
  end if;

  if array_length(p_ids, 1) > 200 then
    raise exception 'একবারে সর্বোচ্চ ২০০টি পরীক্ষা প্রকাশ করা যায়।' using errcode = '22023';
  end if;

  -- Every id must be this course's. A mixed payload is a client bug, not a
  -- reason to publish half of another course's exams.
  select count(*) into v_other
    from unnest(p_ids) as t(id)
   where not exists (
     select 1 from public.exam_schedules e
      where e.id = t.id and e.course_id = p_course_id
   );
  if v_other > 0 then
    raise exception 'বাছাই করা পরীক্ষাগুলো এই কোর্সের নয়।' using errcode = '22023';
  end if;

  for v_id in
    select e.id
      from public.exam_schedules e
     where e.id = any (p_ids)
     order by e.starts_at, e.id
  loop
    -- Skip explicitly rather than raising, so the summary can say "already".
    if exists (
      select 1 from public.exam_schedules e
       where e.id = v_id and e.status <> 'draft'
    ) then
      v_already := v_already + 1;
      v_results := v_results || jsonb_build_object(
        'id', v_id, 'published', false, 'already', true,
        'error', 'ইতিমধ্যে প্রকাশিত বা বাতিল — কিছু করা হয়নি'
      );
      continue;
    end if;

    v_one := public.jh_publish_one(v_id);
    v_results := v_results || v_one;
    if (v_one->>'published')::boolean then
      v_published := v_published + 1;
    else
      v_failed := v_failed + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'requested', array_length(p_ids, 1),
    'published', v_published,
    'failed', v_failed,
    'already', v_already,
    'results', v_results
  );
end;
$$;

revoke all on function public.jh_publish_schedules(uuid, uuid[]) from public, anon;
grant execute on function public.jh_publish_schedules(uuid, uuid[]) to authenticated, service_role;
