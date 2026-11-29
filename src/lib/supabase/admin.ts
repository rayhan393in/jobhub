import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { privilegedKey, privilegedKeySource, supabaseEnv } from "./env";
import { createPrivilegedFetch } from "./fetch";

let adminClient: SupabaseClient | null = null;

/**
 * Privileged server-only client. Bypasses RLS, therefore every caller MUST
 * perform its own authorization check before using it. Importing this module
 * from a Client Component fails the build thanks to `server-only`.
 *
 * Key handling: `privilegedKey` is either the new `sb_secret_…` API key or the
 * legacy `service_role` JWT. Both are passed to `createClient` verbatim — the
 * SDK recognises the key format and decides which headers to send, so nothing
 * here parses, decodes or re-signs the value. In particular an `sb_secret_…`
 * key is NOT a JWT and must never be treated as one (no base64 decoding, no
 * `role` claim, no expiry).
 *
 * Header shape: the SDK would also send a new-style key as
 * `Authorization: Bearer`, which Supabase's guide says is not a supported
 * location for it. `createPrivilegedFetch` drops that redundant Bearer for
 * `sb_secret_…` keys only; legacy JWTs keep the SDK's original headers.
 */
export function getAdminClient(): SupabaseClient {
  if (!supabaseEnv.url || !privilegedKey) {
    throw new Error(
      "Server-side Supabase credentials are missing. Set SUPABASE_SECRET_KEY (sb_secret_…) " +
        "or, during migration, SUPABASE_SERVICE_ROLE_KEY.",
    );
  }
  if (!adminClient) {
    adminClient = createClient(supabaseEnv.url, privilegedKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: createPrivilegedFetch(privilegedKey) },
    });
    // One secret-free line, so a misconfigured deployment is obvious in the
    // logs without ever printing the key.
    console.info(
      `[supabase] privileged client initialised (key source: ${privilegedKeySource ?? "none"})`,
    );
  }
  return adminClient;
}
