import type { Metadata } from "next";
import { getServerClient } from "@/lib/supabase/server";
import { listCourses } from "@/lib/queries";
import { requirePermission } from "@/lib/permissions";
import { can } from "@/lib/permission-matrix";
import { getCurrentUser } from "@/lib/auth";
import { AutomationDashboard } from "./automation-dashboard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "এক্সাম অটোমেশন" };

/**
 * Exam Automation shell.
 *
 * Mirrors the other two modules: the server resolves the course list and a
 * default course that actually has a routine plan, and every course-scoped
 * answer comes from `/api/admin/exam-automation`. Nothing about a course is
 * baked into the HTML, so switching course cannot show the previous course's
 * rules or history.
 */
export default async function ExamAutomationPage() {
  await requirePermission("exam.publish");
  const [courses, user] = await Promise.all([listCourses(), getCurrentUser()]);
  const supabase = await getServerClient();

  let initialCourseId = courses[0]?.id ?? "";
  if (supabase) {
    const { data } = await supabase
      .from("routine_plans")
      .select("course_id")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const withPlans = (data?.course_id as string | undefined) ?? null;
    if (withPlans && courses.some((course) => course.id === withPlans)) initialCourseId = withPlans;
  }

  return (
    <AutomationDashboard
      courses={courses.map((course) => ({ id: course.id, title_bn: course.title_bn, slug: course.slug }))}
      initialCourseId={initialCourseId}
      canEdit={Boolean(user && can(user.role, "exam.publish"))}
    />
  );
}
