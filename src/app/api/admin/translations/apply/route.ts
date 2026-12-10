import { NextResponse } from "next/server";
import { z } from "zod";
import { fail, fromDbError, requireApiPermissionSameOrigin } from "@/lib/api";
import { getServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Ships approved drafts into `title_en`.
 *
 * The write happens inside `jh_apply_translations`, not here, so the stale-draft
 * guard and the per-row outcome live in one place that the database enforces
 * regardless of which caller arrives. This route only validates the request,
 * calls the function, audits the outcome and reports per-row results back.
 */

const MAX_APPLY = 2000;

const schema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(MAX_APPLY),
});

export async function POST(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "taxonomy.manage");
  if ("error" in guard) return guard.error;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail("অবৈধ ডেটা।", 400);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "অবৈধ ডেটা।", 422);

  const supabase = await getServerClient();
  if (!supabase) return fail("Supabase কনফিগার করা নেই।", 503);

  const { data, error } = await supabase.rpc("jh_apply_translations", { p_ids: parsed.data.ids });
  if (error) return fromDbError(error);

  const rows = (data ?? []) as {
    id: string;
    entity_level: string | null;
    entity_id: string | null;
    applied: boolean;
    reason: string | null;
  }[];
  const applied = rows.filter((row) => row.applied).length;
  // `stale draft` means a human edited title_en after the draft was made; those
  // rows are now `rejected` and need a re-draft. Surfaced separately so a
  // half-failed batch is not mistaken for success.
  const failed = rows.filter((row) => !row.applied);

  await writeAudit(supabase, {
    action: "translation.apply",
    entityType: "translation_queue",
    details: {
      requested: parsed.data.ids.length,
      applied,
      failed: failed.length,
      reasons: failed.reduce<Record<string, number>>((acc, row) => {
        const key = row.reason ?? "unknown";
        acc[key] = (acc[key] ?? 0) + 1;
        return acc;
      }, {}),
    },
  });

  return NextResponse.json(
    { applied, failed: failed.length, rows },
    { headers: { "Cache-Control": "no-store" } },
  );
}
