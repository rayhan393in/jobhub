import type { Metadata } from "next";
import { getServerClient } from "@/lib/supabase/server";
import { listCourses } from "@/lib/queries";
import { requirePermission } from "@/lib/permissions";
import { can } from "@/lib/permission-matrix";
import { getCurrentUser } from "@/lib/auth";
import { ExamManager } from "./exam-manager";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "লাইভ এক্সাম ম্যানেজার" };

/**
 * Live Exam Manager shell.
 *
 * Same shape as the Routine Manager: the server resolves the course list and a
 * sensible default course (one that actually HAS exams), and the client loads
 * each course's registry from `/api/admin/live-exams`. Keeping per-course data
 * out of the server render is what makes switching course instant and keeps a
 * stale exam from the previous course off the screen.
 */
export default async function LiveExamsPage() {
  await requirePermission("exam.publish");
  const [courses, user] = await Promise.all([listCourses(), getCurrentUser()]);
  const supabase = await getServerClient();

  let initialCourseId = courses[0]?.id ?? "";
  if (supabase) {
    const { data } = await supabase
      .from("exam_schedules")
      .select("course_id")
      .order("starts_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const withExams = (data?.course_id as string | undefined) ?? null;
    if (withExams && courses.some((course) => course.id === withExams)) initialCourseId = withExams;
  }

  return (
    <ExamManager
      courses={courses.map((course) => ({ id: course.id, title_bn: course.title_bn, slug: course.slug }))}
      initialCourseId={initialCourseId}
      canEdit={Boolean(user && can(user.role, "exam.publish"))}
    />
  );
}
