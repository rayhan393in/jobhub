import { NextResponse } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireApiPermissionSameOrigin, requireApiPermission, fromDbError } from "@/lib/api";
import { writeAudit } from "@/lib/audit";
import { DEFAULT_DIFFICULTY, buildPaper, coverage, planManualPaper, planRoutinePaper, routineRows, taxonomyTree } from "@/lib/exams/dual-mode-service";
import { splitMarks, marksProgress } from "@/lib/exams/dual-mode";
import { getAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Exam Studio API — both generation modes in one file.
 *
 *   GET  ?mode=context   subjects, taxonomy tree (4 levels) and course coverage
 *   GET  ?mode=coverage  approved/pending counts for arbitrary scopes
 *   GET  ?mode=preview   the paper that WOULD be built (mode 1 or 2)
 *   POST                 build + (optionally) publish it
 *
 * The preview and the build run the same planners, so the numbers the admin
 * sees before clicking "generate" are the numbers the paper will actually have.
 * There is no intermediate decision queue: a mode-2 request either has marks
 * that sum to the target (checked here) or it is corrected in the response.
 */

type Supabase = SupabaseClient;

function adminDb(): Supabase | null {
  try {
    return getAdminClient();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const sectionSchema = z.object({
  subjectId: z.string().uuid(),
  count: z.number().int().min(0).max(200),
  topicIds: z.array(z.string().uuid()).max(60).optional(),
  subtopicIds: z.array(z.string().uuid()).max(120).optional(),
  microTopicIds: z.array(z.string().uuid()).max(240).optional(),
});

const difficultySchema = z.object({
  hard: z.number().int().min(0).max(100),
  medium: z.number().int().min(0).max(100),
  easy: z.number().int().min(0).max(100),
});

const previewSchema = z.object({
  mode: z.literal("preview"),
  source: z.enum(["routine", "manual"]),
  courseId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  totalQuestions: z.number().int().min(1).max(200).default(100),
  allowPending: z.boolean().default(true),
  sections: z.array(sectionSchema).max(10).optional(),
  difficulty: difficultySchema.optional(),
});

const buildSchema = z.object({
  mode: z.literal("build"),
  source: z.enum(["routine", "manual"]),
  courseId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  totalQuestions: z.number().int().min(1).max(200).default(100),
  allowPending: z.boolean().default(true),
  sections: z.array(sectionSchema).max(10).optional(),
  difficulty: difficultySchema.optional(),
  durationMinutes: z.number().int().min(5).max(240).default(60),
  negativeMarks: z.number().min(0).max(5).default(0.5),
  /** Marks may differ from question count; builds are 1 mark per question. */
  totalMarks: z.number().min(1).max(200).optional(),
  titleBn: z.string().trim().max(160).optional(),
  titleEn: z.string().trim().max(160).optional(),
  /** routine mode: publish a live exam instead of keeping a draft paper. */
  publish: z.boolean().default(false),
  autoStart: z.boolean().default(true),
  resultDelayMinutes: z.number().int().min(0).max(10080).default(30),
  /** "practice" builds a student-sittable paper with no schedule. */
  saveAs: z.enum(["draft_exam", "published_exam", "practice"]).default("draft_exam"),
});

// ---------------------------------------------------------------------------
// GET
// ---------------------------------------------------------------------------

export async function GET(request: Request) {
  const guard = await requireApiPermission("exam.publish");
  if ("error" in guard) return guard.error;

  const params = new URL(request.url).searchParams;
  const mode = params.get("mode") ?? "context";
  const courseId = params.get("courseId");
  if (!courseId || !/^[0-9a-f-]{36}$/i.test(courseId)) {
    return NextResponse.json({ error: "কোর্স নির্বাচন করুন।" }, { status: 422 });
  }
  const supabase = adminDb();
  if (!supabase) return NextResponse.json({ error: "সার্ভার কনফিগারেশন নেই।" }, { status: 500 });

  try {
    if (mode === "context") {
      const [tree, course] = await Promise.all([taxonomyTree(supabase, courseId), coverage(supabase, { courseId })]);

      // Per-subject approved/pending, so the 10-subject bar can show a count on
      // each pill without ten extra round trips from the browser.
      const subjectCounts = await Promise.all(
        tree.subjects.map(async (subject) => {
          const row = await coverage(supabase, { courseId, subjectId: subject.id });
          return {
            subjectId: subject.id,
            approved: row.approved,
            pending: row.pending,
            draft: row.draft ?? 0,
          };
        }),
      );

      return NextResponse.json(
        {
          subjects: tree.subjects,
          topics: tree.topics,
          subtopics: tree.subtopics,
          microTopics: tree.microTopics,
          subjectCounts,
          course: { approved: course.approved, pending: course.pending, draft: course.draft ?? 0 },
          totalMarks: 100,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (mode === "coverage") {
      const row = await coverage(supabase, {
        courseId,
        subjectId: params.get("subjectId"),
        topicIds: (params.get("topicIds") ?? "").split(",").filter(Boolean),
        subtopicIds: (params.get("subtopicIds") ?? "").split(",").filter(Boolean),
        microTopicIds: (params.get("microTopicIds") ?? "").split(",").filter(Boolean),
      });
      return NextResponse.json(row, { headers: { "Cache-Control": "no-store" } });
    }

    if (mode === "routine") {
      const date = params.get("date") ?? new Date().toISOString().slice(0, 10);
      const rows = await routineRows(supabase, courseId, date);
      return NextResponse.json({ date, rows }, { headers: { "Cache-Control": "no-store" } });
    }

    if (mode === "preview") {
      const parsed = previewSchema.safeParse({
        mode: "preview",
        source: params.get("source") ?? "manual",
        courseId,
        date: params.get("date") ?? undefined,
        totalQuestions: Number(params.get("totalQuestions") ?? 100),
        allowPending: (params.get("allowPending") ?? "true") !== "false",
      });
      if (!parsed.success) {
        return NextResponse.json({ error: "অবৈধ অনুরোধ।" }, { status: 422 });
      }
      return NextResponse.json(
        await buildPreview(supabase, { ...parsed.data, courseId }),
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json({ error: "অজানা মোড।" }, { status: 422 });
  } catch (error) {
    console.error("[exam-studio] GET failed:", error);
    return NextResponse.json({ error: "তথ্য লোড করা যায়নি।" }, { status: 500 });
  }
}

// ---------------------------------------------------------------------------
// POST — preview everything, then build on request
// ---------------------------------------------------------------------------

export async function POST(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "exam.publish");
  if ("error" in guard) return guard.error;
  const { user } = guard;

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "অবৈধ ডেটা।" }, { status: 422 });
  }

  const supabase = adminDb();
  if (!supabase) return NextResponse.json({ error: "সার্ভার কনফিগারেশন নেই।" }, { status: 500 });

  const asPreview = previewSchema.safeParse(raw);
  if (asPreview.success) {
    try {
      return NextResponse.json(await buildPreview(supabase, asPreview.data));
    } catch (error) {
      console.error("[exam-studio] preview failed:", error);
      return NextResponse.json({ error: "প্রিভিউ তৈরি করা যায়নি।" }, { status: 500 });
    }
  }

  const parsed = buildSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      { error: issue ? `${issue.path.join(".")}: ${issue.message}` : "অবৈধ ডেটা।" },
      { status: 422 },
    );
  }
  const data = parsed.data;

  try {
    const sections = await resolveSections(supabase, data);
    if (!sections) {
      return NextResponse.json(
        { error: "কোনো স্কোপ পাওয়া যায়নি — এই দিনে প্রকাশিত রুটিন নেই এবং কোনো বিষয় বাছাই করা হয়নি।" },
        { status: 409 },
      );
    }

    // Best-effort marks check, reported instead of enforced: the builder scales
    // the paper to whatever the bank can supply, so a mismatch is information
    // for the admin, never a refusal to build.
    const marks = marksProgress(sections.map((section) => section.count), data.totalMarks ?? data.totalQuestions);
    if (!marks.valid && data.source === "manual") {
      // Manual mode still needs a coherent request; the UI's progress bar says
      // the same thing. An under/over-sum is corrected rather than rejected.
      const corrected = splitMarks(data.totalMarks ?? data.totalQuestions, sections.length);
      sections.forEach((section, index) => {
        section.count = corrected[index] ?? section.count;
      });
    }

    const titleBn =
      data.titleBn?.trim() ||
      (data.source === "routine"
        ? `স্বয়ংক্রিয় দৈনিক পরীক্ষা · ${data.date ?? new Date().toISOString().slice(0, 10)}`
        : `কাস্টম পরীক্ষা · ${new Date().toISOString().slice(0, 10)}`);

    const result = await buildPaper(supabase, {
      courseId: data.courseId,
      sections,
      allowPending: data.allowPending,
      titleEn: data.titleEn?.trim() || titleBn,
      titleBn,
      durationMinutes: data.durationMinutes,
      totalMarks: data.totalMarks ?? data.totalQuestions,
      negativeMarks: data.negativeMarks,
      createdBy: user.id,
      difficulty: data.difficulty ?? DEFAULT_DIFFICULTY,
      paperType: data.saveAs === "practice" ? "practice" : "scheduled",
      meta: {
        source: data.source,
        exam_date: data.date ?? null,
        requested_total: data.totalQuestions,
        marks_valid: marks.valid,
      },
    });

    // Mode 1 can also create the live schedule in the same action, which is the
    // "one click → preview → live exam" flow; the paper is already frozen.
    let scheduleId: string | null = null;
    if (data.publish && data.saveAs === "published_exam") {
      scheduleId = await createLiveSchedule(supabase, {
        courseId: data.courseId,
        titleBn,
        questionCount: result.achievedTotal,
        durationMinutes: data.durationMinutes,
        negativeMarks: data.negativeMarks,
        date: data.date,
        autoStart: data.autoStart,
        resultDelayMinutes: data.resultDelayMinutes,
        createdBy: user.id,
        paperId: result.paperId,
      }).catch((error: Error) => {
        console.error("[exam-studio] schedule failed:", error.message);
        return null;
      });
    }

    await writeAudit(supabase, {
      action: "exam_studio.build",
      entityType: "exam_papers",
      entityId: result.paperId,
      details: {
        source: data.source,
        course_id: data.courseId,
        requested: result.requestedTotal,
        achieved: result.achievedTotal,
        approved_used: result.approvedUsed,
        pending_used: result.pendingUsed,
        allow_pending: data.allowPending,
        warnings: result.warnings.map((warning) => warning.code),
      },
    });

    return NextResponse.json(
      {
        paperId: result.paperId,
        scheduleId,
        requestedTotal: result.requestedTotal,
        achievedTotal: result.achievedTotal,
        approvedUsed: result.approvedUsed,
        pendingUsed: result.pendingUsed,
        sections: result.sections,
        warnings: result.warnings,
        difficulty: result.difficulty,
        marks: { requested: data.totalMarks ?? data.totalQuestions, valid: marks.valid },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/প্রশ্নব্যাংক খালি|no questions/i.test(message)) {
      return NextResponse.json(
        { error: "এই কোর্সে কোনো ব্যবহারযোগ্য প্রশ্ন নেই — প্রশ্ন ইমপোর্ট বা অনুমোদন করুন।" },
        { status: 409 },
      );
    }
    return fromDbError(error);
  }
}

// ---------------------------------------------------------------------------
// Shared planning
// ---------------------------------------------------------------------------

async function resolveSections(
  supabase: Supabase,
  input: { source: "routine" | "manual"; courseId: string; date?: string; sections?: Array<z.infer<typeof sectionSchema>>; totalQuestions: number },
): Promise<Array<{ subjectId: string; count: number; topicIds?: string[]; subtopicIds?: string[]; microTopicIds?: string[] }> | null> {
  if (input.source === "manual") {
    const sections = (input.sections ?? []).filter((section) => section.count > 0);
    return sections.length > 0 ? sections : null;
  }

  const date = input.date ?? new Date().toISOString().slice(0, 10);
  const plan = await planRoutinePaper(supabase, {
    courseId: input.courseId,
    targetDate: date,
    totalQuestions: input.totalQuestions,
    allowPending: true,
  });
  const sections = plan.sections
    .filter((section) => section.planned > 0)
    .map((section) => {
      const scope = plan.scopes.find((entry) => entry.subjectId === section.subjectId);
      return {
        subjectId: section.subjectId,
        count: section.planned,
        topicIds: scope?.topicIds,
      };
    });
  return sections.length > 0 ? sections : null;
}

async function buildPreview(
  supabase: Supabase,
  input: {
    source: "routine" | "manual";
    courseId: string;
    date?: string;
    totalQuestions: number;
    allowPending: boolean;
    sections?: Array<z.infer<typeof sectionSchema>>;
    difficulty?: { hard: number; medium: number; easy: number };
  },
) {
  if (input.source === "routine") {
    const date = input.date ?? new Date().toISOString().slice(0, 10);
    const plan = await planRoutinePaper(supabase, {
      courseId: input.courseId,
      targetDate: date,
      totalQuestions: input.totalQuestions,
      allowPending: input.allowPending,
      difficulty: input.difficulty,
    });
    return {
      source: "routine" as const,
      date,
      health: plan.health,
      requestedTotal: plan.requestedTotal,
      plannedTotal: plan.plannedTotal,
      complete: plan.complete,
      usesPending: plan.usesPending,
      warnings: plan.warnings,
      ratios: plan.ratios,
      sections: plan.sections.map((section) => ({
        ...section,
        subjectTitle: plan.subjects.find((subject) => subject.id === section.subjectId)?.title_bn ?? "বিষয়",
        scope: plan.scopes.find((scope) => scope.subjectId === section.subjectId) ?? null,
      })),
      routineDays: plan.routines.length,
    };
  }

  const sections = (input.sections ?? []).filter((section) => section.count > 0);
  if (sections.length === 0) {
    return {
      source: "manual" as const,
      health: "empty" as const,
      requestedTotal: input.totalQuestions,
      plannedTotal: 0,
      complete: false,
      usesPending: false,
      warnings: [{ code: "no_pool", message: "প্রথমে বিষয় বাছাই করুন।" }],
      sections: [],
      marks: marksProgress([], input.totalQuestions),
    };
  }

  const plan = await planManualPaper(supabase, {
    courseId: input.courseId,
    sections: sections.map((section) => ({
      subjectId: section.subjectId,
      count: section.count,
      topicIds: section.topicIds,
      subtopicIds: section.subtopicIds,
      microTopicIds: section.microTopicIds,
    })),
    totalMarks: input.totalQuestions,
    allowPending: input.allowPending,
  });

  const { subjects } = await taxonomyTree(supabase, input.courseId);
  return {
    source: "manual" as const,
    health: plan.health,
    requestedTotal: plan.requestedTotal,
    plannedTotal: plan.plannedTotal,
    complete: plan.complete,
    usesPending: plan.usesPending,
    warnings: plan.warnings,
    marks: marksProgress(sections.map((section) => section.count), input.totalQuestions),
    sections: plan.sections.map((section, index) => ({
      ...section,
      subjectTitle: subjects.find((subject) => subject.id === section.subjectId)?.title_bn ?? "বিষয়",
      pool: plan.pools[index] ?? null,
    })),
  };
}

/**
 * Creates (and publishes) the schedule row a routine paper hangs off.
 *
 * `jh_guard_exam_freeze` allows a published exam's *paper* to be attached but
 * never its configuration to change, so this inserts the final configuration in
 * one statement and then links the already-built paper — never the reverse.
 */
async function createLiveSchedule(
  supabase: Supabase,
  input: {
    courseId: string;
    titleBn: string;
    questionCount: number;
    durationMinutes: number;
    negativeMarks: number;
    date?: string;
    autoStart: boolean;
    resultDelayMinutes: number;
    createdBy: string;
    paperId: string;
  },
): Promise<string> {
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  const startsAt = new Date(`${date}T21:00:00+06:00`);
  const endsAt = new Date(startsAt.getTime() + input.durationMinutes * 60_000);
  const releaseAt = new Date(endsAt.getTime() + input.resultDelayMinutes * 60_000);

  const { data: existing } = await supabase
    .from("exam_schedules")
    .select("id, status")
    .eq("course_id", input.courseId)
    .eq("exam_kind", "daily")
    .eq("settings->>exam_date", date)
    .in("status", ["draft"])
    .maybeSingle();

  const payload = {
    course_id: input.courseId,
    kind: "daily_live" as const,
    exam_kind: "daily",
    title_en: input.titleBn,
    title_bn: input.titleBn,
    starts_at: startsAt.toISOString(),
    ends_at: endsAt.toISOString(),
    result_release_at: releaseAt.toISOString(),
    duration_minutes: input.durationMinutes,
    question_count: input.questionCount,
    total_marks: input.questionCount,
    positive_marks: 1,
    negative_marks: input.negativeMarks,
    status: "published" as const,
    auto_start: input.autoStart,
    published_by: input.createdBy,
    published_at: new Date().toISOString(),
    created_by: input.createdBy,
    settings: { exam_date: date, source: "exam_studio_routine", paper_id: input.paperId },
  };

  const { data, error } = existing
    ? await supabase.from("exam_schedules").update(payload).eq("id", existing.id).select("id").single()
    : await supabase.from("exam_schedules").insert(payload).select("id").single();
  if (error) throw new Error(error.message);

  const scheduleId = data.id as string;
  await supabase.from("exam_papers").update({ schedule_id: scheduleId }).eq("id", input.paperId);
  return scheduleId;
}
