import { NextResponse } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";
import { getServerClient } from "@/lib/supabase/server";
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
import { writeAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Live Exam Manager registry.
 *
 * Publishing goes through `jh_publish_schedule` (one exam) or
 * `jh_publish_schedules` (a whole routine at once), which build the immutable
 * paper, check the question bank and raise loud shortfall errors. This route
 * deliberately does NOT flip `status` by hand any more: doing that produced
 * "published" exams with no paper, which a student cannot sit. Editing goes
 * through `jh_edit_exam`, which enforces the freeze rules and keeps the
 * replaced paper in `exam_paper_versions`.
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
    // `released` is derived inside displayStatus from result_release_at, which
    // mirrors the student-facing RPCs. Passing status === "completed" as
    // `released` used to mark every finished exam as published immediately,
    // before its release time.
    const display = displayStatus({
      status: row.status,
      starts_at: row.starts_at,
      ends_at: row.ends_at,
      result_release_at: row.result_release_at,
    });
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

const lifecycleSchema = z.object({
  action: z.enum(["publish", "cancel", "complete", "archive", "restore", "reschedule", "duplicate"]),
  id: z.string().uuid(),
  /** Only for reschedule. */
  startsAt: z.string().datetime({ offset: true }).optional(),
  durationMinutes: z.coerce.number().int().min(1).max(240).optional(),
});

/**
 * Publish a batch. The ids are checked against the course in SQL, and the
 * response reports every exam — a batch must never half-succeed silently.
 */
const publishManySchema = z.object({
  action: z.literal("publish_many"),
  courseId: z.string().uuid(),
  ids: z.array(z.string().uuid()).min(1, "কমপক্ষে একটি পরীক্ষা বাছাই করুন।").max(200, "একবারে সর্বোচ্চ ২০০টি পরীক্ষা।"),
});

/**
 * Edit one exam. Only the fields the admin actually changed are sent, so an
 * untouched value can never drift; `totalMarks` is derived server-side from
 * questionCount × positiveMarks and is deliberately not accepted here.
 */
const editSchema = z.object({
  action: z.literal("edit"),
  id: z.string().uuid(),
  titleBn: z.string().trim().min(3).max(160).optional(),
  startsAt: z.string().datetime({ offset: true }).optional(),
  durationMinutes: z.coerce.number().int().min(1).max(240).optional(),
  questionCount: z.coerce.number().int().min(1).max(200).optional(),
  positiveMarks: z.coerce.number().positive().max(10).optional(),
  negativeMarks: z.coerce.number().min(0).max(10).optional(),
  resultDelayMinutes: z.coerce.number().int().min(0).max(10080).optional(),
  pyqCount: z.coerce.number().int().min(0).max(200).optional(),
  practiceCount: z.coerce.number().int().min(0).max(200).optional(),
});

const deleteSchema = z.object({ action: z.literal("delete"), id: z.string().uuid() });

const bodySchema = z.discriminatedUnion("action", [
  createSchema,
  lifecycleSchema,
  publishManySchema,
  editSchema,
  deleteSchema,
]);

async function loadOne(supabase: Supabase, id: string) {
  const { data } = await supabase.from("exam_schedules").select(SELECT).eq("id", id).maybeSingle();
  return (data as unknown as ScheduleRow | null) ?? null;
}

/**
 * A client that can run the publishing/editing functions.
 *
 * Those functions authorize with `jh_has_permission()`, which reads `auth.uid()`
 * — and the privileged key has no `sub` claim. So the user's own cookie-bound
 * client is used when there is a session (the normal case, and the one the
 * functions' own permission check is written for), and the privileged client is
 * only a fallback for a server-to-server call that has already passed
 * `requireApiPermissionSameOrigin`.
 */
async function rpcClient(fallback: Supabase): Promise<Supabase> {
  try {
    return (await getServerClient()) ?? fallback;
  } catch {
    return fallback;
  }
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
  if (body.action === "publish_many") return publishMany(supabase, body.courseId, body.ids);
  if (body.action === "edit") return editOne(supabase, user.id, body);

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
    await writeAudit(supabase, {
      action: "exam.reschedule",
      entityType: "exam_schedule",
      entityId: schedule.id,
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
    await writeAudit(supabase, {
      action: "exam.duplicate",
      entityType: "exam_schedule",
      entityId: data.id,
      details: { from: schedule.id },
    });
    return NextResponse.json({ ok: true, id: data.id }, { status: 201 });
  }

  // Publishing is NOT a status flip: it builds the paper the student will sit,
  // re-checks the question bank, and raises a readable reason when it cannot.
  if (body.action === "publish") return publishOne(supabase, schedule.id, user.id);

  // cancel | complete | archive | restore
  const patch: Record<string, unknown> = {};
  const now = new Date().toISOString();
  switch (body.action) {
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

  await writeAudit(supabase, {
    action: `exam.${body.action}`,
    entityType: "exam_schedule",
    entityId: schedule.id,
    details: { from: schedule.status, to: patch.status },
  });

  return NextResponse.json({ ok: true, status: patch.status });
}

// ---------------------------------------------------------------------------
// Publishing — the paper is built, or nothing happens
// ---------------------------------------------------------------------------

type PublishResult = {
  id: string;
  published: boolean;
  already?: boolean;
  /** A published-but-paperless exam that this call built a paper for. */
  repaired?: boolean;
  error?: string;
  paper_id?: string;
};

/**
 * Publishes one exam through `jh_publish_schedule`.
 *
 * The old code set `status = 'published'` directly, which left the schedule
 * without a paper — the student side opens the attempt against the schedule's
 * paper, so those exams were unanswerable. `jh_publish_one` wraps the RPC and
 * returns a translatable reason instead of throwing.
 */
async function publishOne(supabase: Supabase, id: string, actorId: string): Promise<NextResponse> {
  const rpc = await rpcClient(supabase);
  const { data, error } = await rpc.rpc("jh_publish_one", { p_schedule_id: id });
  if (error) return publishError(error);

  const result = data as PublishResult;
  if (!result?.published) {
    return NextResponse.json({ error: result?.error ?? "প্রকাশ করা যায়নি।" }, { status: 409 });
  }

  await writeAudit(supabase, {
    action: "exam.publish",
    entityType: "exam_schedule",
    entityId: id,
    details: { already: Boolean(result.already), paper_id: result.paper_id ?? null, actor: actorId },
  });

  return NextResponse.json({
    ok: true,
    status: "published",
    already: Boolean(result.already),
    paper_id: result.paper_id ?? null,
  });
}

/**
 * Publishes a batch in one transaction.
 *
 * The UI can select a whole routine, but the request must stay small and the
 * outcome must stay legible: this returns `{ published, failed, already,
 * results }` and the caller shows the failures by name. A failed exam is NOT an
 * HTTP error — 89 of 90 succeeding is a success with one problem to fix, and
 * turning that into a 500 makes the admin re-click everything.
 */
async function publishMany(supabase: Supabase, courseId: string, ids: string[]): Promise<NextResponse> {
  const rpc = await rpcClient(supabase);
  const { data, error } = await rpc.rpc("jh_publish_schedules", {
    p_course_id: courseId,
    p_ids: ids,
  });
  if (error) return publishError(error);

  const summary = data as {
    requested: number;
    published: number;
    failed: number;
    already: number;
    repaired: number;
    results: PublishResult[];
  } | null;
  if (!summary) return NextResponse.json({ error: "প্রকাশ করা যায়নি।" }, { status: 500 });

  await writeAudit(supabase, {
    action: "exam.publish_many",
    entityType: "exam_schedule",
    entityId: courseId,
    details: {
      requested: summary.requested, published: summary.published,
      failed: summary.failed, already: summary.already, repaired: summary.repaired,
    },
  });

  return NextResponse.json({
    ok: summary.failed === 0,
    published: summary.published,
    failed: summary.failed,
    already: summary.already,
    repaired: summary.repaired ?? 0,
    requested: summary.requested,
    results: summary.results ?? [],
  });
}

/** One readable sentence for a publishing failure, in the admin's language. */
function publishError(error: { code?: string; message?: string }) {
  const message = error.message ?? "";
  if (error.code === "42501" || /অনুমতি/.test(message)) {
    return NextResponse.json({ error: "আপনার এই পরীক্ষা প্রকাশের অনুমতি নেই।" }, { status: 403 });
  }
  if (/Insufficient verified questions|Only \d+ verified/.test(message)) {
    return NextResponse.json(
      { error: "পর্যাপ্ত যাচাইকৃত প্রশ্ন নেই — প্রকাশ সম্ভব নয়। প্রশ্ন অনুমোদন করে আবার চেষ্টা করুন।" },
      { status: 409 },
    );
  }
  if (/not published/.test(message)) {
    return NextResponse.json({ error: "কোর্সটি প্রকাশিত নয় — আগে কোর্স প্রকাশ করুন।" }, { status: 409 });
  }
  if (/এই কোর্সের নয়|সর্বোচ্চ ২০০|কোনো পরীক্ষা/.test(message)) {
    return NextResponse.json({ error: message }, { status: 422 });
  }
  console.error("[live-exams] publish failed:", message);
  return NextResponse.json({ error: "প্রকাশ করা যায়নি — আবার চেষ্টা করুন।" }, { status: 500 });
}

// ---------------------------------------------------------------------------
// Editing — allowed only while the exam is still safe to change
// ---------------------------------------------------------------------------

/**
 * Edits one exam through `jh_edit_exam`.
 *
 * The database decides whether the edit is allowed (`jh_exam_edit_state`) and
 * rebuilds the paper when the configuration changed, keeping the old paper in
 * `exam_paper_versions`. This handler only shapes the request and turns the
 * refusal into a sentence the admin can act on.
 */
async function editOne(
  supabase: Supabase,
  actorId: string,
  body: z.infer<typeof editSchema>,
): Promise<NextResponse> {
  const patch: Record<string, unknown> = {};
  if (body.titleBn !== undefined) patch.titleBn = body.titleBn;
  if (body.startsAt !== undefined) patch.startsAt = body.startsAt;
  if (body.durationMinutes !== undefined) patch.durationMinutes = body.durationMinutes;
  if (body.questionCount !== undefined) patch.questionCount = body.questionCount;
  if (body.positiveMarks !== undefined) patch.positiveMarks = body.positiveMarks;
  if (body.negativeMarks !== undefined) patch.negativeMarks = body.negativeMarks;
  if (body.resultDelayMinutes !== undefined) patch.resultDelayMinutes = body.resultDelayMinutes;
  if (body.pyqCount !== undefined) patch.pyqCount = body.pyqCount;
  if (body.practiceCount !== undefined) patch.practiceCount = body.practiceCount;

  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: "কোনো পরিবর্তন পাওয়া যায়নি।" }, { status: 422 });
  }

  const rpc = await rpcClient(supabase);
  const { data, error } = await rpc.rpc("jh_edit_exam", {
    p_schedule_id: body.id,
    p_actor: actorId,
    p_patch: patch,
  });

  if (error) {
    const message = error.message ?? "";
    if (error.code === "42501") {
      return NextResponse.json({ error: "আপনার পরীক্ষা সম্পাদনার অনুমতি নেই।" }, { status: 403 });
    }
    // The function's own refusals are already admin-facing Bengali sentences.
    if (/শুরু হয়ে গেছে|জমা দেওয়া উত্তর|সম্পাদনা করা যায় না|ভবিষ্যতে হতে হবে|নম্বরের মান|মধ্যে হতে হবে/.test(message)) {
      return NextResponse.json({ error: message }, { status: 409 });
    }
    if (/Insufficient verified questions/.test(message)) {
      return NextResponse.json(
        { error: "নতুন কনফিগের জন্য যথেষ্ট যাচাইকৃত প্রশ্ন নেই — প্রশ্নসংখ্যা কমান বা প্রশ্ন অনুমোদন করুন।" },
        { status: 409 },
      );
    }
    return dbError(error);
  }

  return NextResponse.json({ ok: true, exam: data });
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

  await writeAudit(supabase, {
    action: "exam.create",
    entityType: "exam_schedule",
    entityId: created.id,
    details: { source: body.source, plan_id: body.planId ?? null, routine_day: body.routineDay ?? null, questions: body.questionCount, pyq: body.pyqCount, practice: body.practiceCount, availability_ok: availability.ok, },
  });

  return NextResponse.json({ ok: true, id: created.id, availability }, { status: 201 });
}

// ---------------------------------------------------------------------------
// DELETE — only exams nobody has attempted
// ---------------------------------------------------------------------------

export async function DELETE(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "exam.publish");
  if ("error" in guard) return guard.error;
  // The audit actor comes from the session inside jh_staff_write_audit().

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

  await writeAudit(supabase, {
    action: "exam.delete",
    entityType: "exam_schedule",
    entityId: schedule.id,
    details: { title: schedule.title_bn, status: schedule.status },
  });

  return NextResponse.json({ ok: true });
}
