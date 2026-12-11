import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { authorizedCronRequest } from "@/lib/cron-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Staged worker endpoint. No schedule is configured until V2 is complete and a
 * scheduler with sufficient frequency is available. Do not use a preview
 * deployment against production data for routine scheduling.
 */
export async function GET(request: Request) {
  if (!authorizedCronRequest(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const { data, error } = await getAdminClient().rpc("jh_run_live_exam_worker", { p_limit: 100 });
    if (error) {
      console.error("[live-exam-worker] database request failed", error.message);
      return NextResponse.json({ error: "Worker failed" }, { status: 503 });
    }
    const run = data as { processed?: number; published?: number; errors?: unknown[] } | null;
    const errors = Array.isArray(run?.errors) ? run.errors.length : 0;
    if (errors) console.error("[live-exam-worker] run contains errors", { count: errors, runId: (data as { run_id?: number } | null)?.run_id });
    return NextResponse.json({ processed: run?.processed ?? 0, published: run?.published ?? 0, errors },
      { status: errors ? 503 : 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[live-exam-worker] unavailable", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Worker unavailable" }, { status: 503 });
  }
}
