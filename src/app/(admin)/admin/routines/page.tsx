import type { Metadata } from "next";
import { CalendarDays, Info } from "lucide-react";
import { getServerClient } from "@/lib/supabase/server";
import { listCourses } from "@/lib/queries";
import { requirePermission } from "@/lib/permissions";
import { dhakaDateKey } from "@/lib/format";
import { RoutinePlanner } from "./routine-planner";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "রুটিন ম্যানেজার" };

/**
 * Routine Manager.
 *
 * The page is a thin server shell: it resolves the course list and the default
 * course, then hands everything else to the client planner, which loads each
 * course's plans and sessions from `/api/admin/routine-plans`. Keeping the
 * per-plan data out of the server render is what makes switching course cheap —
 * and it means the admin never sees a stale plan from the previous course.
 */
export default async function RoutinesAdminPage() {
  await requirePermission("routine.manage");
  const today = dhakaDateKey();
  const supabase = await getServerClient();
  const courses = await listCourses();

  // Default to a course that actually HAS a routine, so the page opens on real
  // data instead of an empty list the admin has to dig out of a dropdown.
  let initialCourseId = courses[0]?.id ?? "";
  if (supabase) {
    const { data } = await supabase
      .from("routines")
      .select("course_id")
      .order("routine_date", { ascending: false })
      .limit(1)
      .maybeSingle();
    const withRoutine = (data?.course_id as string | undefined) ?? null;
    if (withRoutine && courses.some((course) => course.id === withRoutine)) {
      initialCourseId = withRoutine;
    }
  }

  return (
    <div className="w-full">
      <RoutinePlanner
        courses={courses.map((course) => ({ id: course.id, title_bn: course.title_bn }))}
        initialCourseId={initialCourseId}
      />

      <div className="mx-auto mt-4 flex w-full max-w-[1400px] items-start gap-1.5 text-[0.625rem] text-[var(--text-subtle)]">
        <Info className="mt-0.5 size-3 shrink-0" aria-hidden />
        <p>
          আজ <span className="font-semibold text-[var(--text-muted)]">{today}</span> (ঢাকা) · রুটিন সংরক্ষণ করা
          মানে পরীক্ষা প্রকাশ করা নয় — দুটি সম্পূর্ণ আলাদা কাজ। ড্রাফট প্ল্যান শিক্ষার্থীরা দেখে না, এবং সেটি
          ডেটাবেস-স্তরের RLS দিয়েও নিশ্চিত করা।
        </p>
      </div>

      <div className="mx-auto mt-2 flex w-full max-w-[1400px] items-center gap-1.5 text-[0.5625rem] text-[var(--text-subtle)]">
        <CalendarDays className="size-3" aria-hidden />
        পুরনো (প্ল্যানবিহীন) রুটিন নতুন ব্যবস্থায় অপরিবর্তিত থাকে — সেগুলো কোর্সের “সাধারণ রুটিন” হিসেবে চলবে।
      </div>
    </div>
  );
}
