import { NextResponse } from "next/server";
import { z } from "zod";
import { fail, fromDbError, requireApiPermissionSameOrigin } from "@/lib/api";
import { getServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";
import { auditRoutine, dhakaToday, type ExistingExam, type PlanSnapshot, type RoutineDay } from "@/lib/exams/routine-audit";
import { todayFocus, type FocusBlock, type TopicAccuracy } from "@/lib/exams/today-focus";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Routine → exam depth: what the routine implies, and what today asks for.
 *
 * Three verbs, one route, because they all read the same three tables and the
 * dashboard shows them together:
 *
 *   GET  ?planId=   → the audit (missing days, stale exams) + today's focus
 *   POST { action: "refill" }   → create the exams the routine is missing
 *   POST { action: "lifecycle" } → close the exams whose window has passed
 *
 * The decisions themselves live in `@/lib/exams/routine-audit` (pure, tested);
 * this route only feeds it real rows and hands the outcome to the database
 * functions that were written for exactly these two verbs.
 */

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("refill"),
    planId: z.string().uuid(),
    /** One batch per call — a 90-day refill must not be one HTTP request. */
    limit: z.number().int().min(1).max(40).default(15),
  }),
  z.object({
    action: z.literal("lifecycle"),
    courseId: z.string().uuid().optional(),
  }),
]);

type PlanRow = { id: string; title_bn: string; status: PlanSnapshot["status"]; start_date: string | null; end_date: string | null };

export async function GET(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "exam.publish");
  if ("error" in guard) return guard.error;

  const url = new URL(request.url);
  const planId = url.searchParams.get("planId");
  const courseId = url.searchParams.get("courseId");
  if (!planId && !courseId) return fail("planId অথবা courseId দরকার।", 422);

  const supabase = await getServerClient();
  if (!supabase) return fail("Supabase কনফিগার করা নেই।", 503);

  // 1. Which plan are we auditing? A plan id wins; otherwise the newest
  //    published plan for the course, because that is the live schedule.
  let plan: PlanRow | null = null;
  if (planId) {
    const { data } = await supabase
      .from("routine_plans")
      .select("id, title_bn, status, start_date, end_date")
      .eq("id", planId)
      .maybeSingle();
    plan = (data as PlanRow | null) ?? null;
  } else if (courseId) {
    const { data } = await supabase
      .from("routine_plans")
      .select("id, title_bn, status, start_date, end_date")
      .eq("course_id", courseId)
      .eq("status", "published")
      .order("start_date", { ascending: false })
      .limit(1)
      .maybeSingle();
    plan = (data as PlanRow | null) ?? null;
  }

  if (!plan) {
    return NextResponse.json({ plan: null, audit: null, focus: [], coverage: null });
  }

  // 2. The routine's days — one row per date, with its sessions and slots.
  const { data: routineRows } = await supabase
    .from("routines")
    .select("routine_date, slot_label, status")
    .eq("plan_id", plan.id)
    .eq("status", "published");

  const dayMap = new Map<string, { sessions: number; slots: string[] }>();
  for (const row of routineRows ?? []) {
    const date = row.routine_date as string;
    const entry = dayMap.get(date) ?? { sessions: 0, slots: [] };
    entry.sessions += 1;
    if (row.slot_label) entry.slots.push(row.slot_label as string);
    dayMap.set(date, entry);
  }
  const days: RoutineDay[] = [...dayMap.entries()].map(([date, entry]) => ({
    date,
    sessions: entry.sessions,
    slots: [...new Set(entry.slots)].sort(),
  }));

  // 3. The exams tied to this plan.
  const { data: examRows } = await supabase
    .from("exam_schedules")
    .select("id, source_routine_day, status, starts_at, ends_at, result_release_at")
    .eq("source_plan_id", plan.id);

  const examIds = (examRows ?? []).map((row) => row.id as string);
  const attempted = new Set<string>();
  if (examIds.length > 0) {
    const { data: attemptRows } = await supabase
      .from("exam_attempts")
      .select("schedule_id")
      .in("schedule_id", examIds)
      .in("status", ["submitted", "expired"]);
    for (const row of attemptRows ?? []) attempted.add(row.schedule_id as string);
  }

  const exams: ExistingExam[] = (examRows ?? []).map((row) => ({
    id: row.id as string,
    routine_date: (row.source_routine_day as string | null) ?? null,
    status: row.status as ExistingExam["status"],
    starts_at: row.starts_at as string,
    ends_at: row.ends_at as string,
    result_release_at: (row.result_release_at as string | null) ?? (row.ends_at as string),
    has_submitted_attempts: attempted.has(row.id as string),
  }));

  const audit = auditRoutine(plan as PlanSnapshot, days, exams, { now: new Date() });

  // 4. Today's focus: the routine blocks for today, joined to real accuracy.
  const today = dhakaToday();
  const focus = await buildFocus(supabase, plan.id, today);

  // 5. How much of the plan is actually covered, for a progress line.
  const covered = days.filter((day) => {
    const exam = exams.find((row) => row.routine_date === day.date && row.status !== "cancelled");
    return Boolean(exam);
  }).length;

  return NextResponse.json(
    {
      plan: { id: plan.id, title_bn: plan.title_bn, status: plan.status, start_date: plan.start_date, end_date: plan.end_date },
      audit,
      focus,
      coverage: { days: days.length, covered, missing: Math.max(days.length - covered, 0) },
      today,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "exam.publish");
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

  if (parsed.data.action === "lifecycle") {
    const { data, error } = await supabase.rpc("jh_close_finished_exams", {
      p_course_id: parsed.data.courseId ?? null,
    });
    if (error) return fromDbError(error);
    const row = (Array.isArray(data) ? data[0] : data) as { completed?: number; cancelled?: number } | null;
    await writeAudit(supabase, {
      action: "exam_automation.lifecycle",
      entityType: "exam_schedules",
      entityId: parsed.data.courseId ?? null,
      details: { completed: row?.completed ?? 0, cancelled: row?.cancelled ?? 0 },
    });
    return NextResponse.json({ completed: row?.completed ?? 0, cancelled: row?.cancelled ?? 0 });
  }

  const { data, error } = await supabase.rpc("jh_refill_plan_exams", {
    p_plan_id: parsed.data.planId,
    p_limit: parsed.data.limit,
  });
  if (error) return fromDbError(error);

  const row = (Array.isArray(data) ? data[0] : data) as {
    created?: number;
    skipped_no_questions?: number;
    still_missing?: number;
  } | null;

  await writeAudit(supabase, {
    action: "exam_automation.refill",
    entityType: "routine_plan",
    entityId: parsed.data.planId,
    details: {
      created: row?.created ?? 0,
      skipped: row?.skipped_no_questions ?? 0,
      still_missing: row?.still_missing ?? 0,
      limit: parsed.data.limit,
    },
  });

  return NextResponse.json({
    created: row?.created ?? 0,
    skipped: row?.skipped_no_questions ?? 0,
    still_missing: row?.still_missing ?? 0,
  });
}

