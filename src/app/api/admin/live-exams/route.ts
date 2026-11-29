import { NextResponse } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";
import { requireApiPermissionSameOrigin, requireApiPermission } from "@/lib/api";
import {
  availabilityReport,
  canPerform,
  configIssues,
  dhakaInstant,
  displayStatus,
  findOverlap,
  type ExamAction,
} from "@/lib/exams/status";
import { planDayNumber } from "@/lib/routines/plan";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Live Exam Manager registry.
 *
 * This route does NOT build papers — the two existing producers
 * (`jh_publish_schedule` and `POST /api/admin/daily-exam`) do that, with the
 * question bank, composition rules and loud shortfall errors already encoded in
 * SQL. This route owns the registry: listing, creating drafts, and the
 * lifecycle actions that the state machine permits.
 *
 * Every write is scoped to a course the caller explicitly chose, and every
 * action is checked against `canPerform()` before touching the database. The
 * database's freeze trigger is still the final authority — this is the readable
 * error before it.
 */

type Supabase = SupabaseClient;

function adminDb(): Supabase | null {
  try {
    return getAdminClient();
  } catch {
    return null;
  }
}

function dbError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  // The freeze trigger and delete guard raise Bengali messages meant for the
  // admin; surface those verbatim rather than flattening them.
  if (/পরিবর্তন করা যাবে না|আর্কাইভ করুন|ইতিহাস হারিয়ে যাবে/.test(message)) {
    return NextResponse.json({ error: message }, { status: 409 });
  }
  if (/duplicate key/i.test(message)) {
    return NextResponse.json(
      { error: "একই সময়ে এই কোর্সের আরেকটি পরীক্ষা ইতিমধ্যে আছে — সময় বদলান বা পুরনোটি বাতিল করুন।" },
      { status: 409 },
    );
  }
  if (/violates check constraint/i.test(message)) {
    return NextResponse.json({ error: "মানগুলো সঠিক নয় — সময়, নম্বর ও প্রশ্নসংখ্যা মিলিয়ে দেখুন।" }, { status: 422 });
  }
  console.error("[live-exams] database error:", message);
  return NextResponse.json({ error: "সার্ভারে সমস্যা হয়েছে। আবার চেষ্টা করুন।" }, { status: 500 });
}

type ScheduleRow = {
  id: string;
  course_id: string;
  kind: string;
  exam_kind: string;
  title_bn: string;
  title_en: string;
  starts_at: string;
  ends_at: string;
  result_release_at: string;
  duration_minutes: number;
  question_count: number;
  total_marks: number;
  positive_marks: number;
  negative_marks: number;
  status: string;
  sync_status: string;
  config_version: number;
  source_plan_id: string | null;
  source_routine_day: string | null;
  routine_id: string | null;
  settings: Record<string, unknown> | null;
  created_at: string;
  published_at: string | null;
};

const SELECT =
  "id, course_id, kind, exam_kind, title_bn, title_en, starts_at, ends_at, result_release_at, " +
  "duration_minutes, question_count, total_marks, positive_marks, negative_marks, status, sync_status, " +
  "config_version, source_plan_id, source_routine_day, routine_id, settings, created_at, published_at";

/**
 * GET /api/admin/live-exams?courseId=&planId=&status=&source=&q=
 *
 * Returns the registry for one course plus the derived status, attempt counts
 * and the plan title, so the table needs no follow-up requests.
 */
