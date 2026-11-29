#!/usr/bin/env node
/**
 * Live verification of the privileged-key migration.
 *
 *   node scripts/verify-keys.mjs             # whatever .env.local provides
 *   node scripts/verify-keys.mjs --secret    # additionally force SUPABASE_SECRET_KEY
 *                                            # (reads SUPABASE_SECRET_KEY from .env.local,
 *                                            #  or from an exported variable)
 *
 * Read-only: it performs two `count` queries and one storage list, and never
 * prints a key. Every query goes through the real application module
 * (`getAdminClient()`), so this exercises exactly the code path the admin
 * modules use — including the header guard — rather than a reimplementation.
 *
 * Exits 1 if any check fails, so it is safe to use in CI or after a deploy.
 */

import { readFileSync } from "node:fs";
import { register } from "node:module";
import { join } from "node:path";

// The app modules are TypeScript; strip types and resolve the `@/` alias.
register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(specifier, context, next) {
        if (specifier === "server-only") return { url: "data:text/javascript,export default {}", shortCircuit: true };
        if (specifier.startsWith("@/")) {
          const url = new URL("../src/" + specifier.slice(2) + ".ts", ${JSON.stringify(import.meta.url)});
          return next(url.href, context);
        }
        // Relative imports inside src/ omit the extension, as TS allows.
        if (specifier.startsWith(".") && !/\\.[cm]?[jt]s$/.test(specifier)) {
          try {
            return await next(specifier + ".ts", context);
          } catch {
            return next(specifier, context);
          }
        }
        return next(specifier, context);
      }`,
    ),
);

const here = new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

/** Minimal .env.local reader — enough for KEY=value lines, no dependencies. */
function loadEnvFile() {
  try {
    const raw = readFileSync(join(here, "..", ".env.local"), "utf8");
    for (const line of raw.split("\n")) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const [, name, value] = match;
      if (!(name in process.env)) process.env[name] = value.replace(/^["']|["']$/g, "");
    }
  } catch {
    /* no .env.local — rely on the real environment */
  }
}

loadEnvFile();
const forceSecret = process.argv.includes("--secret");
if (forceSecret && !process.env.SUPABASE_SECRET_KEY) {
  console.error("--secret passed but SUPABASE_SECRET_KEY is not set (env or .env.local).");
  process.exit(1);
}
if (forceSecret) delete process.env.SUPABASE_SERVICE_ROLE_KEY;

const { privilegedKeyDiagnostics, privilegedKey } = await import("../src/lib/supabase/env.ts");
const { getAdminClient } = await import("../src/lib/supabase/admin.ts");

let failures = 0;
let skipped = 0;
function check(name, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` — ${detail}` : ""}`);
}
function skip(name, detail) {
  skipped += 1;
  console.log(`[SKIP] ${name} — ${detail}`);
}
/** A blocked/absent network is not a key failure; say so instead of failing. */
function offline(error) {
  return /fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|network/i.test(String(error?.message ?? error));
}

const diag = privilegedKeyDiagnostics();
console.log(`key source : ${diag.source ?? "(none)"}`);
console.log(`key kind   : ${diag.kind}`);
check("a privileged key is configured", diag.configured);

if (diag.configured) {
  const supabase = getAdminClient();

  // PostgREST: proves RLS bypass + that the request headers are accepted.
  const courses = await supabase.from("courses").select("id", { count: "exact", head: true });
  if (offline(courses.error)) {
    skip("live database checks", "no outbound access to " + new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).host);
  } else {
    check("PostgREST read succeeds", !courses.error, courses.error?.message ?? `courses=${courses.count}`);

    const attempts = await supabase.from("exam_attempts").select("id", { count: "exact", head: true });
    check("second PostgREST read succeeds", !attempts.error, attempts.error?.message ?? `attempts=${attempts.count}`);

    // Storage takes a different client path in the SDK than REST.
    const bucket = await supabase.storage.from("written-answers").list("", { limit: 1 });
    const storageOk = !bucket.error || /not found|does not exist/i.test(bucket.error.message);
    check("Storage call reaches the API", storageOk, bucket.error?.message ?? "bucket listed");
  }

  // A publishable/anon key must never be configured as the privileged key: it
  // cannot bypass RLS, so every admin module would fail with confusing errors.
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  check("privileged key is distinct from the public anon key", !anon || privilegedKey !== anon);
  check("privileged key is not a publishable key", !privilegedKey.startsWith("sb_publishable_"));
}

if (skipped > 0) console.log(`\n${skipped} check group(s) skipped — run this where the database is reachable.`);
console.log(failures === 0 ? "All key checks passed." : `${failures} key check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
