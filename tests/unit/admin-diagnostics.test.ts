import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

/**
 * GET /api/admin/diagnostics — the check the operator runs when an admin page
 * shows "সার্ভার কনফিগারেশন নেই।"
 *
 * The whole point is that it can be trusted *while authenticated*, so the tests
 * drive the real route handler with the permission guard and the Supabase client
 * stubbed, and assert two things every time: the report is accurate, and it
 * never contains the key.
 */

const SECRET = "sb_secret_" + "v".repeat(40);

type KeyReport = { source: "secret" | "service_role" | null; kind: "new_api_key" | "jwt" | "missing"; configured: boolean };

const state: {
  privileged: KeyReport;
  courses: { count: number; error: { message: string } | null };
  attempts: { count: number; error: { message: string } | null };
} = {
  privileged: { source: "secret", kind: "new_api_key", configured: true },
  courses: { count: 12, error: null as { message: string } | null },
  attempts: { count: 8, error: null as { message: string } | null },
};

const passGuard = { user: { id: "admin-1", role: "super_admin" } };
const failGuard = {
  error: NextResponse.json({ error: "এই কাজটি করার অনুমতি নেই।" }, { status: 403 }),
};

let guard: unknown = passGuard;

vi.mock("@/lib/api", () => ({
  requireApiPermission: vi.fn(async () => guard),
}));

vi.mock("@/lib/supabase/env", () => ({
  privilegedKeyDiagnostics: () => state.privileged,
  isSupabaseConfigured: true,
  supabaseEnv: { url: "https://project.supabase.co", anonKey: "sb_publishable_x" },
  privilegedKey: SECRET,
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({
    from: (table: string) => ({
      select: async () =>
        table === "courses"
          ? { count: state.courses.count, error: state.courses.error }
          : { count: state.attempts.count, error: state.attempts.error },
    }),
  }),
}));

async function call() {
  const { GET } = await import("@/app/api/admin/diagnostics/route");
  const response = await GET();
  const raw = await response.text();
  return { status: response.status, raw, body: JSON.parse(raw) };
}

beforeEach(() => {
  guard = passGuard;
  state.privileged = { source: "secret", kind: "new_api_key", configured: true };
  state.courses = { count: 12, error: null };
  state.attempts = { count: 8, error: null };
});

afterEach(() => {
  vi.resetModules();
});

describe("GET /api/admin/diagnostics", () => {
  it("reports source=secret and kind=new_api_key for a migrated deployment", async () => {
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body.privileged_key).toEqual({ source: "secret", kind: "new_api_key", configured: true });
    expect(body.privileged_key.source).toBe("secret");
    expect(body.privileged_key.kind).toBe("new_api_key");
  });

  it("proves the key actually reaches the database", async () => {
    const { body } = await call();
    expect(body.database.reachable).toBe(true);
    expect(body.database.course_count).toBe(12);
    expect(body.database.attempt_count).toBe(8);
    expect(body.database.error).toBeNull();
  });

  it("reports a legacy JWT deployment without pretending it is migrated", async () => {
    state.privileged = { source: "service_role", kind: "jwt", configured: true };
    const { body } = await call();
    expect(body.privileged_key.source).toBe("service_role");
    expect(body.privileged_key.kind).toBe("jwt");
  });

  it("reports honestly when the key cannot reach the database", async () => {
    state.courses = { count: 0, error: { message: "Invalid API key" } };
    const { body } = await call();
    expect(body.database.reachable).toBe(false);
    expect(body.database.error).toBe("Invalid API key");
  });

  it("reports missing configuration instead of throwing", async () => {
    state.privileged = { source: null, kind: "missing", configured: false };
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body.privileged_key.configured).toBe(false);
    expect(body.database).toBeUndefined();
  });

  it("never includes the key, or any fragment long enough to matter", async () => {
    const { raw } = await call();
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain(SECRET.slice(0, 12));
    expect(raw.toLowerCase()).not.toContain("sb_secret_");
  });

  it("refuses a caller without the permission", async () => {
    guard = failGuard;
    const { status } = await call();
    expect(status).toBe(403);
  });
});
