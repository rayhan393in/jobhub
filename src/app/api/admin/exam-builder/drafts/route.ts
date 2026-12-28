import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/lib/api";
import { getServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const guard = await requireApiPermission("exam.publish");
  if ("error" in guard) return guard.error;
  const params = new URL(request.url).searchParams;
  const parsed = z.object({ courseId: z.string().uuid(), date: z.iso.date(), planId: z.string().uuid().nullable() }).safeParse({
    courseId: params.get("courseId"), date: params.get("date"), planId: params.get("planId") || null,
  });
  if (!parsed.success) return NextResponse.json({ error: "কোর্স ও তারিখ নির্বাচন করুন।" }, { status: 422 });
  const db = await getServerClient();
  if (!db) return NextResponse.json({ error: "ডেটাবেস সংযোগ নেই।" }, { status: 503 });
  let query = db.from("exam_schedules").select("id,title_bn,starts_at,status,lifecycle_version").eq("course_id", parsed.data.courseId)
    .eq("source_routine_day", parsed.data.date).in("status", ["draft", "published"])
    .eq("question_count", 100).gt("starts_at", new Date().toISOString());
  if (parsed.data.planId) {
    query = query.or(`source_plan_id.eq.${parsed.data.planId},source_plan_id.is.null`);
  }
  const { data, error } = await query.order("starts_at").limit(100);
  if (error) {
    console.error("[exam-builder] draft read failed", error.message);
    return NextResponse.json({ error: "উপযুক্ত ড্রাফট পড়া যায়নি।" }, { status: 500 });
  }
  return NextResponse.json({ drafts: data ?? [] });
}
