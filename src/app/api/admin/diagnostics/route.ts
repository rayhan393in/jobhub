import { NextResponse } from "next/server";
import { requireApiPermission } from "@/lib/api";
import { getAdminClient } from "@/lib/supabase/admin";
import { privilegedKeyDiagnostics, isSupabaseConfigured, supabaseEnv } from "@/lib/supabase/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/admin/diagnostics
 *
 * "Is the server actually wired to the database?" — answered without ever
 * revealing a secret. Built because a missing privileged key used to surface as
 * a vague per-module banner instead of naming the cause.
 *
 * Reports only: which variable supplied the key (never the key), whether it is
 * a new API key or a legacy JWT, and whether a real query succeeds. Only admins
 * who can publish exams may call it.
 */
export async function GET() {
  const guard = await requireApiPermission("exam.publish");
  if ("error" in guard) return guard.error;

  const key = privilegedKeyDiagnostics();
  const checks: Record<string, unknown> = {
    url_configured: Boolean(supabaseEnv.url),
    anon_configured: Boolean(supabaseEnv.anonKey),
    supabase_configured: isSupabaseConfigured,
    privileged_key: key,
  };

  if (key.configured) {
    try {
      const supabase = getAdminClient();
      const [courses, attempts] = await Promise.all([
        supabase.from("courses").select("id", { count: "exact", head: true }),
        supabase.from("exam_attempts").select("id", { count: "exact", head: true }),
      ]);
      checks.database = {
        reachable: !courses.error && !attempts.error,
        course_count: courses.count,
        attempt_count: attempts.count,
        error: courses.error?.message ?? attempts.error?.message ?? null,
      };
    } catch (caught) {
      checks.database = {
        reachable: false,
        error: caught instanceof Error ? caught.message : String(caught),
      };
    }
  }

  return NextResponse.json(checks, { headers: { "Cache-Control": "no-store" } });
}
