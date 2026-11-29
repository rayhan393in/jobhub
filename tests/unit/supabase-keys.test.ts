import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The privileged-key migration.
 *
 * The env module reads `process.env` at import time, so each case re-imports it
 * with `vi.resetModules()` after adjusting the environment. The assertions are
 * about *how the key is treated*, which is the part that silently broke when
 * the new opaque `sb_secret_…` keys arrived: they are not JWTs, and anything
 * that decodes or re-signs them will fail at runtime, not at build time.
 */

const SECRET = "sb_secret_" + "a".repeat(40);
const PUBLISHABLE = "sb_publishable_" + "b".repeat(40);
const LEGACY_JWT = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2lnbmF0dXJl";

async function loadEnv(vars: Record<string, string | undefined>) {
  const saved = { ...process.env };
  for (const [name, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  // The module resolves process.env at import time, so it must be re-evaluated
  // rather than re-imported (a query-string import would not transform).
  vi.resetModules();
  const mod = await import("@/lib/supabase/env");
  return {
    mod,
    restore: () => {
      process.env = { ...saved };
      vi.resetModules();
    },
  };
}

const BASE = {
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: PUBLISHABLE,
};

afterEach(() => {
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
});

describe("privileged key resolution", () => {
  it("prefers SUPABASE_SECRET_KEY and reports it as a new API key", async () => {
    const { mod, restore } = await loadEnv({
      ...BASE,
      SUPABASE_SECRET_KEY: SECRET,
      SUPABASE_SERVICE_ROLE_KEY: LEGACY_JWT,
    });
    try {
      expect(mod.privilegedKey).toBe(SECRET);
      expect(mod.privilegedKeySource).toBe("secret");
      expect(mod.privilegedKeyDiagnostics()).toMatchObject({ source: "secret", kind: "new_api_key", configured: true });
    } finally {
      restore();
    }
  });

  it("still accepts the legacy service_role JWT during the migration", async () => {
    const { mod, restore } = await loadEnv({ ...BASE, SUPABASE_SERVICE_ROLE_KEY: LEGACY_JWT });
    try {
      expect(mod.privilegedKey).toBe(LEGACY_JWT);
      expect(mod.privilegedKeySource).toBe("service_role");
      expect(mod.privilegedKeyDiagnostics()).toMatchObject({ source: "service_role", kind: "jwt" });
    } finally {
      restore();
    }
  });

  it("keeps working when only the legacy variable exists", async () => {
    const { mod, restore } = await loadEnv({ ...BASE, SUPABASE_SERVICE_ROLE_KEY: LEGACY_JWT });
    try {
      // The old exported names must not break the migration window.
      expect(mod.serviceRoleKey).toBe(LEGACY_JWT);
      expect(mod.hasServiceRole).toBe(true);
      expect(mod.hasPrivilegedKey).toBe(true);
    } finally {
      restore();
    }
  });

  it("reports 'missing' rather than throwing when neither variable is set", async () => {
    const { mod, restore } = await loadEnv({ ...BASE });
    try {
      expect(mod.privilegedKey).toBe("");
      expect(mod.hasPrivilegedKey).toBe(false);
      expect(mod.privilegedKeyDiagnostics()).toMatchObject({ source: null, kind: "missing", configured: false });
      expect(() => mod.assertServerEnv()).toThrow(/SUPABASE_SECRET_KEY/);
    } finally {
      restore();
    }
  });

  it("accepts a new-format publishable key through the anon variable", async () => {
    const { mod, restore } = await loadEnv({
      NEXT_PUBLIC_SUPABASE_URL: BASE.NEXT_PUBLIC_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: PUBLISHABLE,
    });
    try {
      expect(mod.supabaseEnv.anonKey).toBe(PUBLISHABLE);
      expect(mod.isSupabaseConfigured).toBe(true);
    } finally {
      restore();
    }
  });
});

describe("key-type detection", () => {
  it("recognises new API keys and JWTs", async () => {
    const { mod, restore } = await loadEnv({ ...BASE });
    try {
      expect(mod.isNewApiKey(SECRET)).toBe(true);
      expect(mod.isNewApiKey(PUBLISHABLE)).toBe(true);
      expect(mod.isNewApiKey(LEGACY_JWT)).toBe(false);
      expect(mod.isJwt(LEGACY_JWT)).toBe(true);
      expect(mod.isJwt(SECRET)).toBe(false);
    } finally {
      restore();
    }
  });

  it("never treats an sb_secret_ key as a JWT", async () => {
    const { mod, restore } = await loadEnv({ ...BASE, SUPABASE_SECRET_KEY: SECRET });
    try {
      expect(mod.isJwt(mod.privilegedKey)).toBe(false);
      expect(mod.privilegedKeyDiagnostics().kind).toBe("new_api_key");
    } finally {
      restore();
    }
  });
});

describe("no secret can leak into the browser bundle", () => {
  const root = process.cwd();
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");

  it("only reads the secret key in server modules", () => {
    const env = read("src/lib/supabase/env.ts");
    expect(env).toContain("SUPABASE_SECRET_KEY");
    // The whole point of the name is that Next.js never inlines it.
    expect(env).not.toContain("NEXT_PUBLIC_SUPABASE_SECRET");
  });

  it("the admin client is server-only", () => {
    expect(read("src/lib/supabase/admin.ts").startsWith('import "server-only";')).toBe(true);
  });

  it("round-trips the key verbatim — no decoding, splitting or re-signing", () => {
    const admin = read("src/lib/supabase/admin.ts");
    expect(admin).toContain("createClient(supabaseEnv.url, privilegedKey");
    // A manual JWT split would be the classic "treat it like the old key" bug.
    expect(admin).not.toMatch(/privilegedKey\s*\.\s*split/);
    expect(admin).not.toMatch(/atob|Buffer\.from\(\s*privilegedKey/);
  });

  it("the diagnostics endpoint reports the source, never the key", () => {
    const route = read("src/app/api/admin/diagnostics/route.ts");
    expect(route).toContain("privilegedKeyDiagnostics");
    expect(route).not.toContain("privilegedKey }");
    expect(route).not.toMatch(/privilegedKey\s*[,}]/);
  });
});
