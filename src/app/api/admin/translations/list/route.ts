import { NextResponse } from "next/server";
import { fail, requireApiPermission } from "@/lib/api";
import { getServerClient } from "@/lib/supabase/server";
import { getTranslationCoverage, listTranslationDrafts } from "@/lib/translation-queries";
import { MAX_PENDING_FETCH } from "@/lib/translations";

export const dynamic = "force-dynamic";

/**
 * Re-reads the review screen.
 *
 * A route rather than a server-component reload: the reviewer approves rows in
 * place and must not lose the tab, the filter or a half-typed correction to a
 * full page navigation.
 */
export async function GET(request: Request) {
  const guard = await requireApiPermission("taxonomy.manage");
  if ("error" in guard) return guard.error;

  const supabase = await getServerClient();
  if (!supabase) return fail("Supabase কনফিগার করা নেই।", 503);

  const url = new URL(request.url);
  const statusParam = url.searchParams.get("status") ?? "open";
  const status = (
    ["open", "pending", "approved", "applied", "rejected"].includes(statusParam) ? statusParam : "open"
  ) as "open" | "pending" | "approved" | "applied" | "rejected";

  try {
    const [drafts, coverage] = await Promise.all([
      listTranslationDrafts(supabase, { status, limit: MAX_PENDING_FETCH }),
      getTranslationCoverage(supabase),
    ]);
    return NextResponse.json({ drafts, coverage }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return fail((error as Error).message, 500);
  }
}
