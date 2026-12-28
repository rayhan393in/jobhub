-- V2 snapshots are private and append-only. Existing papers, questions and
-- historical records are not backfilled or changed.
create table if not exists public.exam_frozen_papers_v2 (
  schedule_id uuid primary key references public.exam_schedules(id) on delete restrict,
  paper_id uuid not null unique references public.exam_papers(id) on delete restrict,
  frozen_at timestamptz not null default clock_timestamp(),
  expected_count integer not null check (expected_count > 0)
);
create table if not exists public.exam_frozen_questions_v2 (
  paper_id uuid not null references public.exam_frozen_papers_v2(paper_id) on delete restrict,
  question_id uuid not null references public.questions(id) on delete restrict,
  position smallint not null,
  marks numeric(4,2) not null,
  content jsonb not null,
  primary key (paper_id, question_id),
  unique (paper_id, position)
);
alter table public.exam_frozen_papers_v2 enable row level security;
alter table public.exam_frozen_questions_v2 enable row level security;
revoke all on public.exam_frozen_papers_v2, public.exam_frozen_questions_v2 from public, anon, authenticated, service_role;

create or replace function public.jh_freeze_v2_paper(p_schedule_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_schedule public.exam_schedules;
  v_paper public.exam_papers;
  v_existing uuid;
  v_count integer;
begin
  select * into v_schedule from public.exam_schedules where id=p_schedule_id for update;
  if not found or v_schedule.lifecycle_version <> 2 or v_schedule.status <> 'published' then
    raise exception 'Published V2 schedule required' using errcode = '22023';
  end if;
  if clock_timestamp() < v_schedule.starts_at then
    raise exception 'Cannot freeze before start' using errcode = '22023';
  end if;
  select paper_id into v_existing from public.exam_frozen_papers_v2 where schedule_id=p_schedule_id;
  if found then
    if (select count(*) from public.exam_frozen_questions_v2 where paper_id=v_existing)
       <> (select expected_count from public.exam_frozen_papers_v2 where schedule_id=p_schedule_id) then
      raise exception 'V2 snapshot is incomplete' using errcode='P0001';
    end if;
    return v_existing;
  end if;
  select * into v_paper from public.exam_papers where schedule_id=p_schedule_id order by created_at desc, id desc limit 1;
  if not found then raise exception 'V2 exam must have a paper before start' using errcode = 'P0001'; end if;
  select count(*) into v_count from public.exam_questions where paper_id=v_paper.id;
  if v_count <> v_schedule.question_count or v_count <> v_paper.question_count then
    raise exception 'Paper question count does not match schedule' using errcode = 'P0001';
  end if;
  insert into public.exam_frozen_papers_v2(schedule_id,paper_id,expected_count)
    values(p_schedule_id,v_paper.id,v_count);
  insert into public.exam_frozen_questions_v2(paper_id,question_id,position,marks,content)
    select eq.paper_id,eq.question_id,eq.position,eq.marks,to_jsonb(q)
    from public.exam_questions eq join public.questions q on q.id=eq.question_id where eq.paper_id=v_paper.id;
  return v_paper.id;
end;
$$;
revoke all on function public.jh_freeze_v2_paper(uuid) from public, anon, authenticated, service_role;

-- Internal lookup. V2 content never falls back to the mutable bank when a
-- snapshot is missing; callers must fail closed rather than silently regrade.
create or replace function public.jh_question_for_exam(p_paper_id uuid, p_question_id uuid)
returns setof public.questions language sql stable security definer set search_path=public,pg_temp as $$
  select q.* from public.questions q
  join public.exam_papers p on p.id=p_paper_id
  left join public.exam_schedules s on s.id=p.schedule_id
  where q.id=p_question_id and coalesce(s.lifecycle_version,1) <> 2
  union all
  select q.* from public.exam_frozen_questions_v2 f,
    lateral jsonb_populate_record(null::public.questions, f.content) q
  where f.paper_id=p_paper_id and f.question_id=p_question_id;
$$;
revoke all on function public.jh_question_for_exam(uuid,uuid) from public, anon, authenticated, service_role;

-- From the opening instant, membership and scoring settings cannot be edited.
-- Question-bank edits wait for the snapshot so a delayed worker cannot capture
-- a newer question version. Lock schedules in deterministic order.
create or replace function public.jh_guard_v2_paper_question()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_schedule record;
  v_old uuid;
  v_new uuid;
begin
  if tg_op <> 'INSERT' then v_old := old.paper_id; end if;
  if tg_op <> 'DELETE' then v_new := new.paper_id; end if;
  for v_schedule in select s.id, s.starts_at, s.status from public.exam_schedules s
    join public.exam_papers p on p.schedule_id=s.id
    where p.id in (v_old,v_new) and s.lifecycle_version=2
    order by s.id for update of s
  loop
    if auth.role() is distinct from 'service_role' and not public.jh_has_permission('exam.publish') then
      raise exception 'V2 paper changes require exam.publish' using errcode='42501';
    end if;
    if v_schedule.status in ('draft','published','completed','cancelled','archived') and clock_timestamp() >= v_schedule.starts_at then
      raise exception 'V2 paper is locked after start' using errcode='42501';
    end if;
  end loop;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
drop trigger if exists jh_guard_v2_paper_question on public.exam_questions;
create trigger jh_guard_v2_paper_question before insert or update or delete on public.exam_questions
for each row execute function public.jh_guard_v2_paper_question();

create or replace function public.jh_guard_v2_question_content()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare v_schedule record;
begin
  for v_schedule in select distinct s.id from public.exam_schedules s
    join public.exam_papers p on p.schedule_id=s.id
    join public.exam_questions eq on eq.paper_id=p.id
    where eq.question_id=old.id and s.lifecycle_version=2 and s.status in ('published','completed')
    order by s.id
  loop
    perform 1 from public.exam_schedules s where id=v_schedule.id for update;
    if exists (select 1 from public.exam_schedules s where s.id=v_schedule.id
      and clock_timestamp() >= s.starts_at
      and not exists (select 1 from public.exam_frozen_papers_v2 f where f.schedule_id=s.id)) then
      raise exception 'Question is locked until the V2 paper is frozen' using errcode='42501';
    end if;
  end loop;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
drop trigger if exists jh_guard_v2_question_content on public.questions;
create trigger jh_guard_v2_question_content before update or delete on public.questions
for each row execute function public.jh_guard_v2_question_content();

-- A transaction that edited a question before opening must not commit that
-- change after opening while the published paper is still awaiting its freeze.
-- The BEFORE trigger holds the relevant schedule locks until commit, so the
-- deferred check runs before a freezer waiting for the same locks can proceed.
create or replace function public.jh_guard_v2_question_commit()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if exists (select 1 from public.exam_schedules s
    join public.exam_papers p on p.schedule_id=s.id
    join public.exam_questions eq on eq.paper_id=p.id
    where eq.question_id=old.id and s.lifecycle_version=2 and s.status in ('published','completed')
      and clock_timestamp()>=s.starts_at
      and not exists(select 1 from public.exam_frozen_papers_v2 f where f.schedule_id=s.id)) then
    raise exception 'Question change cannot commit after V2 exam start before freeze' using errcode='42501';
  end if;
  return null;
end;
$$;
drop trigger if exists jh_guard_v2_question_commit on public.questions;
create constraint trigger jh_guard_v2_question_commit after update or delete on public.questions
  deferrable initially deferred for each row execute function public.jh_guard_v2_question_commit();
revoke all on function public.jh_guard_v2_question_commit() from public,anon,authenticated,service_role;

create or replace function public.jh_guard_v2_paper()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_old uuid;
  v_new uuid;
  v_schedule record;
begin
  if tg_op <> 'INSERT' then v_old := old.schedule_id; end if;
  if tg_op <> 'DELETE' then v_new := new.schedule_id; end if;
  for v_schedule in select s.id,s.starts_at,s.status from public.exam_schedules s
    where s.id in (v_old,v_new) and s.lifecycle_version=2 order by s.id for update
  loop
    if auth.role() is distinct from 'service_role' and not public.jh_has_permission('exam.publish') then
      raise exception 'V2 paper changes require exam.publish' using errcode='42501';
    end if;
    if v_schedule.status in ('draft','published','completed','cancelled','archived')
       and clock_timestamp() >= v_schedule.starts_at then
      raise exception 'V2 paper is locked after start' using errcode='42501';
    end if;
  end loop;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
drop trigger if exists jh_guard_v2_paper on public.exam_papers;
create trigger jh_guard_v2_paper before insert or update or delete on public.exam_papers
for each row execute function public.jh_guard_v2_paper();

alter table public.exam_frozen_papers_v2 force row level security;
alter table public.exam_frozen_questions_v2 force row level security;
revoke all on function public.jh_guard_v2_paper_question() from public, anon, authenticated, service_role;
revoke all on function public.jh_guard_v2_question_content() from public, anon, authenticated, service_role;
revoke all on function public.jh_guard_v2_paper() from public, anon, authenticated, service_role;

-- Original snapshots are immutable. Corrections must be separate records, never
-- updates or deletes of the source snapshot (including by the service role).
create or replace function public.jh_reject_snapshot_mutation()
returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
  raise exception 'Frozen V2 snapshots are immutable' using errcode='42501';
end;
$$;
drop trigger if exists jh_reject_frozen_paper_mutation on public.exam_frozen_papers_v2;
create trigger jh_reject_frozen_paper_mutation before update or delete on public.exam_frozen_papers_v2
for each row execute function public.jh_reject_snapshot_mutation();
drop trigger if exists jh_reject_frozen_question_mutation on public.exam_frozen_questions_v2;
create trigger jh_reject_frozen_question_mutation before update or delete on public.exam_frozen_questions_v2
for each row execute function public.jh_reject_snapshot_mutation();
revoke all on function public.jh_reject_snapshot_mutation() from public, anon, authenticated, service_role;
