import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";
import { requireApiPermission } from "@/lib/api";
import { courseHealth, recommend } from "@/lib/analytics/recommendations";
import type { ExamRow, PlanRow, StudentRow, TopicRow } from "@/lib/analytics/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * CSV export for the five report types.
 *
 * The export reads the SAME SQL functions the dashboard reads, so a downloaded
 * report can never disagree with the screen it came from. Every cell is the
 * measured value; derived columns (accuracy) are labelled as such in the header.
 * Numbers are written unformatted so a spreadsheet parses them, and the "—"
 * the UI shows for "not measurable" becomes an empty cell here, never a zero.
 */

type ReportType = "students" | "topics" | "exams" | "routine" | "recommendations";
const REPORTS: ReportType[] = ["students", "topics", "exams", "routine", "recommendations"];

type Supabase = SupabaseClient;

function adminDb(): Supabase | null {
  try {
    return getAdminClient();
  } catch {
    return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = Array.isArray(value) ? value.join(" | ") : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function toCsv(header: string[], rows: unknown[][]): string {
  const lines = [header.map(csvCell).join(","), ...rows.map((row) => row.map(csvCell).join(","))];
  // BOM so Excel opens Bengali text as UTF-8 instead of mojibake.
  return `\uFEFF${lines.join("\r\n")}`;
}

export async function GET(request: Request) {
  const guard = await requireApiPermission("analytics.view");
  if ("error" in guard) return guard.error;

  const url = new URL(request.url);
  const courseId = url.searchParams.get("courseId");
  const planParam = url.searchParams.get("planId");
  const planId = planParam && UUID.test(planParam) ? planParam : null;
  const type = (url.searchParams.get("type") ?? "students") as ReportType;

  if (!courseId || !UUID.test(courseId)) {
    return NextResponse.json({ error: "কোর্স নির্বাচন করুন।" }, { status: 422 });
  }
  if (!REPORTS.includes(type)) {
    return NextResponse.json({ error: "অজানা রিপোর্ট ধরন।" }, { status: 422 });
  }

  const supabase = adminDb();
  if (!supabase) return NextResponse.json({ error: "সার্ভার কনফিগারেশন নেই।" }, { status: 500 });

  const call = async <T>(fn: string, args: Record<string, unknown>): Promise<T[]> => {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return (data ?? []) as unknown as T[];
  };

  let csv: string;
  let filename: string;
  try {
    if (type === "students") {
      const rows = await call<StudentRow>("jh_student_performance", { p_course_id: courseId, p_plan_id: planId });
      csv = toCsv(
        ["শিক্ষার্থী", "ইমেইল", "জমা দেওয়া পরীক্ষা", "গড় নম্বর", "সর্বোচ্চ", "সর্বনিম্ন", "গড় নির্ভুলতা (%)", "রুটিন সম্পন্ন দিন", "রুটিন মোট দিন", "সর্বশেষ পরীক্ষা", "নম্বরের ধারা"],
        rows.map((row) => [
          row.full_name, row.email, row.submitted, row.avg_score,
          row.best_score, row.worst_score, row.avg_accuracy,
          row.routine_days_done, row.routine_days_total, row.last_attempt_at,
          row.scores ?? [],
        ]),
      );
      filename = "students.csv";
    } else if (type === "topics") {
      const rows = await call<TopicRow>("jh_topic_performance", { p_course_id: courseId, p_plan_id: planId });
      csv = toCsv(
        ["বিষয়", "টপিক", "উত্তর", "সঠিক", "নির্ভুলতা (%)", "শিক্ষার্থী", "রুটিন দিন", "রুটিন মিনিট"],
        rows.map((row) => [
          row.subject_title, row.topic_title, row.answered, row.correct, row.accuracy, row.students,
          row.routine_days, row.routine_minutes,
        ]),
      );
      filename = "topics.csv";
    } else if (type === "exams") {
      const rows = await call<ExamRow>("jh_exam_performance", { p_course_id: courseId });
      csv = toCsv(
        ["পরীক্ষা", "অবস্থা", "শুরুর সময়", "প্রশ্ন", "মোট নম্বর", "অংশগ্রহণকারী", "জমা", "গড় নম্বর", "সর্বোচ্চ", "গড় নির্ভুলতা (%)", "পাসের হার (%)", "গড় সময় (সেকেন্ড)"],
        rows.map((row) => [
          row.title_bn, row.status, row.starts_at,
          row.question_count, row.total_marks,
          row.participants, row.submitted, row.avg_score, row.best_score, row.avg_accuracy, row.pass_rate,
          row.avg_duration_seconds,
        ]),
      );
      filename = "exams.csv";
    } else if (type === "routine") {
      const rows = await call<PlanRow>("jh_routine_progress", { p_course_id: courseId });
      csv = toCsv(
        ["প্ল্যান", "অবস্থা", "মোট দিন", "নথিভুক্ত দিন", "সম্পন্ন দিন", "সম্পন্নতা (%)", "অনুসরণ (%)", "শিক্ষার্থী", "সক্রিয় শিক্ষার্থী", "মোট মিনিট"],
        rows.map((row) => [
          row.plan_title, row.plan_status, row.total_days,
          row.recorded_days, row.completed_days, row.completion, row.adoption, row.students,
          row.active_students, row.minutes_spent,
        ]),
      );
      filename = "routine-progress.csv";
    } else {
      const [students, topics, exams, plans] = await Promise.all([
        call<StudentRow>("jh_student_performance", { p_course_id: courseId, p_plan_id: planId }),
        call<TopicRow>("jh_topic_performance", { p_course_id: courseId, p_plan_id: planId }),
        call<ExamRow>("jh_exam_performance", { p_course_id: courseId }),
        call<PlanRow>("jh_routine_progress", { p_course_id: courseId }),
      ]);
      const rows = recommend({ topics, exams, plans, students });
      const health = courseHealth({ topics, exams, plans });
      csv = toCsv(
        ["ধরন", "গুরুত্ব", "শিরোনাম", "বিবরণ", "মাপা মান", "থ্রেশহোল্ড", "করণীয়"],
        [
          ["কোর্স স্কোর (মাপা)", "", health.score ?? "", ""],
          ...rows.map((row) => [
            row.rule, row.severity, row.title, row.detail,
            row.measured ? `${row.measured.value}${row.measured.unit}` : "",
            row.threshold ?? "", row.action,
          ]),
        ],
      );
      filename = "recommendations.csv";
    }
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    console.error("[analytics-export] failed:", message);
    return NextResponse.json({ error: "রিপোর্ট তৈরি করা যায়নি।" }, { status: 500 });
  }

  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
