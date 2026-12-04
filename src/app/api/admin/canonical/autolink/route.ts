import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminClient } from "@/lib/supabase/admin";
import { requireApiPermissionSameOrigin } from "@/lib/api";
import { writeAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/admin/canonical/autolink — run the cross-course linker.
 *
 * `jh_autolink_taxonomy` links a course topic/subtopic to the canonical
 * library only when the subject is already mapped and the normalized titles are
 * identical, and it creates a canonical row when there is no twin yet so the
 * NEXT course matches instead of growing a parallel branch.
 *
 * The route is preview-first on purpose: a wrong link tells students that two
 * different concepts are one, which is worse than a missing link. `apply` has
 * to be asked for explicitly, and every applied run is audited with the counts.
 */

const bodySchema = z.object({ apply: z.boolean().default(false) });

export async function POST(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "taxonomy.manage");
  if ("error" in guard) return guard.error;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await request.json().catch(() => ({})));
  } catch {
    return NextResponse.json({ error: "অবৈধ ডেটা।" }, { status: 422 });
  }

  const supabase = getAdminClient();
  const { data, error } = await supabase.rpc("jh_autolink_taxonomy", { p_apply: body.apply });
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  if (body.apply) {
    await writeAudit(supabase, {
      action: "taxonomy.autolink",
      entityType: "canonical_topics",
      entityId: null,
      details: (data ?? {}) as Record<string, unknown>,
    });
  }

  return NextResponse.json(data ?? {}, { headers: { "Cache-Control": "no-store" } });
}
