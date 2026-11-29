-- ============================================================================
-- ROLLBACK for 20261225000000_staff_write_audit.sql
--
-- NOT a migration. Kept beside the migration it reverses so an operator has the
-- exact inverse to hand during an incident. Run it deliberately, in the SQL
-- editor, and only for the reason described.
--
-- WHAT IT RESTORES
--   * the original single SELECT policy on audit_logs (`staff read audit`)
--   * the original table grants (insert, update, delete to authenticated)
--   * drops jh_staff_write_audit() and jh_owns_audit_row()
--
-- WHAT IT DOES NOT DO
--   Re-granting INSERT/UPDATE/DELETE does NOT make those operations succeed:
--   the table still has no write policy, so RLS denies them exactly as it did
--   before the migration. That is why the grants alone never worked.
--
-- WHEN TO USE IT
--   Only if the new RPC itself misbehaves and audit writes must be unblocked
--   immediately. Rolling back restores the *old* end state: routes that were
--   switched to writeAudit() will fail (the RPC is gone), and the privileged
--   key becomes the only way to write an audit entry again. A code rollback to
--   the previous deployment must accompany this.
--
-- WHAT IT IS NOT FOR
--   Do not use it to "unblock" an admin page. A missing privileged key is a
--   configuration problem; the answer is /api/admin/diagnostics, not this file.
-- ============================================================================

begin;

-- 1. Remove the narrow read policy added by the migration.
drop policy if exists "staff read own audit" on public.audit_logs;

-- 2. Drop the helper and the write RPC.
drop function if exists public.jh_staff_write_audit(text, text, text, jsonb);
drop function if exists public.jh_owns_audit_row(uuid);

-- 3. Restore the original table grants, byte for byte as the schema created them.
grant insert, update, delete on public.audit_logs to authenticated;

-- The read path is untouched: `staff read audit` (SELECT on audit.view) was
-- never dropped, so nothing to restore there.

commit;

-- Verify afterwards:
--   select polname from pg_policy where polrelid = 'public.audit_logs'::regclass;
--     -> exactly one row: staff read audit
--   select has_table_privilege('authenticated','public.audit_logs','INSERT');  -> true
--   select count(*) from pg_proc where proname = 'jh_staff_write_audit';       -> 0
