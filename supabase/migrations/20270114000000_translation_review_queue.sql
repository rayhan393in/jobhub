-- ============================================================================
-- Title translation review queue
--
-- Why this exists: `title_en` on topics/subtopics/micro_topics was populated by
-- copying the Bangla title for most rows (1,341 of 1,341 micro topics, 928 of
-- 1,236 subtopics). `/en` routing cannot ship on top of that data, and the site
-- currently renders `title_bn`, so the wrong values are invisible until an
-- English surface exposes them — exactly the kind of defect that ships quietly.
--
-- Design constraints:
--   1. AI output never touches the taxonomy tables directly. Gemini drafts into
--      `translation_queue`; a human approves; only then does the approved text
--      reach `title_en`. This is the same contract as the question bank's
--      `status='pending_review'`.
--   2. Applying is additive in the useful sense: the previous value is kept in
--      the queue row (`source_title_en`), so every applied translation can be
--      diffed and reverted row-by-row without a restore.
--   3. Nothing mutates without a staff session. Reads are gated to staff too:
--      drafts are internal working material, not public content.
--
-- Layer: the queue is a table + one function. Region checkboxes are *not*
-- stored here only — see `jh_count_missing_translations`.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Which titles are still Bangla
-- ---------------------------------------------------------------------------
-- One definition of "needs translation", so the queue, the counters and any
-- future report agree. A title is untranslated when it contains at least one
-- Bengali codepoint (U+0980–U+09FF). Pure-Latin values are already English;
-- values with no letters at all (e.g. "(3-5)") have nothing to translate.
create or replace function public.jh_title_needs_translation(p_title text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(p_title ~ '[ঀ-৿]', false);
$$;

-- Not callable by anon: nothing anonymous needs the predicate, and the
-- lockdown test asserts that only two helpers stay public.
revoke all on function public.jh_title_needs_translation(text) from public;

comment on function public.jh_title_needs_translation(text) is
  'True when a title contains Bengali codepoints (U+0980–U+09FF), i.e. title_en still holds Bangla.';

-- ---------------------------------------------------------------------------
-- 2. The review queue
-- ---------------------------------------------------------------------------
create table if not exists public.translation_queue (
  id            uuid primary key default gen_random_uuid(),
  -- Four taxonomy levels share one queue. `entity_level` picks the table and
  -- `entity_id` names the row; no cross-table foreign key is possible, so the
  -- apply function re-checks the row still exists before writing.
  entity_level  text not null check (entity_level in ('topic', 'subtopic', 'micro_topic')),
  entity_id     uuid not null,
  -- Denormalised so the reviewer can see where a term lives without a join
  -- across three tables, and so the row survives the entity being renamed.
  subject_label_bn text not null default '',
  topic_label_bn   text not null default '',
  title_bn      text not null,
  -- The value in title_en at draft time. Kept for the diff shown to the
  -- reviewer and for revert; never overwritten by `apply`.
  source_title_en text not null,
  proposed_en   text not null,
  -- 'bangla' = the draft replaced a Bangla copy; 'improve' = a human asked for
  -- a better English wording over an existing English value.
  draft_reason  text not null default 'bangla' check (draft_reason in ('bangla', 'improve')),
  status        text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'applied', 'reverted')),
  model         text,
  batch_id      uuid,
  reviewed_by   uuid references public.profiles(id) on delete set null,
  reviewed_at   timestamptz,
  applied_by    uuid references public.profiles(id) on delete set null,
  applied_at    timestamptz,
  note          text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  -- One open draft per row. Re-drafting replaces the pending row instead of
  -- piling up duplicates the reviewer has to triage.
  unique (entity_level, entity_id)
);

create index if not exists translation_queue_status_idx
  on public.translation_queue (status, created_at desc);
create index if not exists translation_queue_batch_idx
  on public.translation_queue (batch_id);
create index if not exists translation_queue_entity_idx
  on public.translation_queue (entity_level, entity_id);

drop trigger if exists translation_queue_touch on public.translation_queue;
create trigger translation_queue_touch
  before update on public.translation_queue
  for each row execute function public.jh_touch_updated_at();