export async function GET(request: Request) {
  const guard = await requireApiPermission("exam.publish");
  if ("error" in guard) return guard.error;

  const url = new URL(request.url);
  const courseId = url.searchParams.get("courseId");
  const planId = url.searchParams.get("planId");
  const statusFilter = url.searchParams.get("status");
  const source = url.searchParams.get("source");
  const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();

  const supabase = adminDb();
  if (!supabase) return NextResponse.json({ error: "সার্ভার কনফিগারেশন নেই।" }, { status: 500 });
  if (!courseId) return NextResponse.json({ exams: [], plans: [], templates: [], stats: null });

  const [{ data: schedules, error }, { data: plans }, { data: templates }] = await Promise.all([
    supabase
      .from("exam_schedules")
      .select(SELECT)
      .eq("course_id", courseId)
      .order("starts_at", { ascending: false })
      .limit(400),
    supabase
      .from("routine_plans")
      .select("id, title_bn, status, start_date, duration_days")
      .eq("course_id", courseId)
      .order("created_at", { ascending: true }),
    supabase
      .from("exam_templates")
      .select("id, course_id, name_bn, exam_kind, question_count, pyq_count, practice_count, duration_minutes, total_marks, negative_marks, default_start_time, is_active")
      .or(`course_id.eq.${courseId},course_id.is.null`)
      .order("name_bn"),
  ]);
  if (error) return dbError(error);

  const rows = (schedules ?? []) as unknown as ScheduleRow[];
  const planTitle = new Map((plans ?? []).map((plan) => [plan.id as string, plan.title_bn as string]));

  // Attempt counts per schedule: one grouped query instead of N.
  const scheduleIds = rows.map((row) => row.id);
  const attemptsBySchedule = new Map<string, { total: number; submitted: number; avg: number | null }>();
  if (scheduleIds.length > 0) {
    const { data: attempts } = await supabase
      .from("exam_attempts")
      .select("schedule_id, status, score")
      .in("schedule_id", scheduleIds);
    const bucket = new Map<string, { total: number; submitted: number; sum: number }>();
    for (const attempt of attempts ?? []) {
      const key = attempt.schedule_id as string;
      if (!key) continue;
      const entry = bucket.get(key) ?? { total: 0, submitted: 0, sum: 0 };
      entry.total += 1;
      if (attempt.status === "submitted") {
        entry.submitted += 1;
        entry.sum += Number(attempt.score ?? 0);
      }
      bucket.set(key, entry);
    }
    for (const [key, entry] of bucket) {
      attemptsBySchedule.set(key, {
        total: entry.total,
        submitted: entry.submitted,
        avg: entry.submitted > 0 ? Math.round((entry.sum / entry.submitted) * 100) / 100 : null,
      });
    }
  }

  const exams = rows.map((row) => {
    const attempts = attemptsBySchedule.get(row.id);
    const display = displayStatus(
      { status: row.status, starts_at: row.starts_at, ends_at: row.ends_at, result_release_at: row.result_release_at },
      { released: row.status === "completed" },
    );
    return {
      id: row.id,
      course_id: row.course_id,
      kind: row.kind,
      exam_kind: row.exam_kind,
      title_bn: row.title_bn,
      title_en: row.title_en,
      starts_at: row.starts_at,
      ends_at: row.ends_at,
      result_release_at: row.result_release_at,
      duration_minutes: row.duration_minutes,
      question_count: row.question_count,
      total_marks: Number(row.total_marks),
      positive_marks: Number(row.positive_marks),
      negative_marks: Number(row.negative_marks),
      status: row.status,
      display_status: display,
      sync_status: row.sync_status,
      config_version: row.config_version,
      source: row.source_plan_id ? "routine" : "independent",
      plan_id: row.source_plan_id,
      plan_title: row.source_plan_id ? (planTitle.get(row.source_plan_id) ?? null) : null,
      routine_day: row.source_routine_day,
      day_number:
        row.source_routine_day && row.source_plan_id
          ? planDayNumber(
              (plans ?? []).find((plan) => plan.id === row.source_plan_id)?.start_date as string | null,
              row.source_routine_day,
            )
          : null,
      attempts: attempts?.total ?? 0,
      submitted: attempts?.submitted ?? 0,
      average_score: attempts?.avg ?? null,
      has_attempts: (attempts?.total ?? 0) > 0,
    };
  });

  const filtered = exams.filter((exam) => {
    if (planId && exam.plan_id !== planId) return false;
    if (statusFilter && statusFilter !== "all" && exam.display_status !== statusFilter) return false;
    if (source === "routine" && exam.source !== "routine") return false;
    if (source === "independent" && exam.source !== "independent") return false;
    if (query && !exam.title_bn.toLowerCase().includes(query)) return false;
    return true;
  });

  // Stats are computed over the whole course, not the filtered slice, so the
  // KPI row does not jump when an admin narrows the table.
  const stats = {
    total: exams.length,
    draft: exams.filter((exam) => exam.display_status === "draft").length,
    scheduled: exams.filter((exam) => exam.display_status === "scheduled").length,
    live: exams.filter((exam) => exam.display_status === "live").length,
    completed: exams.filter((exam) => exam.display_status === "completed").length,
    result_pending: exams.filter((exam) => exam.display_status === "result_pending").length,
    result_published: exams.filter((exam) => exam.display_status === "result_published").length,
    cancelled: exams.filter((exam) => exam.display_status === "cancelled").length,
    archived: exams.filter((exam) => exam.display_status === "archived").length,
    routine_linked: exams.filter((exam) => exam.source === "routine").length,
    needs_review: exams.filter((exam) => exam.sync_status === "pending_review" || exam.sync_status === "out_of_sync").length,
  };

  return NextResponse.json(
    {
      courseId,
      exams: filtered,
      allExams: exams.length,
      plans: (plans ?? []).map((plan) => ({
        id: plan.id,
        title_bn: plan.title_bn,
        status: plan.status,
        start_date: plan.start_date,
        duration_days: plan.duration_days,
      })),
      templates: templates ?? [],
      stats,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

// ---------------------------------------------------------------------------
// POST — create a draft or a scheduled exam
// ---------------------------------------------------------------------------

const createSchema = z.object({
  action: z.literal("create"),
  courseId: z.string().uuid(),
  titleBn: z.string().trim().min(3, "পরীক্ষার নাম কমপক্ষে ৩ অক্ষর দিন।").max(160),
  source: z.enum(["routine", "independent"]).default("independent"),
  planId: z.string().uuid().nullable().optional(),
  routineDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  examKind: z.enum(["daily", "weekly", "mock", "topic"]).default("daily"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  durationMinutes: z.coerce.number().int().min(1).max(240).default(60),
  questionCount: z.coerce.number().int().min(1).max(200).default(100),
  totalMarks: z.coerce.number().positive().max(1000).default(100),
  positiveMarks: z.coerce.number().positive().max(10).default(1),
  negativeMarks: z.coerce.number().min(0).max(10).default(0.25),
  pyqCount: z.coerce.number().int().min(0).max(200).default(0),
  practiceCount: z.coerce.number().int().min(0).max(200).default(0),
  resultDelayMinutes: z.coerce.number().int().min(0).max(10080).default(30),
  templateId: z.string().uuid().nullable().optional(),
  publish: z.boolean().default(false),
});

const actionSchema = z.object({
  action: z.enum(["publish", "cancel", "complete", "archive", "restore", "reschedule", "duplicate"]),
  id: z.string().uuid(),
  /** Only for reschedule. */
  startsAt: z.string().datetime({ offset: true }).optional(),
  durationMinutes: z.coerce.number().int().min(1).max(240).optional(),
});

const deleteSchema = z.object({ action: z.literal("delete"), id: z.string().uuid() });

const bodySchema = z.discriminatedUnion("action", [
  createSchema,
  actionSchema.extend({ action: z.enum(["publish", "cancel", "complete", "archive", "restore", "reschedule", "duplicate"]) }),
  deleteSchema,
]);

async function loadOne(supabase: Supabase, id: string) {
  const { data } = await supabase.from("exam_schedules").select(SELECT).eq("id", id).maybeSingle();
  return (data as unknown as ScheduleRow | null) ?? null;
}

async function hasSubmittedAttempts(supabase: Supabase, id: string) {
  const { count } = await supabase
    .from("exam_attempts")
    .select("id", { count: "exact", head: true })
    .eq("schedule_id", id)
    .neq("status", "in_progress");
  return (count ?? 0) > 0;
}

export async function POST(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "exam.publish");
  if ("error" in guard) return guard.error;
  const { user } = guard;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "অবৈধ ডেটা — নাম, তারিখ ও সময় ঠিকভাবে দিন।" }, { status: 422 });
  }

  const supabase = adminDb();
  if (!supabase) return NextResponse.json({ error: "সার্ভার কনফিগারেশন নেই।" }, { status: 500 });

  if (body.action === "create") return createExam(supabase, user.id, body);

  // ---- lifecycle actions --------------------------------------------------
  const schedule = await loadOne(supabase, body.id);
  if (!schedule) return NextResponse.json({ error: "পরীক্ষাটি পাওয়া যায়নি।" }, { status: 404 });

  const attempts = await hasSubmittedAttempts(supabase, schedule.id);
  const check = canPerform(body.action as ExamAction, schedule, { hasSubmittedAttempts: attempts });
  if (!check.allowed) return NextResponse.json({ error: check.reason }, { status: 409 });

  if (body.action === "reschedule") {
    if (!body.startsAt) return NextResponse.json({ error: "নতুন শুরুর সময় দিন।" }, { status: 422 });
    const duration = body.durationMinutes ?? schedule.duration_minutes;
    const startsAt = body.startsAt;
    const endsAt = new Date(new Date(startsAt).getTime() + duration * 60_000).toISOString();
    const resultReleaseAt = new Date(new Date(endsAt).getTime() + 30 * 60_000).toISOString();
    const { error } = await supabase
      .from("exam_schedules")
      .update({
        starts_at: startsAt,
        ends_at: endsAt,
        result_release_at: resultReleaseAt,
        duration_minutes: duration,
        config_version: schedule.config_version + 1,
        updated_at: new Date().toISOString(),
      })
      .eq("id", schedule.id);
    if (error) return dbError(error);
    await supabase.from("audit_logs").insert({
      actor_id: user.id,
      action: "exam.reschedule",
      entity_type: "exam_schedule",
      entity_id: schedule.id,
      details: { from: schedule.starts_at, to: startsAt, version: schedule.config_version + 1 },
    });
    return NextResponse.json({ ok: true, starts_at: startsAt, ends_at: endsAt });
  }

  if (body.action === "duplicate") {
    const window = 60 * 60_000;
    const starts = new Date(new Date(schedule.starts_at).getTime() + 24 * window).toISOString();
    const ends = new Date(new Date(schedule.ends_at).getTime() + 24 * window).toISOString();
    const { data, error } = await supabase
      .from("exam_schedules")
      .insert({
        course_id: schedule.course_id,
        kind: schedule.kind,
        exam_kind: schedule.exam_kind,
        title_bn: `${schedule.title_bn} (কপি)`,
        title_en: schedule.title_en,
        starts_at: starts,
        ends_at: ends,
        result_release_at: new Date(new Date(ends).getTime() + 30 * 60_000).toISOString(),
        duration_minutes: schedule.duration_minutes,
        question_count: schedule.question_count,
        total_marks: schedule.total_marks,
        positive_marks: schedule.positive_marks,
        negative_marks: schedule.negative_marks,
        status: "draft",
        source_plan_id: schedule.source_plan_id,
        source_routine_day: schedule.source_routine_day,
        sync_status: schedule.sync_status,
        settings: schedule.settings ?? {},
        created_by: user.id,
      })
      .select("id")
      .single();
    if (error) return dbError(error);
    await supabase.from("audit_logs").insert({
      actor_id: user.id,
      action: "exam.duplicate",
      entity_type: "exam_schedule",
      entity_id: data.id,
      details: { from: schedule.id },
    });
    return NextResponse.json({ ok: true, id: data.id }, { status: 201 });
  }

  // publish | cancel | complete | archive | restore
  const patch: Record<string, unknown> = {};
  const now = new Date().toISOString();
  switch (body.action) {
    case "publish":
      patch.status = "published";
      patch.published_by = user.id;
      patch.published_at = now;
      break;
    case "cancel":
      patch.status = "cancelled";
      patch.cancelled_at = now;
      break;
    case "complete":
      patch.status = "completed";
      break;
    case "archive":
      patch.status = "archived";
      patch.archived_at = now;
      break;
    case "restore":
      // Restoring returns the exam to the state it can safely resume from.
      patch.status = schedule.starts_at <= now ? "published" : "draft";
      patch.archived_at = null;
      break;
  }

  const { error } = await supabase.from("exam_schedules").update(patch).eq("id", schedule.id);
  if (error) return dbError(error);

  await supabase.from("audit_logs").insert({
    actor_id: user.id,
    action: `exam.${body.action}`,
    entity_type: "exam_schedule",
    entity_id: schedule.id,
    details: { from: schedule.status, to: patch.status },
  });

  return NextResponse.json({ ok: true, status: patch.status });
}

