import { describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { createPrivilegedFetch, stripRedundantBearer } from "@/lib/supabase/fetch";

/**
 * Header shape, verified end-to-end through the real `@supabase/supabase-js`
 * client rather than by reading its source.
 *
 * Regression this locks down: the legacy key is a JWT and goes in both `apikey`
 * and `Authorization: Bearer`. A new `sb_secret_…` key is not a JWT; Supabase
 * documents it as `apikey`-only, while the SDK still emits the Bearer and leans
 * on a same-value compatibility exception. If that exception ever changes, the
 * failure is a 401 a long way from the cause, so we send the documented shape.
 */

const SECRET = "sb_secret_" + "s".repeat(40);
const PUBLISHABLE = "sb_publishable_" + "p".repeat(40);
const LEGACY_JWT = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2ln";
const SESSION_JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzdHVkZW50In0.c2ln";

type Captured = { url: string; headers: Headers };

/** Runs a query through a real client and returns the headers actually sent. */
async function capture(key: string, useGuard: boolean, withSessionToken = false): Promise<Captured[]> {
  const seen: Captured[] = [];
  const recordingFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    seen.push({ url: request.url, headers: new Headers(request.headers) });
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  };

  const client = createClient("https://example.supabase.co", key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    ...(withSessionToken
      ? { accessToken: async () => SESSION_JWT }
      : {}),
    global: { fetch: useGuard ? createPrivilegedFetch(key, recordingFetch) : recordingFetch },
  });

  // A table read (PostgREST) and a storage call take different paths in the SDK.
  await client.from("courses").select("id");
  await client.storage.from("bucket").download("file.pdf");
  return seen;
}

describe("privileged request headers", () => {
  it("sends a new sb_secret_ key on apikey only", async () => {
    const [rest, storage] = await capture(SECRET, true);
    for (const call of [rest, storage]) {
      expect(call.headers.get("apikey")).toBe(SECRET);
      // The documented form: no Bearer for a non-JWT key.
      expect(call.headers.get("authorization")).toBeNull();
    }
  });

  it("documents the SDK default that the guard corrects", async () => {
    const [rest] = await capture(SECRET, false);
    // Without the guard the key is duplicated into Authorization.
    expect(rest.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(rest.headers.get("apikey")).toBe(SECRET);
  });

  it("leaves a legacy service_role JWT exactly as the SDK sends it", async () => {
    const [guardedRest, guardedStorage] = await capture(LEGACY_JWT, true);
    const [plainRest, plainStorage] = await capture(LEGACY_JWT, false);
    for (const pair of [
      [guardedRest, plainRest],
      [guardedStorage, plainStorage],
    ]) {
      const [guarded, plain] = pair;
      expect([...guarded.headers.entries()]).toEqual([...plain.headers.entries()]);
      expect(guarded.headers.get("apikey")).toBe(LEGACY_JWT);
      expect(guarded.headers.get("authorization")).toBe(`Bearer ${LEGACY_JWT}`);
    }
  });

  it("never strips a real user session token", async () => {
    const [rest] = await capture(SECRET, true, true);
    expect(rest.headers.get("authorization")).toBe(`Bearer ${SESSION_JWT}`);
  });

  it("does not touch a publishable client's headers", async () => {
    const [rest] = await capture(PUBLISHABLE, true);
    expect(rest.headers.get("apikey")).toBe(PUBLISHABLE);
    expect(rest.headers.get("authorization")).toBeNull();
  });
});

describe("stripRedundantBearer", () => {
  const build = (entries: Record<string, string>) => new Headers(entries);

  it("drops a Bearer that duplicates the api key", () => {
    const headers = build({ apikey: SECRET, Authorization: `Bearer ${SECRET}` });
    expect(stripRedundantBearer(headers, SECRET)).toBe(true);
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("apikey")).toBe(SECRET);
  });

  it("keeps a Bearer holding a different token", () => {
    const headers = build({ apikey: SECRET, Authorization: `Bearer ${SESSION_JWT}` });
    expect(stripRedundantBearer(headers, SECRET)).toBe(false);
    expect(headers.get("authorization")).toBe(`Bearer ${SESSION_JWT}`);
  });

  it("is a no-op when there is no Authorization header", () => {
    const headers = build({ apikey: SECRET });
    expect(stripRedundantBearer(headers, SECRET)).toBe(false);
  });

  it("matches the Bearer scheme case-insensitively", () => {
    const headers = build({ Authorization: `bearer ${SECRET}` });
    expect(stripRedundantBearer(headers, SECRET)).toBe(true);
    expect(headers.get("authorization")).toBeNull();
  });
});
