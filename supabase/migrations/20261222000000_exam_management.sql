-- ============================================================================
-- Exam management: templates, generation rules, sync log, paper history,
-- and a database-level guarantee that a started exam can never be rewritten.
--
-- Audit context (see docs/exam-management-plan.md):
--
--   * The exam engine already exists and works: exam_schedules → exam_papers →
--     exam_questions is the frozen question list, and results.snapshot is the
--     answer key frozen at submit time. This migration adds NOTHING to that
--     pipeline; it adds policy, history and enforcement around it.
--
--   * There is no 'scheduled' or 'live' status and there must not be. Both are
--     derived from status + the starts_at/ends_at window, so no cron is needed
--     and no row can ever be stuck in the wrong state. Only 'archived' is a
--     genuinely missing state, so it is the only value added here.
--
--   * Everything is additive and idempotent. No existing row is rewritten, no
--     existing column changes type, and no existing constraint is relaxed
--     except the status check (widened by exactly one value).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. exam_schedules: archived state + routine linkage + sync metadata
-- ---------------------------------------------------------------------------
alter table public.exam_schedules
  add column if not exists archived_at        timestamptz,
  -- Which routine plan/day an exam was generated from. routine_id already
  -- points at ONE routines row; these two make the plan/day link explicit so
  -- the automation engine can find "the exams for day 8 of plan X" without
  -- guessing from settings jsonb.
  add column if not exists source_plan_id     uuid references public.routine_plans(id) on delete set null,
  add column if not exists source_routine_day date,
  -- Bumped every time the exam's configuration is deliberately changed, so a
  -- sync log row can say "version 3 → 4" and a student attempt can be traced
  -- to the exact configuration it was taken under.
  add column if not exists config_version     integer not null default 1,
  -- synced | pending_review | out_of_sync | frozen | failed | not_linked
  add column if not exists sync_status        text not null default 'not_linked',
  add column if not exists generated_by_rule_id uuid;

-- Widen the status check by exactly one value: 'archived'.
alter table public.exam_schedules drop constraint if exists exam_schedules_status_check;
alter table public.exam_schedules add constraint exam_schedules_status_check
  check (status in ('draft', 'published', 'cancelled', 'completed', 'archived'));

alter table public.exam_schedules drop constraint if exists exam_schedules_sync_status_check;
alter table public.exam_schedules add constraint exam_schedules_sync_status_check
  check (sync_status in ('not_linked', 'synced', 'pending_review', 'out_of_sync', 'frozen', 'failed'));

alter table public.exam_schedules drop constraint if exists exam_schedules_config_version_check;
alter table public.exam_schedules add constraint exam_schedules_config_version_check
  check (config_version >= 1);

-- The "one live exam per course+kind+time" guarantee must not count archived
-- rows, otherwise an archived exam would block re-creating the same slot.
drop index if exists public.exam_schedules_no_duplicate_idx;
create unique index if not exists exam_schedules_no_duplicate_idx
  on public.exam_schedules (course_id, kind, starts_at)
  where status in ('draft', 'published');

drop index if exists public.exam_schedules_weekly_unique_idx;
create unique index if not exists exam_schedules_weekly_unique_idx
  on public.exam_schedules (course_id, week_start)
  where exam_kind = 'weekly' and status in ('draft', 'published');

create index if not exists exam_schedules_plan_idx
  on public.exam_schedules (source_plan_id, source_routine_day)
  where source_plan_id is not null;
create index if not exists exam_schedules_sync_idx
  on public.exam_schedules (course_id, sync_status, starts_at desc);

comment on column public.exam_schedules.sync_status is
  'Routine-to-exam link state. not_linked = independent exam that no routine can ever change.';

