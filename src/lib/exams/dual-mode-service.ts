import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import {
  distributeAcrossScopes,
  marksProgress,
  planPaper,
  rebalanceForDeficit,
  resolveRatios,
  routineScopes,
  type PaperPlan,
  type QuestionPools,
  type SectionRequest,
} from "./dual-mode";

/**
 * The exam generation service. One module, two modes, one paper builder.
 *
 * Everything that touches the database lives here so the API routes stay thin
 * and the studio cannot drift from the preview: {preview} and {build} call the
 * same planners, and {build} hands the result to the same SQL function the
 * preview described.
 */

export type Supabase = SupabaseClient;

/** Question statuses a paper may draw on. */
export type StatusPolicy = { allowPending: boolean };

export type CourseSubject = { id: string; title_bn: string; title_en: string; sort_order: number };

export type DifficultyWeights = { hard: number; medium: number; easy: number };

export const DEFAULT_DIFFICULTY: DifficultyWeights = { hard: 30, easy: 30, medium: 40 };

// ---------------------------------------------------------------------------
// Pools
// ---------------------------------------------------------------------------

export type Coverage = { approved: number; pending: number; draft?: number; total?: number };

/**
 * Coverage for one scope, straight from `jh_question_coverage`.
 *
 * Returns zeroed counts (rather than throwing) when the RPC is missing, so a
 * database that has not been migrated yet degrades to "no questions" instead of
 * taking the page down. The service-role client is required because the studio
 * runs migration-independent stats for all subjects at once.
 */
export async function coverage(
  supabase: Supabase,
  input: {
    courseId: string;
    subjectId?: string | null;
    topicIds?: string[] | null;
    subtopicIds?: string[] | null;
    microTopicIds?: string[] | null;
  },
): Promise<Coverage> {
  const { data, error } = await supabase.rpc("jh_question_coverage", {
    p_course_id: input.courseId,
    p_subject_id: input.subjectId ?? null,
    p_topic_ids: input.topicIds?.length ? input.topicIds : null,
    p_subtopic_ids: input.subtopicIds?.length ? input.subtopicIds : null,
    p_micro_topic_ids: input.microTopicIds?.length ? input.microTopicIds : null,
  });
  if (error) {
    console.error("[dual-mode] coverage failed:", error.message);
    return { approved: 0, pending: 0, draft: 0, total: 0 };
  }
  const row = (data ?? {}) as Record<string, unknown>;
  return {
    approved: Number(row.approved ?? 0),
    pending: Number(row.pending ?? 0),
    draft: Number(row.draft ?? 0),
    total: Number(row.total ?? 0),
  };
}

/** Whole-course coverage, used for the "is there anything at all" verdict. */
export async function courseCoverage(supabase: Supabase, courseId: string): Promise<Coverage> {
  return coverage(supabase, { courseId });
}

// ---------------------------------------------------------------------------
// Taxonomy
// ---------------------------------------------------------------------------

/**
 * The 4-level tree for one course.
 *
 * Subjects and topics and subtopics are read in three batched queries; micro
 * topics only for the subtopics that exist. Approval state is joined in the
 * counts so the drill-down can label every node with what it actually holds —
 * "approved" green, "pending only" yellow — instead of making the admin guess.
 */
export async function taxonomyTree(supabase: Supabase, courseId: string) {
  const { data: subjects, error: subjectsError } = await supabase
    .from("subjects")
    .select("id, title_bn, title_en, sort_order")
    .eq("course_id", courseId)
    .eq("is_active", true)
    .order("sort_order");
  if (subjectsError) {
    console.error("[dual-mode] subjects failed:", subjectsError.message);
    return { subjects: [], topics: [], subtopics: [], microTopics: [] };
  }
  const subjectIds = (subjects ?? []).map((row) => row.id as string);
  if (subjectIds.length === 0) return { subjects: [], topics: [], subtopics: [], microTopics: [] };

  const { data: topics, error: topicsError } = await supabase
    .from("topics")
    .select("id, subject_id, title_bn, title_en, sort_order")
    .in("subject_id", subjectIds)
    .eq("is_active", true)
    .order("sort_order");
  if (topicsError) console.error("[dual-mode] topics failed:", topicsError.message);
  const topicIds = (topics ?? []).map((row) => row.id as string);

  const { data: subtopics, error: subtopicsError } = topicIds.length
    ? await supabase
        .from("subtopics")
        .select("id, topic_id, title_bn, title_en, sort_order")
        .in("topic_id", topicIds)
        .eq("is_active", true)
        .order("sort_order")
    : { data: [], error: null } as { data: unknown[]; error: null };
  if (subtopicsError) console.error("[dual-mode] subtopics failed:", subtopicsError.message);
  const subtopicIds = ((subtopics ?? []) as Array<Record<string, unknown>>).map((row) => row.id as string);

  const { data: microTopics, error: microError } = subtopicIds.length
    ? await supabase
        .from("micro_topics")
        .select("id, subtopic_id, title_bn, title_en, sort_order")
        .in("subtopic_id", subtopicIds)
        .eq("is_active", true)
        .order("sort_order")
    : { data: [], error: null } as { data: unknown[]; error: null };
  if (microError) console.error("[dual-mode] micro topics failed:", microError.message);

  return {
    subjects: (subjects ?? []) as CourseSubject[],
    topics: (topics ?? []) as Array<{ id: string; subject_id: string; title_bn: string; title_en: string; sort_order: number }>,
    subtopics: ((subtopics ?? []) as Array<Record<string, unknown>>).map((row) => ({
      id: row.id as string,
      topic_id: row.topic_id as string,
      title_bn: row.title_bn as string,
      title_en: (row.title_en as string) ?? "",
      sort_order: Number(row.sort_order ?? 0),
    })),
    microTopics: ((microTopics ?? []) as Array<Record<string, unknown>>).map((row) => ({
      id: row.id as string,
      subtopic_id: row.subtopic_id as string,
      title_bn: row.title_bn as string,
      title_en: (row.title_en as string) ?? "",
      sort_order: Number(row.sort_order ?? 0),
    })),
  };
}

