import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminClient } from "@/lib/supabase/admin";
import { requireApiPermissionSameOrigin, requireApiPermission } from "@/lib/api";
import { configIssues, dhakaInstant, parseTimeOfDay } from "@/lib/exams/status";
import { writeAudit } from "@/lib/audit";
import { LIVE_EXAM_OPENS_AT } from "@/lib/exams/window";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Exam templates — reusable recipes ("BCS Daily MCQ", "Petrobangla Mock").
 *
 * A template never creates an exam by itself; it pre-fills the wizard. Keeping
 * it separate from `daily_exam_config` matters: that table controls the live
 * daily rotation and must not be edited by someone tuning a one-off mock.
 */

const base = {
  courseId: z.string().uuid().nullable().default(null),
  nameBn: z.string().trim().min(2, "নাম কমপক্ষে ২ অক্ষর দিন।").max(120),
  examKind: z.enum(["daily", "weekly", "mock", "topic"]).default("daily"),
  questionCount: z.coerce.number().int().min(1).max(200).default(100),
  pyqCount: z.coerce.number().int().min(0).max(200).default(60),
  practiceCount: z.coerce.number().int().min(0).max(200).default(40),
  durationMinutes: z.coerce.number().int().min(1).max(240).default(60),
  totalMarks: z.coerce.number().positive().max(1000).default(100),
  negativeMarks: z.coerce.number().min(0).max(10).default(0.25),
  defaultStartTime: z.string().regex(/^\d{2}:\d{2}$/).default(LIVE_EXAM_OPENS_AT),
  isActive: z.boolean().default(true),
};

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), ...base }),
  z.object({ action: z.literal("update"), id: z.string().uuid(), ...base }),
  z.object({ action: z.literal("toggle"), id: z.string().uuid(), isActive: z.boolean() }),
  z.object({ action: z.literal("delete"), id: z.string().uuid() }),
]);

function row(body: z.infer<z.ZodObject<typeof base>>) {
  return {
    course_id: body.courseId,
    name_bn: body.nameBn,
    exam_kind: body.examKind,
    question_count: body.questionCount,
    pyq_count: body.pyqCount,
    practice_count: body.practiceCount,
    duration_minutes: body.durationMinutes,
    total_marks: body.totalMarks,
    negative_marks: body.negativeMarks,
    default_start_time: body.defaultStartTime,
    is_active: body.isActive,
  };
}

export async function GET(request: Request) {
  const guard = await requireApiPermission("exam.publish");
  if ("error" in guard) return guard.error;

  const courseId = new URL(request.url).searchParams.get("courseId");
  const supabase = getAdminClient();

  let query = supabase.from("exam_templates").select("*").order("name_bn");
  // NULL course_id means "available to every course", so it is always included.
  query = courseId ? query.or(`course_id.eq.${courseId},course_id.is.null`) : query.is("course_id", null);

  const { data, error } = await query;
  if (error) {
    console.error("[exam-templates] read failed:", error.message);
    return NextResponse.json({ error: "টেমপ্লেট লোড করা যায়নি।" }, { status: 500 });
  }
  return NextResponse.json({ templates: data ?? [] }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "exam.publish");
  if ("error" in guard) return guard.error;
  const { user } = guard;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "অবৈধ ডেটা।" }, { status: 422 });
  }

  const supabase = getAdminClient();

  if (body.action === "delete") {
    const { error } = await supabase.from("exam_templates").delete().eq("id", body.id);
    if (error) return NextResponse.json({ error: "মুছতে পারা যায়নি।" }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  if (body.action === "toggle") {
    const { error } = await supabase.from("exam_templates").update({ is_active: body.isActive }).eq("id", body.id);
    if (error) return NextResponse.json({ error: "পরিবর্তন সংরক্ষণ করা যায়নি।" }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  const values = row(body);
  const issues = configIssues({
    question_count: values.question_count,
    total_marks: Number(values.total_marks),
    positive_marks: 1,
    negative_marks: Number(values.negative_marks),
    duration_minutes: values.duration_minutes,
    pyq_count: values.pyq_count,
    practice_count: values.practice_count,
  });
  if (issues.length > 0) return NextResponse.json({ error: issues[0] }, { status: 422 });
  if (!parseTimeOfDay(values.default_start_time)) {
    return NextResponse.json({ error: "ডিফল্ট শুরুর সময় সঠিক নয়।" }, { status: 422 });
  }

  if (body.action === "create") {
    const { data, error } = await supabase
      .from("exam_templates")
      .insert({ ...values, created_by: user.id })
      .select("id")
      .single();
    if (error) {
      if (/duplicate key/i.test(error.message)) {
        return NextResponse.json({ error: "এই কোর্সে একই নামের টেমপ্লেট আছে।" }, { status: 409 });
      }
      console.error("[exam-templates] insert failed:", error.message);
      return NextResponse.json({ error: "টেমপ্লেট তৈরি করা যায়নি।" }, { status: 500 });
    }
    await writeAudit(supabase, {
      action: "exam_template.create",
      entityType: "exam_template",
      entityId: data.id,
      details: { name: body.nameBn, course_id: body.courseId },
    });
    return NextResponse.json({ ok: true, id: data.id }, { status: 201 });
  }

  const { error } = await supabase.from("exam_templates").update(values).eq("id", body.id);
  if (error) {
    if (/duplicate key/i.test(error.message)) {
      return NextResponse.json({ error: "এই কোর্সে একই নামের টেমপ্লেট আছে।" }, { status: 409 });
    }
    return NextResponse.json({ error: "সংরক্ষণ করা যায়নি।" }, { status: 500 });
  }
  await writeAudit(supabase, {
    action: "exam_template.update",
    entityType: "exam_template",
    entityId: body.id,
    details: { name: body.nameBn },
  });
  return NextResponse.json({ ok: true });
}

/**
 * Resolves a template + date into the concrete window the wizard shows, so what
 * the admin previews is exactly what the create endpoint will compute.
 */
export async function PUT(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "exam.publish");
  if ("error" in guard) return guard.error;

  let body: { templateId: string; date: string };
  try {
    body = z
      .object({ templateId: z.string().uuid(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
      .parse(await request.json());
  } catch {
    return NextResponse.json({ error: "অবৈধ অনুরোধ।" }, { status: 422 });
  }

  const supabase = getAdminClient();
  const { data: template } = await supabase.from("exam_templates").select("*").eq("id", body.templateId).maybeSingle();
  if (!template) return NextResponse.json({ error: "টেমপ্লেট পাওয়া যায়নি।" }, { status: 404 });

  const startsAt = dhakaInstant(body.date, String(template.default_start_time).slice(0, 5));
  if (!startsAt) return NextResponse.json({ error: "সময় গণনা করা যায়নি।" }, { status: 422 });
  const endsAt = new Date(new Date(startsAt).getTime() + Number(template.duration_minutes) * 60_000).toISOString();

  return NextResponse.json({ starts_at: startsAt, ends_at: endsAt, template });
}
