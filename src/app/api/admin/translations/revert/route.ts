import { NextResponse } from "next/server";
import { z } from "zod";
import { fail, fromDbError, requireApiPermissionSameOrigin } from "@/lib/api";
import { getServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * Undoes one applied translation.
 *
 * `source_title_en` on the queue row holds the exact value that was replaced, so
 * a wrong draft is always one click from gone — the reviewer does not need a
 * database restore to recover from a bad batch.
 */

const schema = z.object({ id: z.string().uuid() });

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

  const { data, error } = await supabase.rpc("jh_revert_translation", { p_id: parsed.data.id });
  if (error) return fromDbError(error);

  await writeAudit(supabase, {
    action: "translation.revert",
    entityType: "translation_queue",
    entityId: parsed.data.id,
  });

  return NextResponse.json({ reverted: data === true }, { headers: { "Cache-Control": "no-store" } });
}
