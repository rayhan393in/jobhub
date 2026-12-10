import { NextResponse } from "next/server";
import { z } from "zod";
import { fail, fromDbError, requireApiPermissionSameOrigin } from "@/lib/api";
import { getServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";
import { MAX_PENDING_FETCH } from "@/lib/translations";

export const dynamic = "force-dynamic";

/**
 * Review decisions on queued drafts: approve, reject, edit-then-approve.
 *
 * Approval is a status change only — the taxonomy tables are still untouched
 * until `POST /api/admin/translations/apply` runs. The split exists so a
 * reviewer can approve a batch, re-read it, and *then* ship it.
 */

const STATUSES = ["pending", "approved", "rejected"] as const;

const schema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(MAX_PENDING_FETCH),
  action: z.enum(["approve", "reject", "reset"]),
  /** Reviewer corrections, applied before the row is approved. */
  corrections: z
    .array(z.object({ id: z.string().uuid(), proposed_en: z.string().trim().min(1).max(200) }))
    .max(MAX_PENDING_FETCH)
    .optional(),
});

const ACTION_STATUS: Record<"approve" | "reject" | "reset", (typeof STATUSES)[number]> = {
  approve: "approved",
  reject: "rejected",
  reset: "pending",
};

export async function PATCH(request: Request) {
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

  const { ids, action, corrections } = parsed.data;
  const supabase = await getServerClient();
  if (!supabase) return fail("Supabase কনফিগার করা নেই।", 503);

  // 1. Reviewer edits land first, so an approved row always holds the text the
  //    reviewer actually read. A correction that still contains Bangla is
  //    refused: approving it would put Bangla back into title_en.
  const bangla = /[\u0980-\u09FF]/;
  for (const correction of corrections ?? []) {
    if (bangla.test(correction.proposed_en)) {
      return fail("ইংরেজি অনুবাদে বাংলা অক্ষর রাখা যাবে না।", 422, { id: correction.id });
    }
  }
  for (const correction of corrections ?? []) {
    const { error } = await supabase
      .from("translation_queue")
      .update({ proposed_en: correction.proposed_en, draft_reason: "improve" })
      .eq("id", correction.id);
    if (error) return fromDbError(error);
  }

  // 2. Flip the status. `applied`/`reverted` rows are immutable history, so they
  //    are excluded from every transition here.
  const { data, error } = await supabase
    .from("translation_queue")
    .update({
      status: ACTION_STATUS[action],
      reviewed_by: guard.user.id,
      reviewed_at: new Date().toISOString(),
    })
    .in("id", ids)
    .in("status", ["pending", "approved", "rejected"])
    .select("id, status");

  if (error) return fromDbError(error);

  await writeAudit(supabase, {
    action: `translation.${action}`,
    entityType: "translation_queue",
    details: { requested: ids.length, changed: (data ?? []).length },
  });

  return NextResponse.json(
    { updated: (data ?? []).length, rows: data ?? [] },
    { headers: { "Cache-Control": "no-store" } },
  );
}
