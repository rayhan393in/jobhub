import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";
import { requireApiPermission } from "@/lib/api";
import { courseHealth, recommend } from "@/lib/analytics/recommendations";
import type { ExamRow, PlanRow, StudentRow, TopicRow } from "@/lib/analytics/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Performance & Analytics data.
 *
 * Everything below is read from one of five SQL functions, and each of those is
 * a plain aggregate over `exam_attempts`, `student_answers`, `results`,
 * `routines` and `routine_progress`. There is no synthetic fallback anywhere in
 * this file: if a course has no attempts, `students` is an empty array and the
 * UI says so.
 *
 * The service-role client is used because the functions are `security definer`
 * and re-check `analytics.view` themselves — but the route ALSO checks the
 * permission first, so a missing permission produces a clean 403 instead of a
 * database exception.
 */

type Supabase = SupabaseClient;

function adminDb(): Supabase | null {
  try {
    return getAdminClient();
  } catch {
    return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const guard = await requireApiPermission("analytics.view");
  if ("error" in guard) return guard.error;

  const url = new URL(request.url);
  const courseId = url.searchParams.get("courseId");
  const planParam = url.searchParams.get("planId");
  const planId = planParam && UUID.test(planParam) ? planParam : null;

  const supabase = adminDb();
  if (!supabase) return NextResponse.json({ error: "সার্ভার কনফিগারেশন নেই।" }, { status: 500 });
  if (!courseId || !UUID.test(courseId)) {
    return NextResponse.json({
      students: [], topics: [], exams: [], plans: [], recommendations: [], health: null, totals: null,
    });
  }

  const call = async <T>(fn: string, args: Record<string, unknown>): Promise<T[]> => {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return (data ?? []) as unknown as T[];
  };

  try {
    const [students, topics, exams, plans] = await Promise.all([
      call<StudentRow>("jh_student_performance", { p_course_id: courseId, p_plan_id: planId }),
      call<TopicRow>("jh_topic_performance", { p_course_id: courseId, p_plan_id: planId }),
      call<ExamRow>("jh_exam_performance", { p_course_id: courseId }),
      call<PlanRow>("jh_routine_progress", { p_course_id: courseId }),
    ]);

    // PostgREST returns numeric as string in some configurations; normalise once
    // here so neither the charts nor the CSV can print "15.14" as text.
    const numericStudents = students.map((row) => ({
      ...row,
      attempts: Number(row.attempts ?? 0),
      submitted: Number(row.submitted ?? 0),
      avg_score: row.avg_score === null ? null : Number(row.avg_score),
      best_score: row.best_score === null ? null : Number(row.best_score),
      avg_accuracy: row.avg_accuracy === null ? null : Number(row.avg_accuracy),
      routine_completion: Number(row.routine_completion ?? 0),
      routine_days_done: Number(row.routine_days_done ?? 0),
      routine_days_total: Number(row.routine_days_total ?? 0),
      scores: (row.scores ?? []).map(Number),
      worst_score: row.worst_score === null ? null : Number(row.worst_score),
      avg_duration_seconds: row.avg_duration_seconds === null ? null : Number(row.avg_duration_seconds),
      first_attempt_at: row.first_attempt_at,
    }));

    const numericTopics = topics.map((row) => ({
      ...row,
      subject_id: row.subject_id,
      answered: Number(row.answered ?? 0),
      correct: Number(row.correct ?? 0),
      accuracy: Number(row.accuracy ?? 0),
      students: Number(row.students ?? 0),
      routine_days: Number(row.routine_days ?? 0),
      routine_minutes: Number(row.routine_minutes ?? 0),
    }));

    // Explicit fields, not a spread: a spread keeps PostgREST's `readonly`
    // modifiers and the compiler refuses to widen them below.
    const numericExams = exams.map((row) => ({
      schedule_id: row.schedule_id,
      title_bn: row.title_bn,
      status: row.status,
      starts_at: row.starts_at,
      participants: Number(row.participants ?? 0),
      submitted: Number(row.submitted ?? 0),
      avg_score: row.avg_score === null ? null : Number(row.avg_score),
      best_score: row.best_score === null ? null : Number(row.best_score),
      avg_accuracy: row.avg_accuracy === null ? null : Number(row.avg_accuracy),
      pass_rate: row.pass_rate === null ? null : Number(row.pass_rate),
      total_marks: Number(row.total_marks ?? 0),
      question_count: Number(row.question_count ?? 0),
      avg_duration_seconds: row.avg_duration_seconds === null ? null : Number(row.avg_duration_seconds),
      source_plan_id: row.source_plan_id,
      sync_status: row.sync_status,
    }));

    const numericPlans = plans.map((row) => ({
      ...row,
      duration_days: Number(row.duration_days ?? 0),
      total_days: Number(row.total_days ?? 0),
      recorded_days: Number(row.recorded_days ?? 0),
      completed_days: Number(row.completed_days ?? 0),
      completion: row.completion === null ? null : Number(row.completion),
      adoption: row.adoption === null ? null : Number(row.adoption),
      students: Number(row.students ?? 0),
      minutes_spent: Number(row.minutes_spent ?? 0),
      active_students: Number(row.active_students ?? 0),
    }));

    const recommendations = recommend({
      topics: numericTopics,
      exams: numericExams,
      plans: numericPlans,
      students: numericStudents,
    });
    const health = courseHealth({ topics: numericTopics, exams: numericExams, plans: numericPlans });

    // Course-level totals, all sums of measured rows.
    const totalAnswered = numericTopics.reduce((sum, row) => sum + row.answered, 0);
    const totalCorrect = numericTopics.reduce((sum, row) => sum + row.correct, 0);
    const totalSubmitted = numericExams.reduce((sum, row) => sum + row.submitted, 0);
    const totals = {
      students: numericStudents.length,
      attempts: totalSubmitted,
      answered: totalAnswered,
      accuracy: totalAnswered > 0 ? Math.round((totalCorrect / totalAnswered) * 1000) / 10 : null,
      exams: numericExams.length,
      exams_attempted: numericExams.filter((row) => row.participants > 0).length,
      plans: numericPlans.length,
      progress_rows: numericPlans.reduce((sum, row) => sum + row.recorded_days, 0),
    };

    return NextResponse.json(
      {
        courseId,
        planId,
        students: numericStudents,
        topics: numericTopics,
        exams: numericExams,
        plans: numericPlans,
        recommendations,
        health,
        totals,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    console.error("[analytics] query failed:", message);
    if (/permission/i.test(message)) {
      return NextResponse.json({ error: "এই তথ্য দেখার অনুমতি নেই।" }, { status: 403 });
    }
    return NextResponse.json({ error: "অ্যানালিটিক্সের তথ্য পড়া যায়নি।" }, { status: 500 });
  }
}
