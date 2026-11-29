-- ============================================================================
-- Routine plans: the missing grouping level above routine days/sessions
--
-- The admin Routine Manager needs "one course → many independent routine plans
-- → days → sessions". Today only two of those levels exist: `routines` stores a
-- single study session, and nothing groups sessions into a plan. This migration
-- adds the grouping level WITHOUT rewriting a single existing row.
--
-- Design decisions taken from the audit of live data:
--
--   * `routines.plan_id` is NULLABLE and legacy rows keep NULL. They surface in
--     the UI as the course's "সাধারণ রুটিন" (the general routine). Backfilling
--     them into a synthetic plan would have rewritten 478 published rows and
--     changed what students see, for no user-visible gain.
--
--   * No `day_number` / `priority` / `plan_day` column is added to `routines`.
--     The live rows already carry a human slot label ("P1 Main · ২ ঘণ্টা",
--     "বিকাল ৩:৩০–৫:৩০") and the plan's start date gives the day number, so
--     priority and day are DERIVED in one place (`src/lib/routines/plan.ts`)
--     instead of being stored twice and drifting apart.
--
--   * RLS is TIGHTENED, not loosened: a published session inside a draft or
--     archived plan must not reach students. Legacy rows (plan_id NULL) keep
--     exactly today's behaviour.
--
-- Additive and idempotent: safe to re-run, safe on top of production.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. routine_plans
-- ---------------------------------------------------------------------------
create table if not exists public.routine_plans (
  id            uuid primary key default gen_random_uuid(),
  course_id     uuid not null references public.courses(id) on delete cascade,
  title_bn      text not null,
  title_en      text not null default '',
  description_bn text,
  -- Duration is stored because the admin sets it up-front ("90-Day Routine");
  -- the real day count is always recomputed from the sessions, so a plan whose
  -- sessions disagree with its own duration is visible instead of invisible.
  duration_days integer not null default 30 check (duration_days between 1 and 400),
  start_date    date,
  end_date      date,
  target_bn     text,
  level         text not null default 'standard'
                  check (level in ('beginner', 'standard', 'advanced', 'revision')),
  status        text not null default 'draft'
                  check (status in ('draft', 'published', 'archived')),
  created_by    uuid references public.profiles(id) on delete set null,
  updated_by    uuid references public.profiles(id) on delete set null,
  published_by  uuid references public.profiles(id) on delete set null,
  published_at  timestamptz,
  archived_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (end_date is null or start_date is null or end_date >= start_date)
);

comment on table public.routine_plans is
  'A course-wise routine plan grouping routines rows (study sessions) into days. Legacy routines rows have plan_id NULL and are shown as the course''s general routine.';
comment on column public.routine_plans.duration_days is
  'Admin-declared duration. The effective day count is derived from the sessions; the two are compared in the UI.';

-- One plan title per course, so two plans cannot present themselves identically.
create unique index if not exists routine_plans_course_title_idx
  on public.routine_plans (course_id, lower(btrim(title_bn)));
create index if not exists routine_plans_course_status_idx
  on public.routine_plans (course_id, status, updated_at desc);

alter table public.routine_plans enable row level security;
alter table public.routine_plans force row level security;

-- ---------------------------------------------------------------------------
-- 2. routines.plan_id — nullable, legacy rows stay NULL
-- ---------------------------------------------------------------------------
alter table public.routines
  add column if not exists plan_id uuid references public.routine_plans(id) on delete set null;

create index if not exists routines_plan_date_idx
  on public.routines (plan_id, routine_date, slot_label)
  where plan_id is not null;

-- ---------------------------------------------------------------------------
-- 3. routine_import_batches — one record per CSV import
-- ---------------------------------------------------------------------------
create table if not exists public.routine_import_batches (
  id            uuid primary key default gen_random_uuid(),
  course_id     uuid not null references public.courses(id) on delete cascade,
  plan_id       uuid references public.routine_plans(id) on delete set null,
  file_name     text not null default '',
  file_size     integer,
  mode          text not null default 'create'
                  check (mode in ('create', 'append', 'update', 'replace')),
  status        text not null default 'pending'
                  check (status in ('pending', 'completed', 'failed', 'rolled_back')),
  total_rows    integer not null default 0 check (total_rows >= 0),
  imported_rows integer not null default 0 check (imported_rows >= 0),
  rejected_rows integer not null default 0 check (rejected_rows >= 0),
  skipped_rows  integer not null default 0 check (skipped_rows >= 0),
  -- Row-level rejects, capped: a broken file should not be able to store its
  -- whole contents in one jsonb cell.
  errors        jsonb not null default '[]'::jsonb,
  notes         text,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  completed_at  timestamptz
);