// ---------------------------------------------------------------------------
// createExam — validates a recipe, checks availability, then inserts a draft
// ---------------------------------------------------------------------------

async function createExam(
  supabase: Supabase,
  userId: string,
  body: z.infer<typeof createSchema>,
): Promise<NextResponse> {
  const issues = configIssues({
    question_count: body.questionCount,
    total_marks: body.totalMarks,
    positive_marks: body.positiveMarks,
    negative_marks: body.negativeMarks,
    duration_minutes: body.durationMinutes,
    pyq_count: body.pyqCount,
    practice_count: body.practiceCount,
  });
  if (issues.length > 0) return NextResponse.json({ error: issues[0], issues }, { status: 422 });

  const startsAt = dhakaInstant(body.date, body.startTime);
  if (!startsAt) return NextResponse.json({ error: "শুরুর সময় সঠিক নয়।" }, { status: 422 });
  const endsAt = new Date(new Date(startsAt).getTime() + body.durationMinutes * 60_000).toISOString();
  const resultReleaseAt = new Date(new Date(endsAt).getTime() + body.resultDelayMinutes * 60_000).toISOString();

  // A routine-linked exam must point at a plan that belongs to THIS course.
  if (body.source === "routine") {
    if (!body.planId) return NextResponse.json({ error: "রুটিন-লিংকড পরীক্ষার জন্য একটি প্ল্যান বেছে নিন।" }, { status: 422 });
    const { data: plan } = await supabase
      .from("routine_plans")
      .select("id, course_id, status")
      .eq("id", body.planId)
      .maybeSingle();
    if (!plan || plan.course_id !== body.courseId) {
      return NextResponse.json({ error: "এই প্ল্যানটি নির্বাচিত কোর্সের নয়।" }, { status: 422 });
    }
    if (plan.status === "archived") {
      return NextResponse.json({ error: "আর্কাইভ করা প্ল্যান থেকে পরীক্ষা তৈরি করা যায় না।" }, { status: 422 });
    }
  }

  // Overlap check across the same course's draft/published exams.
  const { data: nearby } = await supabase
    .from("exam_schedules")
    .select("id, course_id, starts_at, ends_at, status")
    .eq("course_id", body.courseId)
    .in("status", ["draft", "published"])
    .gte("ends_at", new Date(new Date(startsAt).getTime() - 7 * 86_400_000).toISOString())
    .lte("starts_at", new Date(new Date(endsAt).getTime() + 7 * 86_400_000).toISOString());
  const clash = findOverlap(
    { course_id: body.courseId, starts_at: startsAt, ends_at: endsAt },
    (nearby ?? []) as { id: string; course_id: string; starts_at: string; ends_at: string; status: string }[],
  );
  if (clash) {
    return NextResponse.json(
      { error: "এই সময়ে এই কোর্সের আরেকটি পরীক্ষা আছে — অন্য সময় বেছে নিন।", clash_id: clash.id },
      { status: 409 },
    );
  }

  // Availability, measured against the real bank. Reported, not assumed.
  const availabilityNeeds: { label: string; available: number; required: number }[] = [];
  if (body.pyqCount > 0) {
    const { data } = await supabase.rpc("jh_pyq_availability", {
      p_course_id: body.courseId,
      p_subject_id: null,
      p_topic_ids: null,
    });
    const row = Array.isArray(data) ? data[0] : data;
    availabilityNeeds.push({
      label: "PYQ (মেটাডেটা প্রস্তুত)",
      available: Number(row?.pyq_ready ?? 0),
      required: body.pyqCount,
    });
  }
  if (body.practiceCount > 0) {
    const { data } = await supabase.rpc("jh_pyq_availability", {
      p_course_id: body.courseId,
      p_subject_id: null,
      p_topic_ids: null,
    });
    const row = Array.isArray(data) ? data[0] : data;
    availabilityNeeds.push({
      label: "প্র্যাকটিস",
      available: Number(row?.practice_pool ?? 0),
      required: body.practiceCount,
    });
  }
  const availability = availabilityReport(availabilityNeeds);
  // A shortage blocks publishing, not drafting: the admin may still be adding
  // questions, but publishing an impossible exam is never allowed.
  if (body.publish && !availability.ok) {
    return NextResponse.json(
      {
        error: `প্রশ্ন যথেষ্ট নেই — ${availability.lines
          .filter((line) => line.missing > 0)
          .map((line) => `${line.label}: ${line.missing}টি কম`)
          .join(", ")}।`,
        availability,
      },
      { status: 422 },
    );
  }

  const kind = body.examKind === "weekly" ? "weekly_special" : body.examKind === "mock" ? "scheduled_mock" : "daily_live";
  const { data: created, error } = await supabase
    .from("exam_schedules")
    .insert({
      course_id: body.courseId,
      kind,
      exam_kind: body.examKind === "weekly" ? "weekly" : "daily",
      title_bn: body.titleBn,
      title_en: body.titleBn,
      starts_at: startsAt,
      ends_at: endsAt,
      result_release_at: resultReleaseAt,
      duration_minutes: body.durationMinutes,
      question_count: body.questionCount,
      total_marks: body.totalMarks,
      positive_marks: body.positiveMarks,
      negative_marks: body.negativeMarks,
      status: "draft",
      source_plan_id: body.source === "routine" ? (body.planId ?? null) : null,
      source_routine_day: body.source === "routine" ? (body.routineDay ?? null) : null,
      sync_status: body.source === "routine" ? "synced" : "not_linked",
      settings: {
        exam_date: body.date,
        source: body.source === "routine" ? "routine_plan" : "independent",
        composition:
          body.pyqCount + body.practiceCount > 0
            ? { items: [], pyq_count: body.pyqCount, practice_count: body.practiceCount }
            : undefined,
        template_id: body.templateId ?? null,
        result_delay_minutes: body.resultDelayMinutes,
      },
      created_by: userId,
    })
    .select("id")
    .single();
  if (error) return dbError(error);

  await supabase.from("audit_logs").insert({
    actor_id: userId,
    action: "exam.create",
    entity_type: "exam_schedule",
    entity_id: created.id,
    details: {
      source: body.source,
      plan_id: body.planId ?? null,
      routine_day: body.routineDay ?? null,
      questions: body.questionCount,
      pyq: body.pyqCount,
      practice: body.practiceCount,
      availability_ok: availability.ok,
    },
  });

  return NextResponse.json({ ok: true, id: created.id, availability }, { status: 201 });
}

