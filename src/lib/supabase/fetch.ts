import { isNewApiKey } from "./env";

/**
 * Request-shape guard for the privileged client.
 *
 * Supabase's own migration guide is emphatic about one point: publishable and
 * secret keys are **not JWTs** and must travel on the `apikey` header only —
 * "you can't send a publishable or secret key in the `Authorization: Bearer`
 * header." The gateway tolerates a Bearer that is *exactly* the same value as
 * `apikey` for backwards compatibility, and `@supabase/supabase-js` relies on
 * that: its `fetchWithAuth` sets `apikey`, then falls back to
 * `Authorization: Bearer <supabaseKey>` for REST, Storage and Realtime.
 *
 * Depending on that exception is the thing that breaks when it changes, and a
 * failure would look like a generic 401 far from the cause. So for a new-style
 * key we strip the redundant Bearer on the way out and let `apikey` carry the
 * credential — the documented form.
 *
 * Invariants:
 *  - Legacy `service_role` JWTs are untouched: the request is byte-identical to
 *    what the SDK produced before this migration, so both key types stay live
 *    during the switchover.
 *  - A real user session token (a JWT) is never stripped. Only a Bearer that is
 *    literally the privileged API key is removed.
 */

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function headersToMutable(headers: HeadersInit | undefined): Headers {
  return new Headers(headers ?? undefined);
}

/**
 * Removes an `Authorization: Bearer <apiKey>` header that merely duplicates the
 * `apikey` header. Returns `true` when the headers were changed.
 */
export function stripRedundantBearer(headers: Headers, apiKey: string): boolean {
  const authorization = headers.get("authorization");
  if (!authorization) return false;
  const bearer = authorization.replace(/^Bearer\s+/i, "");
  // Only the privileged key itself — a student/session JWT must survive.
  if (bearer !== apiKey) return false;
  headers.delete("authorization");
  return true;
}

/**
 * Wraps a fetch implementation so every request made with a new-style API key
 * carries that key on `apikey` only.
 */
export function createPrivilegedFetch(apiKey: string, baseFetch?: FetchLike): FetchLike {
  const underlying: FetchLike = baseFetch ?? ((input, init) => fetch(input, init));
  const shouldStrip = isNewApiKey(apiKey);
  if (!shouldStrip) return underlying;

  return async (input, init) => {
    // `Request` objects carry headers on the instance, plain-url calls on init.
    if (input instanceof Request) {
      const headers = headersToMutable(init?.headers ?? input.headers);
      if (stripRedundantBearer(headers, apiKey)) {
        return underlying(new Request(input, { ...init, headers }));
      }
      if (init) return underlying(input, { ...init, headers });
      return underlying(input);
    }
    const headers = headersToMutable(init?.headers);
    stripRedundantBearer(headers, apiKey);
    return underlying(input, { ...init, headers });
  };
}
