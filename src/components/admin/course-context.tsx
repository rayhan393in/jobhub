"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * The course/plan selection shared by the four management modules.
 *
 * It lives in the URL (`?course=…&plan=…`) rather than in React state for three
 * reasons that all matter in practice: a refresh keeps the admin where they
 * were, the back button works, and a link pasted into chat opens the same
 * course. It also means the four modules cannot disagree — there is exactly one
 * place the value is stored.
 *
 * Changing the course CLEARS the plan in the same update. Doing it in two
 * effects would briefly render the previous course's plan against the new
 * course's exams, which is the bug this is meant to prevent.
 */

export type CourseOption = { id: string; title_bn: string; slug?: string };

export const COURSE_PARAM = "course";
export const PLAN_PARAM = "plan";

export function useCoursePlan(options: { courses: CourseOption[]; defaultCourseId?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const requestedCourse = searchParams.get(COURSE_PARAM);
  const courseId =
    requestedCourse && options.courses.some((course) => course.id === requestedCourse)
      ? requestedCourse
      : (options.defaultCourseId ?? options.courses[0]?.id ?? "");

  const planId = searchParams.get(PLAN_PARAM);

  const update = React.useCallback(
    (next: { course?: string | null; plan?: string | null }) => {
      const params = new URLSearchParams(searchParams.toString());
      if (next.course !== undefined) {
        if (next.course) params.set(COURSE_PARAM, next.course);
        else params.delete(COURSE_PARAM);
        // A plan belongs to exactly one course, so the plan can never survive a
        // course change.
        params.delete(PLAN_PARAM);
      }
      if (next.plan !== undefined) {
        if (next.plan) params.set(PLAN_PARAM, next.plan);
        else params.delete(PLAN_PARAM);
      }
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const setCourse = React.useCallback((id: string) => update({ course: id }), [update]);
  const setPlan = React.useCallback((id: string | null) => update({ plan: id }), [update]);

  return { courseId, planId, setCourse, setPlan, courses: options.courses };
}

/**
 * Course selector styled like the reference design: a white card with the
 * course title, using a native select for keyboard and mobile behaviour.
 */
export function CourseSelector({
  courses,
  value,
  onChange,
  label = "কোর্স নির্বাচন",
}: {
  courses: CourseOption[];
  value: string;
  onChange: (id: string) => void;
  label?: string;
}) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-[0.8125rem] font-semibold text-[var(--text)] outline-none transition focus:border-[var(--brand)] focus:ring-2 focus:ring-[var(--brand-soft)]"
      >
        {courses.map((course) => (
          <option key={course.id} value={course.id}>
            {course.title_bn}
          </option>
        ))}
      </select>
    </label>
  );
}