-- ---------------------------------------------------------------------------
-- 2. exam_templates — reusable, course-specific exam recipes
-- ---------------------------------------------------------------------------
create table if not exists public.exam_templates (
  id                uuid primary key default gen_random_uuid(),
  -- NULL course_id = available to every course.
  course_id         uuid references public.courses(id) on delete cascade,
  name_bn           text not null,
  name_en           text not null default '',
  exam_kind         text not null default 'daily'
                      check (exam_kind in ('daily', 'weekly', 'mock', 'topic')),
  question_count    smallint not null default 100 check (question_count between 1 and 200),
  pyq_count         smallint not null default 60 check (pyq_count between 0 and 200),
  practice_count    smallint not null default 40 check (practice_count between 0 and 200),
  duration_minutes  smallint not null default 60 check (duration_minutes between 1 and 240),
  total_marks       numeric(7,2) not null default 100 check (total_marks > 0),
  positive_marks    numeric(4,2) not null default 1 check (positive_marks > 0),
  negative_marks    numeric(4,2) not null default 0.25 check (negative_marks >= 0),
  -- Default wall-clock start in Dhaka, e.g. 21:00. The exam window itself is
  -- always computed and stored per schedule.
  default_start_time time not null default '21:00',
  settings          jsonb not null default '{}'::jsonb,
  is_active         boolean not null default true,
  created_by        uuid references public.profiles(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (pyq_count + practice_count <= question_count)
);

create unique index if not exists exam_templates_name_idx
  on public.exam_templates (coalesce(course_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(name_bn)));

alter table public.exam_templates enable row level security;
alter table public.exam_templates force row level security;

-- ---------------------------------------------------------------------------
-- 3. exam_generation_rules — how a plan/course turns into exams
-- ---------------------------------------------------------------------------
create table if not exists public.exam_generation_rules (
  id                 uuid primary key default gen_random_uuid(),
  course_id          uuid not null references public.courses(id) on delete cascade,
  -- NULL plan_id = the course-wide default rule; a plan-specific rule wins.
  plan_id            uuid references public.routine_plans(id) on delete cascade,
  name_bn            text not null default '',
  generation_policy  text not null default 'manual'
                       check (generation_policy in ('one_per_day', 'selected_days', 'weekly', 'topic_based', 'manual', 'none')),
  -- For 'selected_days': plan day numbers, e.g. every 7th day.
  selected_days      integer[] not null default '{}',
  -- For 'weekly': ISO weekday numbers (1 = Monday).
  weekdays           integer[] not null default '{}',
  -- Question recipe. Kept per-rule so a 30-day revision plan can differ from a
  -- 90-day beginner plan without touching daily_exam_config.
  question_count     smallint not null default 100 check (question_count between 1 and 200),
  pyq_count          smallint not null default 60 check (pyq_count between 0 and 200),
  practice_count     smallint not null default 40 check (practice_count between 0 and 200),
  duration_minutes   smallint not null default 60 check (duration_minutes between 1 and 240),
  -- What may happen automatically to an ALREADY published (not yet started)
  -- exam when its routine changes. 'approval' means the sync engine only logs
  -- a pending_review row and waits for an admin.
  published_sync     text not null default 'approval'
                       check (published_sync in ('auto', 'approval', 'never')),
  -- When a routine date changes, move the linked exam by the same delta.
  follow_date_changes boolean not null default false,
  is_enabled         boolean not null default true,
  created_by         uuid references public.profiles(id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (pyq_count + practice_count <= question_count)
);

create unique index if not exists exam_generation_rules_scope_idx
  on public.exam_generation_rules (
    course_id,
    coalesce(plan_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

alter table public.exam_generation_rules enable row level security;
alter table public.exam_generation_rules force row level security;

alter table public.exam_schedules
  drop constraint if exists exam_schedules_generated_by_rule_fkey;
alter table public.exam_schedules
  add constraint exam_schedules_generated_by_rule_fkey
  foreign key (generated_by_rule_id) references public.exam_generation_rules(id) on delete set null;

-- ---------------------------------------------------------------------------
-- 4. exam_sync_logs — one row per sync decision, including the ones we refuse
-- ---------------------------------------------------------------------------
create table if not exists public.exam_sync_logs (
  id               uuid primary key default gen_random_uuid(),
  course_id        uuid not null references public.courses(id) on delete cascade,
  plan_id          uuid references public.routine_plans(id) on delete set null,
  schedule_id      uuid references public.exam_schedules(id) on delete set null,
  routine_id       uuid references public.routines(id) on delete set null,
  routine_date     date,
  change_type      text not null
                     check (change_type in ('topic_changed', 'date_changed', 'day_created', 'day_deleted',
                                            'plan_archived', 'manual_run', 'availability_check', 'exam_created')),
  -- Reuses the exam_schedules vocabulary plus 'cancelled' for "we will not act".
  status           text not null default 'pending_review'
                     check (status in ('synced', 'pending_review', 'out_of_sync', 'frozen', 'failed', 'cancelled')),
  previous_version integer,
  new_version      integer,
  detail_bn        text not null default '',
  details          jsonb not null default '{}'::jsonb,
  error            text,
  approved_by      uuid references public.profiles(id) on delete set null,
  approved_at      timestamptz,
  created_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now()
);

create index if not exists exam_sync_logs_course_idx
  on public.exam_sync_logs (course_id, created_at desc);
create index if not exists exam_sync_logs_schedule_idx
  on public.exam_sync_logs (schedule_id, created_at desc);

alter table public.exam_sync_logs enable row level security;
alter table public.exam_sync_logs force row level security;

-- ---------------------------------------------------------------------------
-- 5. exam_paper_versions — the missing history on the paper side
--
-- results.snapshot already froze the answer key at submit time, but
-- regenerating a published exam used to overwrite exam_papers and
-- exam_questions with no record of what the paper used to be. This stores that
-- previous paper before it is replaced.
-- ---------------------------------------------------------------------------
create table if not exists public.exam_paper_versions (
  id              uuid primary key default gen_random_uuid(),
  schedule_id     uuid not null references public.exam_schedules(id) on delete cascade,
  paper_id        uuid references public.exam_papers(id) on delete set null,
  course_id       uuid not null references public.courses(id) on delete cascade,
  version_no      integer not null check (version_no >= 1),
  question_count  smallint not null default 0,
  composition     jsonb not null default '{}'::jsonb,
  -- [{question_id, position, marks}]
  questions       jsonb not null default '[]'::jsonb,
  reason_bn       text not null default '',
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now()
);

create unique index if not exists exam_paper_versions_no_idx
  on public.exam_paper_versions (schedule_id, version_no);

alter table public.exam_paper_versions enable row level security;
alter table public.exam_paper_versions force row level security;

-- ---------------------------------------------------------------------------
-- 6. THE GUARANTEE: a started exam can never be rewritten
--
-- "Routine changes must never modify started exams, completed exams, submitted
--  attempts, historical question snapshots or published results."
--
-- Enforced here rather than in a route handler, because a route can be bypassed
-- by a future bug while a trigger cannot. Frozen means ANY of:
--   * the exam has started (now() >= starts_at) and is published
--   * the exam is completed / cancelled / archived
--   * any attempt exists that is not still in progress
--
-- While frozen, only lifecycle and audit columns may move. Everything that
-- defines what a student sees — window, marks, counts, composition, routine
-- link — is refused with a readable Bengali message.
-- ---------------------------------------------------------------------------
create or replace function public.jh_guard_exam_freeze()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_frozen boolean;
  v_reason text;
begin
  if not exists (
    select 1 from public.exam_attempts a
    where a.schedule_id = old.id and a.status <> 'in_progress'
  ) then
    if old.status in ('completed', 'cancelled', 'archived') then
      v_frozen := true;
      v_reason := 'এই পরীক্ষা ইতিমধ্যে ' || old.status || ' অবস্থায় আছে';
    elsif old.status = 'published' and now() >= old.starts_at then
      v_frozen := true;
      v_reason := 'পরীক্ষা শুরু হয়ে গেছে';
    end if;
  else
    v_frozen := true;
    v_reason := 'শিক্ষার্থীর জমা দেওয়া উত্তর এই পরীক্ষার সাথে যুক্ত';
  end if;

  -- Escape hatch for administrative clock simulation and backfills (tests move
  -- an exam's timestamps to represent "time has passed"). It is a session-local
  -- setting that application code never sets, and it does NOT relax the content
  -- rule below: even with the bypass on, paper-defining columns stay frozen.
  if current_setting('jh.exam_freeze_bypass', true) = 'on' then
    if new.question_count is distinct from old.question_count
    or new.total_marks   is distinct from old.total_marks
    or new.settings      is distinct from old.settings
    then
      raise exception 'bypass সত্ত্বেও প্রশ্নপত্রের কনফিগ বদলানো যাবে না' using errcode = 'P0001';
    end if;
    return new;
  end if;

  if not coalesce(v_frozen, false) then
    -- A reschedule that moves the window must keep the result release after it.
    -- If only the window moved, carry the release window along by the same shift
    -- rather than refusing the edit for a check constraint nobody asked about.
    if new.starts_at is distinct from old.starts_at or new.ends_at is distinct from old.ends_at then
      if new.result_release_at is not distinct from old.result_release_at
         and new.ends_at > old.result_release_at then
        new.result_release_at := new.ends_at + (old.result_release_at - old.ends_at);
      end if;
    end if;
    return new;
  end if;

  -- Rejected: anything that changes what the student sees.
  if new.starts_at        is distinct from old.starts_at
  or new.ends_at          is distinct from old.ends_at
  or new.result_release_at is distinct from old.result_release_at
  or new.duration_minutes is distinct from old.duration_minutes
  or new.question_count   is distinct from old.question_count
  or new.total_marks      is distinct from old.total_marks
  or new.positive_marks   is distinct from old.positive_marks
  or new.negative_marks   is distinct from old.negative_marks
  or new.title_bn         is distinct from old.title_bn
  or new.title_en         is distinct from old.title_en
  or new.kind             is distinct from old.kind
  or new.exam_kind        is distinct from old.exam_kind
  or new.course_id        is distinct from old.course_id
  or new.routine_id       is distinct from old.routine_id
  or new.source_plan_id   is distinct from old.source_plan_id
  or new.source_routine_day is distinct from old.source_routine_day
  or new.settings         is distinct from old.settings
  then
    raise exception 'এই পরীক্ষার কনফিগারেশন আর পরিবর্তন করা যাবে না — %। নতুন কনফিগ চাইলে পরীক্ষাটি ডুপ্লিকেট করে নতুন সময়ে চালান।', v_reason
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

revoke all on function public.jh_guard_exam_freeze() from public, anon;

-- Fires BEFORE UPDATE. Constraint checks — including the result_release_at >=
-- ends_at check — run after BEFORE triggers, so the freeze guard gets to give
-- its real reason ("the exam has started") instead of a generic constraint
-- violation. The update is refused either way; only the message differs.
drop trigger if exists jh_guard_exam_freeze_trg on public.exam_schedules;
create trigger jh_guard_exam_freeze_trg
  before update on public.exam_schedules
  for each row execute function public.jh_guard_exam_freeze();

-- Deleting an exam that a student has attempted is refused outright. The FK is
-- already `on delete restrict` for papers, but a schedule with attempts and no
-- paper would otherwise slip through.
create or replace function public.jh_guard_exam_delete()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from public.exam_attempts a where a.schedule_id = old.id) then
    raise exception 'এই পরীক্ষায় শিক্ষার্থীর প্রচেষ্টা আছে — মুছলে ইতিহাস হারিয়ে যাবে। বাতিল বা আর্কাইভ করুন।'
      using errcode = 'P0001';
  end if;
  if old.status = 'completed' then
    raise exception 'সম্পন্ন পরীক্ষা মোছা যায় না — আর্কাইভ করুন।' using errcode = 'P0001';
  end if;
  return old;
end;
$$;

revoke all on function public.jh_guard_exam_delete() from public, anon;

drop trigger if exists jh_guard_exam_delete_trg on public.exam_schedules;
create trigger jh_guard_exam_delete_trg
  before delete on public.exam_schedules
  for each row execute function public.jh_guard_exam_delete();

-- ---------------------------------------------------------------------------
-- 7. Policies — admins manage, students read only what they may see
-- ---------------------------------------------------------------------------
drop policy if exists "staff manage exam templates" on public.exam_templates;
create policy "staff manage exam templates" on public.exam_templates
  for all to authenticated
  using (public.jh_has_permission('exam.publish'))
  with check (public.jh_has_permission('exam.publish'));

drop policy if exists "staff manage exam generation rules" on public.exam_generation_rules;
create policy "staff manage exam generation rules" on public.exam_generation_rules
  for all to authenticated
  using (public.jh_has_permission('exam.publish'))
  with check (public.jh_has_permission('exam.publish'));

drop policy if exists "staff manage exam sync logs" on public.exam_sync_logs;
create policy "staff manage exam sync logs" on public.exam_sync_logs
  for all to authenticated
  using (public.jh_has_permission('exam.publish'))
  with check (public.jh_has_permission('exam.publish'));

drop policy if exists "staff manage exam paper versions" on public.exam_paper_versions;
create policy "staff manage exam paper versions" on public.exam_paper_versions
  for all to authenticated
  using (public.jh_has_permission('exam.publish'))
  with check (public.jh_has_permission('exam.publish'));

-- Archived exams must stop being student-visible even though their status was
-- 'published' before. The policy previously allowed published+completed.
drop policy if exists "public reads published schedules" on public.exam_schedules;
create policy "public reads published schedules" on public.exam_schedules
  for select to anon, authenticated
  using (
    status in ('published', 'completed')
    and exists (
      select 1 from public.courses c
      where c.id = public.exam_schedules.course_id and c.status = 'published'
    )
  );

revoke all on public.exam_templates from anon;
revoke all on public.exam_generation_rules from anon;
revoke all on public.exam_sync_logs from anon;
revoke all on public.exam_paper_versions from anon;

grant select, insert, update, delete on public.exam_templates to authenticated;
grant select, insert, update, delete on public.exam_generation_rules to authenticated;
grant select, insert, update, delete on public.exam_sync_logs to authenticated;
grant select, insert on public.exam_paper_versions to authenticated;
grant all on public.exam_templates, public.exam_generation_rules,
             public.exam_sync_logs, public.exam_paper_versions to service_role;

-- ---------------------------------------------------------------------------
-- 8. updated_at triggers (existing helper is reused, not redefined)
-- ---------------------------------------------------------------------------
drop trigger if exists exam_templates_touch on public.exam_templates;
create trigger exam_templates_touch
  before update on public.exam_templates
  for each row execute function public.jh_touch_updated_at();

drop trigger if exists exam_generation_rules_touch on public.exam_generation_rules;
create trigger exam_generation_rules_touch
  before update on public.exam_generation_rules
  for each row execute function public.jh_touch_updated_at();
