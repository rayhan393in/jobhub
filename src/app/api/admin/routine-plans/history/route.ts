import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminClient } from "@/lib/supabase/admin";
import { requireApiPermission } from "@/lib/api";

/**
 * GET /api/admin/routine-plans/history?courseId=…
 *
 * Import batches for one course, newest first, with the admin's name resolved.
 * Kept separate from the plans endpoint so the History tab can refresh without
 * re-fetching the whole plan tree.
 */

export const dynamic = "force-dynamic";

const schema = z.object({
  courseId: z.string().uuid(),
  planId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export async function GET(request: Request) {
  const guard = await requireApiPermission("routine.manage");
  if ("error" in guard) return guard.error;

  const url = new URL(request.url);
  const parsed = schema.safeParse({
    courseId: url.searchParams.get("courseId"),
    planId: url.searchParams.get("planId") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  });
  if (!parsed.success) return NextResponse.json({ error: "অবৈধ অনুরোধ।" }, { status: 422 });

  const supabase = getAdminClient();
  let query = supabase
    .from("routine_import_batches")
    .select("*")
    .eq("course_id", parsed.data.courseId)
    .order("created_at", { ascending: false })
    .limit(parsed.data.limit);
  if (parsed.data.planId) query = query.eq("plan_id", parsed.data.planId);

  const { data, error } = await query;
  if (error) {
    console.error("[routine-plans/history]", error.message);
    return NextResponse.json({ error: "ইমপোর্ট ইতিহাস পড়া যায়নি।" }, { status: 500 });
  }

  const rows = data ?? [];
  // Resolve admin names and plan titles in one batched pass each.
  const userIds = [...new Set(rows.map((row) => row.created_by).filter(Boolean))] as string[];
  const planIds = [...new Set(rows.map((row) => row.plan_id).filter(Boolean))] as string[];

  const [{ data: profiles }, { data: plans }] = await Promise.all([
    userIds.length > 0 ? supabase.from("profiles").select("id, full_name").in("id", userIds) : Promise.resolve({ data: [] }),
    planIds.length > 0 ? supabase.from("routine_plans").select("id, title_bn").in("id", planIds) : Promise.resolve({ data: [] }),
  ]);
  const nameById = new Map((profiles ?? []).map((row) => [row.id as string, row.full_name as string]));
  const planTitleById = new Map((plans ?? []).map((row) => [row.id as string, row.title_bn as string]));

  return NextResponse.json(
    {
      batches: rows.map((row) => ({
        ...row,
        admin_name: row.created_by ? nameById.get(row.created_by) ?? "—" : "—",
        plan_title: row.plan_id ? planTitleById.get(row.plan_id) ?? "—" : "—",
      })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