/**
 * Today's blocks, joined to real per-topic accuracy.
 *
 * Two queries, not a join: the accuracy lives in `exam_attempt_answers`, and a
 * PostgREST embed across attempts → questions → topics would return thousands
 * of rows to average in the browser. The aggregation belongs in SQL, but the
 * *policy* (what counts as "weak") belongs in `@/lib/exams/today-focus`.
 */
async function buildFocus(
  supabase: Awaited<ReturnType<typeof getServerClient>>,
  planId: string,
  today: string,
): Promise<ReturnType<typeof todayFocus>> {
  if (!supabase) return [];
  const { data: blocks } = await supabase
    .from("routines")
    .select("slot_label, subject_id, topic_id, topic_ids, minutes, subjects!inner(title_bn)")
    .eq("plan_id", planId)
    .eq("status", "published")
    .eq("routine_date", today)
    .order("slot_label");

  if (!blocks || blocks.length === 0) return [];

  const topicIds = new Set<string>();
  const blocksOut: FocusBlock[] = blocks.map((row) => {
    const ids = ((row.topic_ids as string[] | null) ?? []).filter(Boolean);
    if (row.topic_id) ids.push(row.topic_id as string);
    ids.forEach((id) => topicIds.add(id));
    const subject = row.subjects as unknown as { title_bn: string } | null;
    return {
      slot: (row.slot_label as string | null) ?? "—",
      subject_id: (row.subject_id as string | null) ?? null,
      subject_label: subject?.title_bn ?? "",
      topic_ids: [...new Set(ids)],
      topic_labels: [],
      minutes: Number(row.minutes ?? 0),
    };
  });

  if (topicIds.size === 0) return todayFocus(blocksOut, []);

  const topicList = [...topicIds];
  const [{ data: topicRows }, accuracy] = await Promise.all([
    supabase.from("topics").select("id, title_bn").in("id", topicList),
    loadTopicAccuracy(supabase, topicList),
  ]);

  const labelById = new Map((topicRows ?? []).map((row) => [row.id as string, row.title_bn as string]));
  for (const block of blocksOut) {
    block.topic_labels = block.topic_ids.map((id) => labelById.get(id) ?? "");
  }
  return todayFocus(blocksOut, accuracy);
}

/**
 * Per-topic attempted/correct, read through the student's own session so RLS
 * applies. Only aggregate counts leave this function — no student is named.
 */
async function loadTopicAccuracy(
  supabase: NonNullable<Awaited<ReturnType<typeof getServerClient>>>,
  topicIds: string[],
): Promise<TopicAccuracy[]> {
  const { data } = await supabase
    .from("exam_attempt_answers")
    .select("is_correct, questions!inner(topic_id)")
    .in("questions.topic_id", topicIds)
    .limit(20000);

  const tally = new Map<string, { attempted: number; correct: number }>();
  for (const row of data ?? []) {
    const questions = row.questions as unknown as { topic_id: string | null } | null;
    const topicId = questions?.topic_id;
    if (!topicId) continue;
    const entry = tally.get(topicId) ?? { attempted: 0, correct: 0 };
    entry.attempted += 1;
    if (row.is_correct) entry.correct += 1;
    tally.set(topicId, entry);
  }

  return [...tally.entries()].map(([topic_id, value]) => ({
    topic_id,
    topic_label: "",
    attempted: value.attempted,
    correct: value.correct,
    accuracy: value.attempted > 0 ? value.correct / value.attempted : 0,
  }));
}