// ---------------------------------------------------------------------------
// Mode 2: manual sections
// ---------------------------------------------------------------------------

export type ManualSection = {
  subjectId: string;
  count: number;
  topicIds?: string[];
  subtopicIds?: string[];
  microTopicIds?: string[];
};

/**
 * Pools for every manual section.
 *
 * Each section needs three numbers (scope, subject, course) and they are read
 * with four RPC calls per section at most. For a 10-subject paper that is still
 * a single-digit number of round trips, and the course totals are computed once.
 */
export async function manualPools(
  supabase: Supabase,
  courseId: string,
  sections: ManualSection[],
): Promise<{ pools: QuestionPools[]; course: Coverage }> {
  const course = await courseCoverage(supabase, courseId);

  const pools = await Promise.all(
    sections.map(async (section) => {
      const [scoped, subject] = await Promise.all([
        coverage(supabase, {
          courseId,
          subjectId: section.subjectId,
          topicIds: section.topicIds,
          subtopicIds: section.subtopicIds,
          microTopicIds: section.microTopicIds,
        }),
        section.topicIds?.length || section.subtopicIds?.length || section.microTopicIds?.length
          ? coverage(supabase, { courseId, subjectId: section.subjectId })
          : Promise.resolve(null),
      ]);
      const subjectCoverage = subject ?? scoped;
      return {
        approved: scoped.approved,
        pending: scoped.pending,
        subjectApproved: subjectCoverage.approved,
        subjectPending: subjectCoverage.pending,
        courseApproved: course.approved,
        coursePending: course.pending,
      } satisfies QuestionPools;
    }),
  );

  return { pools, course };
}

/**
 * The full mode-2 plan, including the marks split.
 *
 * Marks are converted to question counts 1:1 (one question = one mark) because
 * that is what every published paper in this system does; `totalMarks` is kept
 * alongside so the UI can show "20 marks = 20 questions" honestly rather than
 * implying a per-question weighting that does not exist.
 */
export async function planManualPaper(
  supabase: Supabase,
  input: {
    courseId: string;
    sections: ManualSection[];
    totalMarks: number;
    allowPending: boolean;
    allowCourseBackfill?: boolean;
  },
): Promise<PaperPlan & { pools: QuestionPools[] }> {
  const marks = marksProgress(
    input.sections.map((section) => section.count),
    input.totalMarks,
  );
  const { pools } = await manualPools(supabase, input.courseId, input.sections);

  const requests: SectionRequest[] = input.sections.map((section) => ({
    subjectId: section.subjectId,
    topicIds: section.topicIds,
    subtopicIds: section.subtopicIds,
    microTopicIds: section.microTopicIds,
    count: section.count,
  }));

  const plan = planPaper({
    sections: requests,
    pools,
    allowPending: input.allowPending,
    allowCourseBackfill: input.allowCourseBackfill,
    requestedTotal: input.totalMarks,
  });

  return { ...plan, pools, marksValid: marks.valid } as PaperPlan & {
    pools: QuestionPools[];
    marksValid: boolean;
  };
}

// ---------------------------------------------------------------------------
// Mode 1: routine-driven
// ---------------------------------------------------------------------------

export type RoutineRow = {
  routine_date: string;
  subject_id: string | null;
  topic_id: string | null;
  topic_ids: string[] | null;
};