// ---------------------------------------------------------------------------
// DELETE — only exams nobody has attempted
// ---------------------------------------------------------------------------

export async function DELETE(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "exam.publish");
  if ("error" in guard) return guard.error;
  const { user } = guard;

  let body: { id: string };
  try {
    body = deleteSchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "অবৈধ অনুরোধ।" }, { status: 422 });
  }

  const supabase = adminDb();
  if (!supabase) return NextResponse.json({ error: "সার্ভার কনফিগারেশন নেই।" }, { status: 500 });

  const schedule = await loadOne(supabase, body.id);
  if (!schedule) return NextResponse.json({ error: "পরীক্ষাটি পাওয়া যায়নি।" }, { status: 404 });
  if (await hasSubmittedAttempts(supabase, schedule.id)) {
    return NextResponse.json(
      { error: "এই পরীক্ষায় শিক্ষার্থীর প্রচেষ্টা আছে — মুছলে ইতিহাস হারিয়ে যাবে। বাতিল বা আর্কাইভ করুন।" },
      { status: 409 },
    );
  }

  // Papers cascade from the schedule; exam_questions cascade from the paper.
  const { error } = await supabase.from("exam_schedules").delete().eq("id", schedule.id);
  if (error) return dbError(error);

  await supabase.from("audit_logs").insert({
    actor_id: user.id,
    action: "exam.delete",
    entity_type: "exam_schedule",
    entity_id: schedule.id,
    details: { title: schedule.title_bn, status: schedule.status },
  });

  return NextResponse.json({ ok: true });
}
