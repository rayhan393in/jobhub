import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Writes one audit entry for the acting staff member.
 *
 * Why this exists: every admin route used to do
 * `supabase.from("audit_logs").insert({ actor_id: user.id, ... })`. That was
 * wrong in two ways.
 *
 *  1. With the session client it silently failed — `audit_logs` had no INSERT
 *     policy, and the route ignored the returned error, so the entry vanished.
 *     Audit history had holes nobody could see.
 *  2. With the privileged client it worked, which is exactly why the admin
 *     modules had grown a dependency on the service-role key.
 *
 * The migration `20261225000000_staff_write_audit.sql` adds
 * `jh_staff_write_audit(...)`, a SECURITY DEFINER RPC that takes the actor from
 * `auth.uid()` and refuses students. This helper calls it through the caller's
 * own session, so no privileged key is involved.
 *
 * Failures are reported, not swallowed: a mutation whose audit entry could not
 * be written is a compliance problem, and the previous silent-drop behaviour is
 * what made it invisible. Callers may pass `{ strict: true }` to fail the
 * request; the default logs loudly and continues so a user-facing operation is
 * not rolled back after it already committed.
 */
export type AuditEntry = {
  action: string;
  entityType: string;
  entityId?: string | null;
  details?: Record<string, unknown>;
};

export type AuditResult = { ok: true; id: number } | { ok: false; message: string };

export async function writeAudit(
  supabase: SupabaseClient,
  entry: AuditEntry,
  options: { strict?: boolean } = {},
): Promise<AuditResult> {
  const { data, error } = await supabase.rpc("jh_staff_write_audit", {
    p_action: entry.action,
    p_entity_type: entry.entityType,
    p_entity_id: entry.entityId ?? null,
    p_details: entry.details ?? {},
  });

  if (error) {
    const message = `[audit] ${entry.action} (${entry.entityType}) was not recorded: ${error.message}`;
    if (options.strict) throw new Error(message);
    console.error(message);
    return { ok: false, message: error.message };
  }
  return { ok: true, id: Number(data) };
}
