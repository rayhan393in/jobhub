-- ============================================================================
-- Live Exam — a published exam with no paper is not published.
--
-- Found in production immediately after the migration: four routine exams were
-- sitting at `status = 'published'` with zero rows in `exam_papers`, because the
-- old registry button only flipped the status. `jh_publish_schedules()` skipped
-- them as "already published", which would have left them unanswerable forever.
--
-- Two changes:
--
--   1. `jh_publish_one()` now distinguishes the three real cases:
--        - draft                          → publish (builds the paper)
--        - published WITH a paper         → already done, nothing to do
--        - published WITHOUT a paper      → repair: build the paper now
--      The third case is the bug, and "already published" was the wrong answer.
--
--   2. The batch calls `jh_publish_one()` for every id it was given, instead of
--      pre-skipping anything whose status is not 'draft'. The single-exam
--      function is the one place that decides what "already" means, so the
--      batch cannot disagree with it.
-- ============================================================================

drop function if exists public.jh_publish_one(uuid);

create or replace function public.jh_publish_one(p_schedule_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_exam    public.exam_schedules;
  v_result  jsonb;
  v_paper   uuid;
begin
  if not public.jh_has_permission('exam.publish') then
    raise exception 'প্রকাশের অনুমতি নেই।' using errcode = '42501';
  end if;

  select * into v_exam from public.exam_schedules where id = p_schedule_id;
  if not found then
    raise exception 'পরীক্ষাটি পাওয়া যায়নি' using errcode = 'P0002';
  end if;

  -- Case 2: genuinely published — the paper exists and the student can sit it.
  if v_exam.status = 'published' then
    select p.id into v_paper
      from public.exam_papers p
     where p.schedule_id = v_exam.id
     order by p.created_at desc
     limit 1;

    if v_paper is not null then
      return jsonb_build_object(
        'id', v_exam.id, 'published', true, 'already', true, 'paper_id', v_paper
      );
    end if;

    -- Case 3: published by the old status flip, never built. Repair it through
    -- the same path an edit uses, which keeps any previous paper on record and
    -- re-checks the bank. A started exam cannot be repaired — say so instead.
    if now() >= v_exam.starts_at then
      return jsonb_build_object(
        'id', v_exam.id, 'published', false, 'already', false, 'repaired', false,
        'error', 'প্রশ্নপত্র ছাড়া প্রকাশিত, কিন্তু সময় শুরু হয়ে গেছে — কেউ অংশ নিতে পারবে না, তাই সময় বদলে ডুপ্লিকেট করুন'
      );
    end if;

    begin
      v_paper := public.jh_rebuild_paper(v_exam.id, auth.uid());
      return jsonb_build_object(
        'id', v_exam.id, 'published', true, 'already', false, 'repaired', true, 'paper_id', v_paper
      );
    exception when others then
      return jsonb_build_object(
        'id', v_exam.id, 'published', false, 'already', false, 'repaired', false,
        'error', public.jh_publish_failure_bn(sqlerrm)
      );
    end;
  end if;

  -- Case 1: a draft. `jh_publish_schedule` owns the checks and the build.
  begin
    v_result := public.jh_publish_schedule(p_schedule_id);
    return jsonb_build_object(
      'id', p_schedule_id,
      'published', true,
      'already', coalesce((v_result->>'already_published')::boolean, false),
      'paper_id', v_result->>'paper_id'
    );
  exception when others then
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

-- The batch no longer pre-decides; it asks `jh_publish_one` about every id.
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
  v_repaired  int := 0;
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
    v_one := public.jh_publish_one(v_id);
    v_results := v_results || v_one;

    if coalesce((v_one->>'repaired')::boolean, false) then
      v_repaired := v_repaired + 1;
      v_published := v_published + 1;
    elsif (v_one->>'published')::boolean then
      if coalesce((v_one->>'already')::boolean, false) then
        v_already := v_already + 1;
      else
        v_published := v_published + 1;
      end if;
    else
      v_failed := v_failed + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'requested', array_length(p_ids, 1),
    'published', v_published,
    'failed', v_failed,
    'already', v_already,
    'repaired', v_repaired,
    'results', v_results
  );
end;
$$;

revoke all on function public.jh_publish_schedules(uuid, uuid[]) from public, anon;
grant execute on function public.jh_publish_schedules(uuid, uuid[]) to authenticated, service_role;
