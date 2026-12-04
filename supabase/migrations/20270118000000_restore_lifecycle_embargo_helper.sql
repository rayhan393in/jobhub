-- Keep the embargo predicate available to the active-attempt reader and other
-- lifecycle-aware RPCs. The expression is deliberately scoped to V2 schedules;
-- legacy exams keep their existing result-release policy.
create or replace function public.jh_lifecycle_result_embargoed(p_schedule_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select lifecycle_version = 2
       and (now() < result_release_at or lifecycle_results_published_at is null)
    from public.exam_schedules
    where id = p_schedule_id
  ), false);
$$;

revoke all on function public.jh_lifecycle_result_embargoed(uuid) from public, anon;
grant execute on function public.jh_lifecycle_result_embargoed(uuid) to authenticated, service_role;
