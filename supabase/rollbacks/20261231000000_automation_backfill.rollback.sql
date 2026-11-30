-- Rollback for 20261231000000_automation_backfill.sql
--
-- Drops the enqueue helper. Rows it already enqueued are left in place: they are
-- ordinary `detected` / `synced` sync-log rows with real decisions attached, and
-- deleting them would lose the audit trail of exams the automation created.
-- Close them through the dashboard instead if they are unwanted.

begin;

drop function if exists public.jh_enqueue_routine_sync(uuid, uuid);

commit;
