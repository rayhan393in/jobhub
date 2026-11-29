import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { requireApiPermission } from "@/lib/api";
import { availabilityReport } from "@/lib/exams/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * "Can this exam actually be built?" — answered before publishing.
 *
 * The numbers come from the database's own functions
 * (`jh_pyq_availability`, `jh_question_availability`), which is exactly what
 * `jh_publish_schedule` and `jh_build_paper_7030` use. So a green report here
 * means publishing will succeed, and a shortage here is the same shortage that
 * would have failed — just earlier, with a number attached and without an admin
 * having to read a raw Postgres error.
 *
 * GET ?courseId=&subjectId=&topicIds=a,b&pyq=&practice=
 */
export async function GET(request: Request) {
  const guard = await requireApiPermission("exam.publish");
  if ("error" in guard) return guard.error;

  const params = new URL(request.url).searchParams;
  const courseId = params.get("courseId");
  if (!courseId) return NextResponse.json({ error: "কোর্স নির্বাচন করুন।" }, { status: 422 });

  const subjectId = params.get("subjectId") || null;
  const topicIds = (params.get("topicIds") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const needPyq = Math.max(0, Number(params.get("pyq") ?? 0) || 0);
  const needPractice = Math.max(0, Number(params.get("practice") ?? 0) || 0);

  const supabase = getAdminClient();

  // One call gives PYQ totals and the practice pool for the scope.
  const { data, error } = await supabase.rpc("jh_pyq_availability", {
    p_course_id: courseId,
    p_subject_id: subjectId,
    p_topic_ids: topicIds.length > 0 ? topicIds : null,
  });
  if (error) {
    console.error("[availability] rpc failed:", error.message);
    return NextResponse.json({ error: "প্রশ্নের প্রাপ্যতা যাচাই করা যায়নি।" }, { status: 500 });
  }

  const row = (Array.isArray(data) ? data[0] : data) ?? {};
  const pyqTotal = Number((row as Record<string, unknown>).pyq_total ?? 0);
  const pyqReady = Number((row as Record<string, unknown>).pyq_ready ?? 0);
  const pyqMissingMeta = Number((row as Record<string, unknown>).pyq_missing_meta ?? 0);

  // `jh_pyq_availability` already returns the practice pool for the SAME scope
  // (verified+approved, non-archived, same subject/topics). Asking a second
  // function would measure a different population and could disagree with the
  // builder, so the one call is the single source.
  const practicePool = Number((row as Record<string, unknown>).practice_pool ?? 0);

  const report = availabilityReport([
    { label: "PYQ (মেটাডেটা প্রস্তুত)", available: pyqReady, required: needPyq },
    { label: "প্র্যাকটিস", available: practicePool, required: needPractice },
  ]);

  return NextResponse.json(
    {
      courseId,
      subjectId,
      topicCount: topicIds.length,
      pyq: { total: pyqTotal, ready: pyqReady, missingMetadata: pyqMissingMeta },
      practice: practicePool,
      report,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
