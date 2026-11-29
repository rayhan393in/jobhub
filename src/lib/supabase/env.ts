/**
 * Supabase environment resolution.
 *
 * Only the public URL and the publishable/anon key may reach the browser.
 * Privileged keys are read exclusively by server modules and never imported
 * from a `"use client"` file.
 *
 * ---------------------------------------------------------------------------
 * Key migration: legacy JWT → new API key
 * ---------------------------------------------------------------------------
 * Supabase now issues two preconfigured API keys instead of the publishable/anon
 * + service_role JWT pair:
 *
 *   sb_publishable_…  public, safe in the browser  → NEXT_PUBLIC_SUPABASE_ANON_KEY
 *   sb_secret_…       privileged, server only      → SUPABASE_SECRET_KEY
 *
 * Those new keys are opaque API keys, NOT JWTs. That distinction is not
 * cosmetic: the old code (and any hand-rolled header code) implicitly assumed
 * the key was a signed JWT that could also be sent as a Bearer token. The SDK
 * handles both formats itself — `@supabase/supabase-js` treats `sb_secret_…`
 * and `sb_publishable_…` as API-key-only credentials — so the correct migration
 * is to hand the value to the client unchanged and to never parse it.
 *
 * Migration window (deliberate):
 *   SUPABASE_SECRET_KEY wins when both are set.
 *   SUPABASE_SERVICE_ROLE_KEY still works as a fallback so a deployment where
 *   only the legacy variable exists keeps running. Neither is removed here;
 *   removing the legacy key is an explicit cutover decision, not a code change.
 */

export type SupabaseEnv = {
  url: string;
  anonKey: string;
};

/** Which variable supplied the privileged key, or `null` when none did. */
export type PrivilegedKeySource = "secret" | "service_role" | null;

/** New-format API keys (`sb_publishable_…`, `sb_secret_…`) are not JWTs. */
export function isNewApiKey(key: string): boolean {
  return key.startsWith("sb_publishable_") || key.startsWith("sb_secret_");
}

/** True when the value is a JWT (three base64url segments). */
export function isJwt(key: string): boolean {
  return /^[\w-]+\.[\w-]+\.[\w-]+$/.test(key);
}

/**
 * `sb_publishable_…` is the intended replacement for the anon JWT. Accepting it
 * through the same variable means a project on the new keys needs no code
 * change to start using them, and the browser bundle is unchanged.
 */
function resolveAnonKey(): string {
  return (
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
    ""
  );
}

/**
 * Precedence: the new secret key, then the legacy service-role JWT.
 *
 * Read at module scope on the server; `SUPABASE_SECRET_KEY` is deliberately NOT
 * prefixed `NEXT_PUBLIC_`, so it can never be inlined into a client bundle.
 */
function resolvePrivilegedKey(): { key: string; source: PrivilegedKeySource } {
  const secret = process.env.SUPABASE_SECRET_KEY?.trim() ?? "";
  if (secret) return { key: secret, source: "secret" };
  const legacy = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  if (legacy) return { key: legacy, source: "service_role" };
  return { key: "", source: null };
}

const configuredUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
const configuredAnonKey = resolveAnonKey();
const privileged = resolvePrivilegedKey();

/** True when the project is wired to a real Supabase instance. */
export const isSupabaseConfigured = Boolean(configuredUrl && configuredAnonKey);

export const supabaseEnv: SupabaseEnv = {
  url: configuredUrl,
  anonKey: configuredAnonKey,
};

/** The privileged key, whichever variable supplied it. */
export const privilegedKey = privileged.key;

/** Where that key came from — surfaced in diagnostics, never in the browser. */
export const privilegedKeySource: PrivilegedKeySource = privileged.source;

/**
 * Kept under the old name so every existing caller keeps working during the
 * migration. New code should prefer `privilegedKey`, which does not imply a
 * JWT.
 */
export const serviceRoleKey = privilegedKey;

/** True when a privileged key is available (either variable). */
export const hasPrivilegedKey = Boolean(configuredUrl && privilegedKey);

/** @deprecated Use `hasPrivilegedKey`. Retained for the migration window. */
export const hasServiceRole = hasPrivilegedKey;

/**
 * A one-line, secret-free description of how the privileged client is wired.
 * Deliberately never includes the key or even a prefix of it: this string is
 * safe to log and to return from a diagnostics endpoint to an admin.
 */
export function privilegedKeyDiagnostics(): {
  source: PrivilegedKeySource;
  kind: "new_api_key" | "jwt" | "unknown" | "missing";
  configured: boolean;
} {
  const key = privilegedKey;
  return {
    source: privilegedKeySource,
    kind: !key ? "missing" : isNewApiKey(key) ? "new_api_key" : isJwt(key) ? "jwt" : "unknown",
    configured: hasPrivilegedKey,
  };
}

export const PUBLIC_ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"] as const;

export function assertServerEnv() {
  if (!isSupabaseConfigured) {
    throw new Error(
      "Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.",
    );
  }
  if (!privilegedKey) {
    throw new Error(
      "A privileged key is required for server operations. Set SUPABASE_SECRET_KEY (new API key) " +
        "or, during migration, SUPABASE_SERVICE_ROLE_KEY.",
    );
  }
}