/**
 * The published routine for a course up to and including the target date.
 * Reads a bounded window (default 30 days back) because "previously covered"
 * only means anything if it is recent.
 */
export async function routineRows(
  supabase: Supabase,
  courseId: string,
  targetDate: string,
  lookbackDays = 30,
): Promise<RoutineRow[]> {
  const from = new Date(new Date(`${targetDate}T00:00:00Z`).getTime() - lookbackDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const { data, error } = await supabase
    .from("routines")
    .select("routine_date, subject_id, topic_id, topic_ids")
    .eq("course_id", courseId)
    .eq("status", "published")
    .gte("routine_date", from)
    .lte("routine_date", targetDate)
    .order("routine_date", { ascending: false });
  if (error) {
    console.error("[dual-mode] routine rows failed:", error.message);
    return [];
  }
  return (data ?? []) as RoutineRow[];
}

/**
 * Mode-1 plan: today's routine decides the subjects, the deficit is backfilled
 * from earlier days, and every section is measured against the real bank.
 */
export async function planRoutinePaper(
  supabase: Supabase,
  input: {
    courseId: string;
    targetDate: string;
    totalQuestions: number;
    allowPending: boolean;
    difficulty?: DifficultyWeights;
    lookbackDays?: number;
    /** Routine subjects that must be covered even on a day with no rows. */
    fallbackSubjects?: Array<{ id: string; title?: string }>;
  },
): Promise<
  PaperPlan & {
    scopes: ReturnType<typeof routineScopes>;
    subjects: CourseSubject[];
    routines: RoutineRow[];
    ratios: ReturnType<typeof resolveRatios>;
  }
> {
  const [{ subjects }, routines] = await Promise.all([
    taxonomyTree(supabase, input.courseId),
    routineRows(supabase, input.courseId, input.targetDate, input.lookbackDays ?? 30),
  ]);

  const scopes = routineScopes({
    targetDate: input.targetDate,
    days: routines.map((row) => ({
      routineDate: row.routine_date,
      subjectId: row.subject_id,
      topicIds: [...(row.topic_ids ?? []), row.topic_id].filter((id): id is string => Boolean(id)),
    })),
    fallbackSubjects: input.fallbackSubjects,
  });

  // How much each scope can actually give, so the distribution is proportional
  // to the bank rather than to the number of routine rows.
  const scopePools = await Promise.all(
    scopes.map(async (scope) => {
      const [scoped, subject] = await Promise.all([
        coverage(supabase, { courseId: input.courseId, subjectId: scope.subjectId, topicIds: scope.topicIds }),
        coverage(supabase, { courseId: input.courseId, subjectId: scope.subjectId }),
      ]);
      return { scope, scoped, subject };
    }),
  );

  const course = await courseCoverage(supabase, input.courseId);

  const weights = await Promise.all(
    scopePools.map(async ({ scope }) => {
      const today = await Promise.all(
        scope.todayTopicIds.map((topicId) => coverage(supabase, { courseId: input.courseId, subjectId: scope.subjectId, topicIds: [topicId] })),
      );
      const todayApproved = today.reduce((sum, entry) => sum + entry.approved, 0);
      return { subjectId: scope.subjectId, available: todayApproved };
    }),
  );

  // Distribution weight: questions the routine's OWN topics can supply, so a
  // 90-minute main subject with 400 topical questions outweighs a 10-minute
  // side subject with 40. Subjects the routine covered but whose topics hold no
  // approved questions keep the routine's structural weight (the day's row
  // exists = the day expects an exam) instead of being rounded to zero, then
  // the SQL builder backfills them from the same subject.
  const hasToday = new Set(scopes.filter((scope) => scope.todayTopicIds.length > 0).map((scope) => scope.subjectId));
  const distribution = distributeAcrossScopes(
    scopes.map((scope, index) => ({
      subjectId: scope.subjectId,
      available: weights[index].available,
      weight: hasToday.has(scope.subjectId) ? 1 : 0,
    })),
    input.totalQuestions,
  );

  const requests: SectionRequest[] = distribution.map((section) => {
    const index = scopes.findIndex((scope) => scope.subjectId === section.subjectId);
    const scope = scopes[index];
    return {
      subjectId: section.subjectId,
      subjectTitle: subjects.find((subject) => subject.id === section.subjectId)?.title_bn,
      topicIds: scope?.topicIds,
      count: section.count,
    };
  });

  const pools: QuestionPools[] = requests.map((request) => {
    const index = scopes.findIndex((scope) => scope.subjectId === request.subjectId);
    const entry = scopePools[index];
    return {
      approved: entry?.scoped.approved ?? 0,
      pending: entry?.scoped.pending ?? 0,
      subjectApproved: entry?.subject.approved ?? 0,
      subjectPending: entry?.subject.pending ?? 0,
      courseApproved: course.approved,
      coursePending: course.pending,
    } satisfies QuestionPools;
  });

  // If a scope cannot fill its share, try to move the marks to a scope that
  // can before accepting a short paper.
  const capacities = pools.map(
    (pool) =>
      Math.max(pool.courseApproved ?? 0, pool.approved) +
      (input.allowPending ? (pool.coursePending ?? pool.pending) : 0),
  );
  const balanced = rebalanceForDeficit(requests, capacities);

  const plan = planPaper({
    sections: balanced,
    pools,
    allowPending: input.allowPending,
    requestedTotal: input.totalQuestions,
  });

  const ratioTargets = input.difficulty ?? DEFAULT_DIFFICULTY;
  const ratios = resolveRatios(
    plan.plannedTotal,
    [
      { key: "hard", percent: ratioTargets.hard },
      { key: "medium", percent: ratioTargets.medium },
      { key: "easy", percent: ratioTargets.easy },
    ],
    // Difficulty buckets are resolved by the SQL builder; the planner reports
    // the request. `available` is filled with the planned total so the preview
    // does not claim a shortfall it cannot measure without a per-tier count.
    { hard: plan.plannedTotal, medium: plan.plannedTotal, easy: plan.plannedTotal },
  );

  return { ...plan, scopes: scopes as ReturnType<typeof routineScopes>, subjects, routines, ratios };
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

export type BuildResult = {
  paperId: string;
  requestedTotal: number;
  achievedTotal: number;
  approvedUsed: number;
  pendingUsed: number;
  sections: unknown[];
  warnings: Array<{ code: string; message: string; count?: number }>;
  difficulty: { target: Record<string, number>; achieved: Record<string, number> };
};

/**
 * Builds the paper through `jh_build_dual_mode_paper`.
 *
 * The SQL function owns selection (it must, so selection is one transaction);
 * this wrapper owns the contract: it refuses nothing but an empty request, it
 * reports every fallback the database actually took, and it never turns a
 * ratio mismatch into an error.
 */
export async function buildPaper(
  supabase: Supabase,
  input: {
    courseId: string;
    sections: ManualSection[];
    allowPending: boolean;
    titleEn: string;
    titleBn: string;
    durationMinutes: number;
    totalMarks: number;
    negativeMarks: number;
    createdBy: string;
    difficulty?: DifficultyWeights;
    paperType?: "scheduled" | "custom" | "practice";
    scheduleId?: string | null;
    backfill?: boolean;
    meta?: Record<string, unknown>;
  },
): Promise<BuildResult> {
  if (input.sections.length === 0) {
    throw new Error("কমপক্ষে একটি বিষয় নির্বাচন করুন।");
  }
  const { data, error } = await supabase.rpc("jh_build_dual_mode_paper", {
    p_course_id: input.courseId,
    p_sections: input.sections.map((section) => ({
      subject_id: section.subjectId,
      count: section.count,
      topic_ids: section.topicIds?.length ? section.topicIds : undefined,
      subtopic_ids: section.subtopicIds?.length ? section.subtopicIds : undefined,
      micro_topic_ids: section.microTopicIds?.length ? section.microTopicIds : undefined,
    })),
    p_allow_pending: input.allowPending,
    p_title_en: input.titleEn,
    p_title_bn: input.titleBn,
    p_duration_minutes: input.durationMinutes,
    p_total_marks: input.totalMarks,
    p_negative_marks: input.negativeMarks,
    p_created_by: input.createdBy,
    p_difficulty_mix: input.difficulty ?? DEFAULT_DIFFICULTY,
    p_paper_type: input.paperType ?? "custom",
    p_schedule_id: input.scheduleId ?? null,
    p_backfill: input.backfill ?? true,
    p_meta: input.meta ?? {},
  });
  if (error) throw new Error(error.message);
  const row = (data ?? {}) as Record<string, unknown>;
  return {
    paperId: String(row.paper_id ?? ""),
    requestedTotal: Number(row.requested_total ?? 0),
    achievedTotal: Number(row.achieved_total ?? 0),
    approvedUsed: Number(row.approved_used ?? 0),
    pendingUsed: Number(row.pending_used ?? 0),
    sections: (row.sections ?? []) as unknown[],
    warnings: (row.warnings ?? []) as BuildResult["warnings"],
    difficulty: (row.difficulty ?? { target: {}, achieved: {} }) as BuildResult["difficulty"],
  };
}

/** Audit helper shared by both modes; a failed audit is logged, not fatal. */
export async function audit(supabase: Supabase, entry: Parameters<typeof writeAudit>[1]) {
  return writeAudit(supabase, entry);
}

/** The admin client, guarded so a misconfigured deployment fails clearly. */
export function privileged(): Supabase {
  return getAdminClient();
}