create index if not exists routine_import_batches_course_idx
  on public.routine_import_batches (course_id, created_at desc);

alter table public.routine_import_batches enable row level security;
alter table public.routine_import_batches force row level security;

-- ---------------------------------------------------------------------------
-- 4. routine_plan_revisions — a snapshot every time a plan is published
--
-- Publishing must never destroy the previously published version: the snapshot
-- is taken BEFORE the new sessions go live, so the admin can always see what
-- students were looking at and when it changed.
-- ---------------------------------------------------------------------------
create table if not exists public.routine_plan_revisions (
  id           uuid primary key default gen_random_uuid(),
  plan_id      uuid not null references public.routine_plans(id) on delete cascade,
  course_id    uuid not null references public.courses(id) on delete cascade,
  revision_no  integer not null check (revision_no >= 1),
  day_count    integer not null default 0,
  session_count integer not null default 0,
  total_minutes integer not null default 0,
  sessions     jsonb not null default '[]'::jsonb,
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now()
);

create unique index if not exists routine_plan_revisions_no_idx
  on public.routine_plan_revisions (plan_id, revision_no);

alter table public.routine_plan_revisions enable row level security;
alter table public.routine_plan_revisions force row level security;

-- ---------------------------------------------------------------------------
-- 5. Policies — admins manage, students read only what is genuinely published
-- ---------------------------------------------------------------------------
drop policy if exists "staff manage routine plans" on public.routine_plans;
create policy "staff manage routine plans" on public.routine_plans
  for all to authenticated
  using (public.jh_has_permission('routine.manage'))
  with check (public.jh_has_permission('routine.manage'));

drop policy if exists "students read published plans" on public.routine_plans;
create policy "students read published plans" on public.routine_plans
  for select to authenticated
  using (
    status = 'published'
    and exists (
      select 1 from public.courses c
      where c.id = routine_plans.course_id and c.status = 'published'
    )
  );

drop policy if exists "staff manage routine import batches" on public.routine_import_batches;
create policy "staff manage routine import batches" on public.routine_import_batches
  for all to authenticated
  using (public.jh_has_permission('routine.manage'))
  with check (public.jh_has_permission('routine.manage'));

drop policy if exists "staff read routine plan revisions" on public.routine_plan_revisions;
create policy "staff read routine plan revisions" on public.routine_plan_revisions
  for select to authenticated
  using (public.jh_has_permission('routine.manage'));

drop policy if exists "staff write routine plan revisions" on public.routine_plan_revisions;
create policy "staff write routine plan revisions" on public.routine_plan_revisions
  for insert to authenticated
  with check (public.jh_has_permission('routine.manage'));

-- The student-facing `routines` policy is replaced, not merely extended: a
-- session that is itself published but belongs to a draft plan must stay
-- hidden. Legacy sessions (plan_id NULL) keep today's behaviour exactly.
drop policy if exists "public reads published routines" on public.routines;
create policy "public reads published routines" on public.routines
  for select to authenticated
  using (
    status = 'published'
    and exists (
      select 1 from public.courses c
      where c.id = routines.course_id and c.status = 'published'
    )
    and (
      plan_id is null
      or exists (
        select 1 from public.routine_plans p
        where p.id = routines.plan_id and p.status = 'published'
      )
    )
  );

revoke all on public.routine_plans from anon;
revoke all on public.routine_import_batches from anon;
revoke all on public.routine_plan_revisions from anon;

grant select, insert, update, delete on public.routine_plans to authenticated;
grant select, insert, update, delete on public.routine_import_batches to authenticated;
grant select, insert on public.routine_plan_revisions to authenticated;
grant all on public.routine_plans, public.routine_import_batches, public.routine_plan_revisions to service_role;

-- ---------------------------------------------------------------------------
-- 6. Trigger: keep updated_at honest on plans
-- ---------------------------------------------------------------------------
create or replace function public.jh_touch_routine_plan()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Trigger functions are invoked by the trigger owner, so nobody needs EXECUTE
-- on this through the API. The repo's anon-lockdown guard is right to insist:
-- leaving the default PUBLIC grant would expose it as a callable endpoint.
revoke all on function public.jh_touch_routine_plan() from public, anon;

drop trigger if exists jh_touch_routine_plan_trg on public.routine_plans;
create trigger jh_touch_routine_plan_trg
  before update on public.routine_plans
  for each row execute function public.jh_touch_routine_plan();
