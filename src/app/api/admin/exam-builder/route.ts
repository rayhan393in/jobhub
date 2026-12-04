import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission, requireApiPermissionSameOrigin } from "@/lib/api";
import { getServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
const uuid = z.string().uuid();
const section = z.object({ subject_id: uuid, topic_ids: z.array(uuid).max(200), subtopic_ids: z.array(uuid).max(500),
  count: z.number().int().min(1).max(100), previous_max: z.number().int().min(0).max(100), hard_count: z.number().int().min(0).max(100) });
const requestSchema = z.object({
  courseId: uuid,
  planId: uuid.nullable(),
  date: z.iso.date(),
  sections: z.array(section).length(3).nullable(),
  action: z.enum(["inventory", "preview", "save", "create", "regenerate", "publish"]).default("inventory"),
  scheduleId: uuid.optional(),
  requestKey: uuid.optional(),
});

export async function GET(request: Request) {
  const guard = await requireApiPermission("exam.publish");
  if ("error" in guard) return guard.error;
  const courseId = uuid.safeParse(new URL(request.url).searchParams.get("courseId"));
  if (!courseId.success) return NextResponse.json({ error: "কোর্স নির্বাচন করুন।" }, { status: 400 });
  const db = await getServerClient();
  if (!db) return NextResponse.json({ error: "ডেটাবেস সংযোগ নেই।" }, { status: 503 });
  // PostgREST can cap each response at 1,000 rows even when limit is higher.
  // Page deterministically and fail rather than silently hiding taxonomy.
  async function pages(kind: "subjects" | "topics" | "subtopics") {
    const all: Record<string, unknown>[] = [];
    for (let offset = 0; offset < 50_000; offset += 1000) {
      const query = kind === "subjects"
        ? db!.from("subjects").select("id,title_bn").eq("course_id", courseId.data).eq("is_active", true)
        : kind === "topics"
          ? db!.from("topics").select("id,title_bn,subject_id,subjects!inner(course_id)").eq("subjects.course_id", courseId.data).eq("is_active", true)
          : db!.from("subtopics").select("id,title_bn,topic_id,topics!inner(subjects!inner(course_id))").eq("topics.subjects.course_id", courseId.data).eq("is_active", true);
      const { data, error } = await query.order("id").range(offset, offset + 999);
      if (error) throw new Error(error.message);
      all.push(...(data ?? []));
      if ((data?.length ?? 0) < 1000) return all;
    }
    throw new Error("Taxonomy exceeds the safe page limit");
  }
  try {
    const [subjects, topics, subtopics] = await Promise.all([pages("subjects"), pages("topics"), pages("subtopics")]);
    return NextResponse.json({ subjects, topics, subtopics });
  } catch (error) {
    console.error("[exam-builder] taxonomy read failed", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "বিষয় ও টপিক পড়া যায়নি।" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "exam.publish");
  if ("error" in guard) return guard.error;
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "অবৈধ অনুরোধ।" }, { status: 400 }); }
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "তিনটি বৈধ বিষয় ও সঠিক বরাদ্দ দিন।" }, { status: 422 });
  const db = await getServerClient();
  if (!db) return NextResponse.json({ error: "ডেটাবেস সংযোগ নেই।" }, { status: 503 });
  const { courseId, planId, date, sections, action, scheduleId, requestKey } = parsed.data;
  if ((action === "save" || action === "regenerate" || action === "publish") && !scheduleId) {
    return NextResponse.json({ error: "একটি উপযুক্ত ড্রাফট নির্বাচন করুন।" }, { status: 422 });
  }
  if (action === "regenerate" && !requestKey) {
    return NextResponse.json({ error: "পুনর্নির্মাণের অনুরোধ শনাক্ত করা যায়নি।" }, { status: 422 });
  }
  if (action === "save" || action === "regenerate" || action === "publish") {
    let check = db.from("exam_schedules").select("id").eq("id", scheduleId!).eq("course_id", courseId)
      .eq("source_routine_day", date).in("status", ["draft", "published"]).gt("starts_at", new Date().toISOString());
    if (planId) {
      check = check.or(`source_plan_id.eq.${planId},source_plan_id.is.null`);
    }
    const { data: schedule, error: checkError } = await check.maybeSingle();
    if (checkError || !schedule) return NextResponse.json({ error: "নির্বাচিত কোর্স ও তারিখের উপযুক্ত ড্রাফট পাওয়া যায়নি।" }, { status: 422 });
  }
  const { data, error } = action === "publish"
    ? await db.rpc("jh_publish_advanced_exam_draft", { p_schedule_id: scheduleId })
    : action === "save" || action === "regenerate"
      ? await db.rpc("jh_save_advanced_exam_draft", { p_schedule_id: scheduleId, p_sections: sections, p_request_key: action === "regenerate" ? requestKey : null })
      : await db.rpc(action === "create" ? "jh_create_advanced_exam_draft" : action === "preview" ? "jh_preview_advanced_exam" : "jh_exam_builder_inventory", {
        p_course_id: courseId, p_plan_id: planId, p_date: date, p_sections: sections,
      });
  if (error) {
    if (error.code === "23505") return NextResponse.json({ error: "এই প্ল্যান ও তারিখে পরীক্ষা আছে; নতুন ড্রাফট তৈরি হয়নি।" }, { status: 409 });
    if (["22023", "22P02"].includes(error.code)) return NextResponse.json({ error: "কনফিগারেশন বা বিষয়-টপিকের সম্পর্ক সঠিক নয়।" }, { status: 422 });
    if (error.code === "42501") return NextResponse.json({ error: "পরীক্ষার সময় শুরু হয়ে গেছে বা এটি লক করা আছে।" }, { status: 409 });
    console.error("[exam-builder] action failed", error.message);
    return NextResponse.json({ error: "প্রশ্নের সংখ্যা যাচাই বা সংরক্ষণ করা যায়নি।" }, { status: 500 });
  }
  return NextResponse.json(data);
}
