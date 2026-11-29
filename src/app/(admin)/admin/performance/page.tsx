import type { Metadata } from "next";
import { getServerClient } from "@/lib/supabase/server";
import { listCourses } from "@/lib/queries";
import { requirePermission } from "@/lib/permissions";
import { PerformanceDashboard } from "./performance-dashboard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "পারফরম্যান্স ও অ্যানালিটিক্স" };

/**
 * Performance & Analytics shell.
 *
 * Same contract as the other three modules: the server resolves the course
 * list and one sensible default (a course that actually HAS attempts, so the
 * first screen is not an empty state caused by an arbitrary default), and every
 * number is then fetched per course from `/api/admin/performance`.
 */
export default async function PerformancePage() {
  await requirePermission("analytics.view");
  const courses = await listCourses();
  const supabase = await getServerClient();

  let initialCourseId = courses[0]?.id ?? "";
  if (supabase) {
    const { data } = await supabase
      .from("exam_attempts")
      .select("course_id")
      .eq("status", "submitted")
      .order("submitted_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const withAttempts = (data?.course_id as string | undefined) ?? null;
    if (withAttempts && courses.some((course) => course.id === withAttempts)) initialCourseId = withAttempts;
  }

  return (
    <PerformanceDashboard
      courses={courses.map((course) => ({ id: course.id, title_bn: course.title_bn, slug: course.slug }))}
      initialCourseId={initialCourseId}
    />
  );
}
