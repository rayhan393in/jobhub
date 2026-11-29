-- ============================================================================
-- 20261225000000_staff_write_audit.sql
--
-- Narrow staff-reachable audit write path.
--
-- THE PROBLEM
-- -----------
-- Route handlers write audit entries with the user's own session client
-- (`getServerClient()`), e.g. settings.update, taxonomy.bulk_import,
-- exam.reschedule. `audit_logs` had exactly one policy — `staff read audit`
-- (SELECT) — and no INSERT policy. Under `relforcerowsecurity` every such
-- insert was denied, the route ignored the returned error, and the audit entry
-- was silently lost. The writes that did land were the ones routed through the
-- privileged key, which is what we are trying to stop depending on.
--
-- WHY AN RPC AND NOT A POLICY + GRANT
-- -----------------------------------
-- A permissive INSERT policy would still fail: `audit_logs.id` is
-- `bigserial`, and `authenticated` has no USAGE on the sequence, so the insert
-- dies on nextval() before the policy is ever consulted. Granting sequence
-- usage would hand every logged-in student a way to allocate ids, and a policy
-- alone would let a caller forge any row whose actor_id matches its own.
-- A SECURITY DEFINER function keeps the write path to one auditable statement
-- and needs no new table or sequence privilege.
--
-- WHY THE WRITE GRANT IS ALSO REMOVED
-- ------------------------------------
-- The original schema granted `insert, update, delete` on audit_logs to
-- `authenticated`, and only RLS stood between a staff session and a forged
-- entry (worse: any future permissive policy would have opened it silently).
-- The RPC runs as its owner, so it does not need the caller to hold those
-- privileges. They are revoked here, leaving exactly one write path.
--
-- WHAT THIS DOES *NOT* DO
-- -----------------------
--  - No `grant insert on public.audit_logs to authenticated`. Read access is
--    unchanged (`staff read audit`).
--  - The actor is never taken from the caller: it is `auth.uid()` or nothing.
--  - `actor_role` is read from the database, not from the request.
--  - Students are rejected before any row is built.
--
-- Rationale for the gate being `jh_is_staff()` rather than
-- `jh_has_permission('audit.view')`: `content_editor` has write permissions
-- (question.review / taxonomy.manage) but deliberately lacks `audit.view`. It
-- therefore *produces* audit entries it may not read — gating writes on the
-- read permission would silently drop exactly those entries. `jh_is_staff()`
-- is the same predicate the rest of the staff-write RLS already uses.
-- ============================================================================

create or replace function public.jh_staff_write_audit(
  p_action      text,
  p_entity_type text,
  p_entity_id   text default null,
  p_details     jsonb default '{}'::jsonb
)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_role  text;
  v_id    bigint;
begin
  -- 1. Authenticated staff only. A student session (or anon) stops here.
  if v_actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not public.jh_is_staff() then
    raise exception 'Staff access required' using errcode = '42501';
  end if;

  -- 2. Shape validation. Bounded lengths keep one caller from writing a
  --    megabyte of junk into a table admins read.
  if p_action is null or length(btrim(p_action)) = 0 then
    raise exception 'action is required' using errcode = '22023';
  end if;
  if p_entity_type is null or length(btrim(p_entity_type)) = 0 then
    raise exception 'entity_type is required' using errcode = '22023';
  end if;
  if length(p_action) > 100 or length(p_entity_type) > 100 then
    raise exception 'action or entity_type too long' using errcode = '22023';
  end if;
  if p_entity_id is not null and length(p_entity_id) > 200 then
    raise exception 'entity_id too long' using errcode = '22023';
  end if;
  if p_details is not null and octet_length(p_details::text) > 16384 then
    raise exception 'details too large' using errcode = '22023';
  end if;

  -- 3. Role is resolved server-side, so it cannot be spoofed by the caller.
  select p.role_id into v_role from public.profiles p where p.id = v_actor;

  insert into public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_actor, v_role, btrim(p_action), btrim(p_entity_type),
          nullif(btrim(coalesce(p_entity_id, '')), ''), coalesce(p_details, '{}'::jsonb))
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.jh_staff_write_audit(text, text, text, jsonb) is
  'Appends one audit_logs row for the calling staff member. actor_id is always auth.uid(). Students are rejected. Replaces the privileged-key audit writes.';

-- Only authenticated sessions may call it; students are refused inside.
revoke all on function public.jh_staff_write_audit(text, text, text, jsonb) from public;
revoke all on function public.jh_staff_write_audit(text, text, text, jsonb) from anon;
grant execute on function public.jh_staff_write_audit(text, text, text, jsonb) to authenticated;

-- Defence in depth: the caller never needs table-level write privileges,
-- because the only write path is the SECURITY DEFINER function above.
revoke insert, update, delete on public.audit_logs from authenticated;
revoke insert, update, delete on public.audit_logs from anon;

-- ---------------------------------------------------------------------------
-- Read policy hardening: give content_editor the audit trail for its own
-- actions. Without this, an editor's writes would be recorded but visible only
-- to admins — arguably fine, but the reverse of the intent above, so the
-- ability to read one's own audit entries is granted explicitly rather than by
-- widening `audit.view` (which is a whole-console permission).
-- ---------------------------------------------------------------------------
create or replace function public.jh_owns_audit_row(p_actor_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_actor_id is not null and p_actor_id = auth.uid();
$$;

revoke all on function public.jh_owns_audit_row(uuid) from public;
grant execute on function public.jh_owns_audit_row(uuid) to authenticated;

drop policy if exists "staff read own audit" on public.audit_logs;
create policy "staff read own audit" on public.audit_logs
  for select to authenticated
  using (public.jh_owns_audit_row(actor_id));