alter table public.translation_queue enable row level security;
-- FORCE matters: without it the table owner (and any SECURITY DEFINER function
-- running as the owner) skips RLS entirely. tests/db/schema.test.ts asserts this
-- on every public table.
alter table public.translation_queue force row level security;

-- Staff read the queue; only taxonomy managers write to it. There is no anon
-- policy at all — an unauthenticated visitor cannot see draft translations.
drop policy if exists "staff reads translation queue" on public.translation_queue;
create policy "staff reads translation queue"
  on public.translation_queue for select to authenticated
  using (public.jh_is_staff());

drop policy if exists "taxonomy managers write translation queue" on public.translation_queue;
create policy "taxonomy managers write translation queue"
  on public.translation_queue for all to authenticated
  using (public.jh_has_permission('taxonomy.manage'))
  with check (public.jh_has_permission('taxonomy.manage'));

revoke all on public.translation_queue from anon;

-- ---------------------------------------------------------------------------
-- 3. How much is left to translate, per level
-- ---------------------------------------------------------------------------
-- The dashboard needs four numbers and the reviewer needs to know the draft
-- covers them. Counting in SQL beats shipping 1,603 rows to the browser just to
-- call .length.
create or replace function public.jh_count_missing_translations()
returns table (
  entity_level text,
  total_rows   bigint,
  missing_rows bigint,
  queued_rows  bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with levels as (
    select 'topic'::text as entity_level, count(*)::bigint as total_rows,
           count(*) filter (where public.jh_title_needs_translation(title_en))::bigint as missing_rows
    from public.topics
    union all
    select 'subtopic', count(*),
           count(*) filter (where public.jh_title_needs_translation(title_en))
    from public.subtopics
    union all
    select 'micro_topic', count(*),
           count(*) filter (where public.jh_title_needs_translation(title_en))
    from public.micro_topics
  )
  select
    l.entity_level,
    l.total_rows,
    l.missing_rows,
    coalesce(q.queued_rows, 0)::bigint
  from levels l
  left join (
    select entity_level, count(*)::bigint as queued_rows
    from public.translation_queue
    where status in ('pending', 'approved')
    group by entity_level
  ) q on q.entity_level = l.entity_level
  order by case l.entity_level
    when 'topic' then 1 when 'subtopic' then 2 else 3 end;
$$;

-- Supabase grants EXECUTE on new functions to `anon`/`authenticated` through the
-- `public` role's default privileges, so `revoke ... from anon` is a no-op here:
-- the anon grant is not held directly. Revoking from PUBLIC is what actually
-- closes the door (verified with has_function_privilege afterwards).
grant execute on function public.jh_count_missing_translations() to authenticated;
revoke all on function public.jh_count_missing_translations() from public;

-- ---------------------------------------------------------------------------
-- 4. Apply an approved draft to the real table
-- ---------------------------------------------------------------------------
-- Only 'approved' rows move. The function:
--   - re-checks the entity still exists (a deleted subtopic must not resurrect),
--   - refuses to clobber a title that a human edited since the draft was made
--     (source_title_en is stale ⇒ the queue row is marked 'rejected' with a
--     note instead of silently overwriting newer work),
--   - records who applied it and when.
--
-- Returns one row per requested id so the caller can report partial success.
create or replace function public.jh_apply_translations(p_ids uuid[])
returns table (id uuid, entity_level text, entity_id uuid, applied boolean, reason text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row     public.translation_queue%rowtype;
  v_current text;
  v_exists  boolean;
  v_missing uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not public.jh_has_permission('taxonomy.manage') then
    raise exception 'taxonomy.manage permission required' using errcode = '42501';
  end if;
  if p_ids is null or array_length(p_ids, 1) = 0 then
    raise exception 'No rows selected' using errcode = '22023';
  end if;
  if array_length(p_ids, 1) > 2000 then
    raise exception 'Apply at most 2000 rows at a time' using errcode = '22023';
  end if;

  for v_row in
    select * from public.translation_queue
    where translation_queue.id = any(p_ids)
    for update
  loop
    -- Only approved drafts are applicable.
    if v_row.status <> 'approved' then
      id := v_row.id; entity_level := v_row.entity_level; entity_id := v_row.entity_id;
      applied := false; reason := 'not approved';
      return next;
      continue;
    end if;

    -- Locate the entity and its current English title.
    v_exists := false;
    v_current := null;
    if v_row.entity_level = 'topic' then
      select true, title_en into v_exists, v_current from public.topics where topics.id = v_row.entity_id;
    elsif v_row.entity_level = 'subtopic' then
      select true, title_en into v_exists, v_current from public.subtopics where subtopics.id = v_row.entity_id;
    elsif v_row.entity_level = 'micro_topic' then
      select true, title_en into v_exists, v_current from public.micro_topics where micro_topics.id = v_row.entity_id;
    end if;

    if not coalesce(v_exists, false) then
      update public.translation_queue set status = 'rejected', note = 'entity no longer exists'
      where translation_queue.id = v_row.id;
      id := v_row.id; entity_level := v_row.entity_level; entity_id := v_row.entity_id;
      applied := false; reason := 'entity no longer exists';
      return next;
      continue;
    end if;

    -- Stale draft guard: someone changed title_en after the draft was made.
    if coalesce(v_current, '') is distinct from coalesce(v_row.source_title_en, '') then
      update public.translation_queue
         set status = 'rejected',
             note = 'title_en changed after this draft was made; re-draft needed'
      where translation_queue.id = v_row.id;
      id := v_row.id; entity_level := v_row.entity_level; entity_id := v_row.entity_id;
      applied := false; reason := 'stale draft';
      return next;
      continue;
    end if;

    -- Write the translation.
    if v_row.entity_level = 'topic' then
      update public.topics set title_en = v_row.proposed_en where topics.id = v_row.entity_id;
    elsif v_row.entity_level = 'subtopic' then
      update public.subtopics set title_en = v_row.proposed_en where subtopics.id = v_row.entity_id;
    else
      update public.micro_topics set title_en = v_row.proposed_en where micro_topics.id = v_row.entity_id;
    end if;

    update public.translation_queue
       set status = 'applied', applied_by = auth.uid(), applied_at = now()
     where translation_queue.id = v_row.id;

    id := v_row.id; entity_level := v_row.entity_level; entity_id := v_row.entity_id;
    applied := true; reason := 'ok';
    return next;
  end loop;

  -- Any requested id that does not exist at all still gets a row back, so the
  -- caller can match the response 1:1 with the request.
  for v_missing in
    select t.u from unnest(p_ids) as t(u)
    where not exists (select 1 from public.translation_queue q where q.id = t.u)
  loop
    id := v_missing; entity_level := null; entity_id := null;
    applied := false; reason := 'not found';
    return next;
  end loop;
end;
$$;

grant execute on function public.jh_apply_translations(uuid[]) to authenticated;
revoke all on function public.jh_apply_translations(uuid[]) from public;

-- ---------------------------------------------------------------------------
-- 5. Undo an applied translation
-- ---------------------------------------------------------------------------
-- Source_title_en is enough to restore the exact previous value. Reverting is
-- itself auditable: the queue row flips to 'reverted' and keeps both values.
create or replace function public.jh_revert_translation(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.translation_queue%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not public.jh_has_permission('taxonomy.manage') then
    raise exception 'taxonomy.manage permission required' using errcode = '42501';
  end if;

  select * into v_row from public.translation_queue where translation_queue.id = p_id for update;
  if not found then
    raise exception 'Translation row not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'applied' then
    raise exception 'Only applied translations can be reverted' using errcode = '22023';
  end if;

  if v_row.entity_level = 'topic' then
    update public.topics set title_en = v_row.source_title_en where topics.id = v_row.entity_id;
  elsif v_row.entity_level = 'subtopic' then
    update public.subtopics set title_en = v_row.source_title_en where subtopics.id = v_row.entity_id;
  else
    update public.micro_topics set title_en = v_row.source_title_en where micro_topics.id = v_row.entity_id;
  end if;

  update public.translation_queue
     set status = 'reverted', reviewed_by = auth.uid(), reviewed_at = now()
   where translation_queue.id = p_id;

  return true;
end;
$$;

grant execute on function public.jh_revert_translation(uuid) to authenticated;
revoke all on function public.jh_revert_translation(uuid) from public;
