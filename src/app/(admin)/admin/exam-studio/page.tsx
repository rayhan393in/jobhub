import type { Metadata } from "next";
import { Sparkles, Wand2 } from "lucide-react";
import { AdminPageHeader } from "@/components/admin/admin-ui";
import { getServerClient } from "@/lib/supabase/server";
import { listCourses } from "@/lib/queries";
import { requirePermission } from "@/lib/permissions";
import { can } from "@/lib/permission-matrix";
import { getCurrentUser } from "@/lib/auth";
import { ExamStudio } from "@/components/admin/exam-studio/exam-studio";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "এক্সাম স্টুডিও" };

/**
 * Exam Studio shell — the dual-mode creator.
 *
 * The server resolves the course list and a sensible default course (one that
 * actually has questions, so the first screen is not empty), then the client
 * loads the taxonomy and pool counts. Nothing about a course is baked into the
 * HTML, so switching course cannot show the previous course's numbers.
 */
export default async function ExamStudioPage() {
  await requirePermission("exam.publish");
  const [courses, user] = await Promise.all([listCourses(), getCurrentUser()]);
  const supabase = await getServerClient();

  let initialCourseId = courses[0]?.id ?? "";
  if (supabase && courses.length > 1) {
    // Pick the course with the most questions rather than the first one: an
    // empty bank is a dead end for a generation screen, and the admin should
    // land on a course where the button actually does something.
    const { data } = await supabase
      .from("questions")
      .select("course_id")
      .in("status", ["approved", "pending_review", "draft"])
      .limit(2000);
    const tally = new Map<string, number>();
    for (const row of data ?? []) {
      const id = row.course_id as string;
      tally.set(id, (tally.get(id) ?? 0) + 1);
    }
    const best = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best && courses.some((course) => course.id === best[0])) initialCourseId = best[0];
  }

  // Dhaka is a fixed +06:00 offset; the studio's default date must be the
  // admin's local "today", not UTC's.
  const today = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);

  return (
    <div className="mx-auto w-full max-w-[1500px]">
      <AdminPageHeader
        eyebrow="দ্বৈত-মোড জেনারেটর"
        title="এক্সাম স্টুডিও"
        description="রুটিন-ভিত্তিক স্বয়ংক্রিয় জেনারেশন অথবা ১–১০ বিষয়ের ম্যানুয়াল ক্রিয়েটর — দুই মোডেই প্রশ্নব্যাংকে প্রশ্ন থাকলে কাগজ তৈরি হবে। অনুপাত ও সংখ্যা লক্ষ্য, বাধা নয়; ঘাটতি ব্যাকফিল হবে।"
        action={
          <div className="flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--brand-soft)] px-2.5 py-1 text-[0.625rem] font-semibold text-[var(--brand)]">
              <Sparkles className="size-3" aria-hidden /> রুটিন
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-muted)] px-2.5 py-1 text-[0.625rem] font-semibold text-[var(--text-muted)]">
              <Wand2 className="size-3" aria-hidden /> ম্যানুয়াল
            </span>
          </div>
        }
      />
      <ExamStudio
        courses={courses.map((course) => ({ id: course.id, title_bn: course.title_bn, slug: course.slug }))}
        initialCourseId={initialCourseId}
        canEdit={Boolean(user && can(user.role, "exam.publish"))}
        today={today}
      />
    </div>
  );
}
