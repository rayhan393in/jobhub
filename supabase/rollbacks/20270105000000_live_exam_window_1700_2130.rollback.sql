-- Rollback for 20270105000000_live_exam_window_1700_2130.sql
--
-- Puts the 21:00 window back. Exams created after the change keep their 17:00
-- start unless this script moves them too — it does, for published exams that
-- have not started yet, so the routine and the exams agree again.

begin;

create or replace function public.jh_routine_day_timing(
  p_date date,
  p_duration_minutes integer
)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $$
  with t as (
    select (p_date::text || 'T21:00:00+06:00')::timestamptz as opens,
           make_interval(mins => greatest(coalesce(p_duration_minutes, 60), 1)) as length
  )
  select jsonb_build_object(
    'startsAt',        opens,
    'endsAt',          opens + length,
    'resultReleaseAt', opens + length + interval '30 minutes'
  )
  from t;
$$;

revoke all on function public.jh_routine_day_timing(date, integer) from public, anon;
grant execute on function public.jh_routine_day_timing(date, integer) to authenticated, service_role;

alter table public.exam_schedules drop constraint if exists exam_schedules_duration_minutes_check;
alter table public.exam_schedules add constraint exam_schedules_duration_minutes_check
  check (duration_minutes between 1 and 240);

alter table public.exam_templates drop constraint if exists exam_templates_duration_minutes_check;
alter table public.exam_templates add constraint exam_templates_duration_minutes_check
  check (duration_minutes between 1 and 240);

alter table public.exam_generation_rules drop constraint if exists exam_generation_rules_duration_minutes_check;
alter table public.exam_generation_rules add constraint exam_generation_rules_duration_minutes_check
  check (duration_minutes between 1 and 240);

alter table public.exam_templates alter column default_start_time set default '21:00';
update public.exam_templates set default_start_time = '21:00';

update public.exam_schedules s
   set starts_at = ((s.starts_at at time zone 'Asia/Dhaka')::date::text || 'T21:00:00+06:00')::timestamptz,
       ends_at   = ((s.starts_at at time zone 'Asia/Dhaka')::date::text || 'T21:00:00+06:00')::timestamptz
                   + make_interval(mins => s.duration_minutes),
       result_release_at = ((s.starts_at at time zone 'Asia/Dhaka')::date::text || 'T21:00:00+06:00')::timestamptz
                   + make_interval(mins => s.duration_minutes) + interval '30 minutes',
       settings = jsonb_set(coalesce(s.settings, '{}'::jsonb), '{time_rule}', '"21:00 Asia/Dhaka"'::jsonb, true),
       config_version = s.config_version + 1,
       updated_at = now()
 where s.settings->>'source' = 'automation'
   and s.status = 'published'
   and s.starts_at > now();

commit;
