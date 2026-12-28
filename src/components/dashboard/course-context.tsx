import Link from "next/link";
import {
  BarChart3, BookCopy, CalendarDays, FileQuestion, Layers, NotebookPen, Plus,
  Radio, Settings2, History, Target,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { formatNumber } from "@/lib/format";
import type { Course } from "@/lib/types";

/**
 * Course context selector — the mockup's "আমার কোর্সসমূহ" bar.
 * Pure links (server-rendered): ?course=all | ?course=<id>; the default
 * course (profiles.target_course_id) persists the context across logins.
 */
export function CourseContextBar({
  enrolledCourses,
  selectedId,
  defaultId,
}: {
  enrolledCourses: Course[];
  selectedId: string | null; // null = সব কোর্স
  defaultId: string | null;
}) {
  return (
    <section className="jh-card mt-3 rounded-[1.35rem] border-violet-100/90 bg-white/90 p-3 shadow-[0_10px_30px_-25px_rgba(76,29,149,0.42)] backdrop-blur-sm dark:border-violet-400/10 dark:bg-[var(--surface)]/95 sm:p-3.5" aria-label="কোর্স নির্বাচন">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex min-w-[9.5rem] items-center gap-2.5 px-1.5 py-1">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-200">
            <Layers className="size-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="font-bangla text-[0.8125rem] font-extrabold leading-tight text-[var(--text)]">আমার কোর্স</p>
            <p className="mt-0.5 text-[0.625rem] font-semibold text-[var(--text-subtle)]">
              {formatNumber(enrolledCourses.length)}টি নিবন্ধিত কোর্স
            </p>
          </div>
        </div>

        <nav className="flex min-w-0 flex-1 flex-wrap items-center gap-2" aria-label="ড্যাশবোর্ডের কোর্স বেছে নিন">
          <Link
            href="/dashboard?course=all"
            aria-current={selectedId === null ? "page" : undefined}
            className={cn(
              "inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-xl px-3 py-1.5 font-bangla text-[0.75rem] font-bold leading-relaxed transition",
              selectedId === null
                ? "bg-gradient-to-r from-violet-700 to-indigo-600 text-white shadow-[0_7px_16px_-9px_rgba(76,29,149,0.85)]"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:border-violet-300 hover:text-violet-700 dark:hover:text-violet-200",
            )}
          >
            <Layers className="size-3.5 shrink-0" aria-hidden />
            সব কোর্স
          </Link>

          {enrolledCourses.map((course) => {
            const isSelected = selectedId === course.id;
            return (
              <Link
                key={course.id}
                href={`/dashboard?course=${course.id}`}
                aria-current={isSelected ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-xl px-3 py-1.5 font-bangla text-[0.75rem] font-bold leading-relaxed transition",
                  isSelected
                    ? "bg-gradient-to-r from-violet-700 to-indigo-600 text-white shadow-[0_7px_16px_-9px_rgba(76,29,149,0.85)]"
                    : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:border-violet-300 hover:text-violet-700 dark:hover:text-violet-200",
                )}
              >
                {course.id === defaultId ? <Target className="size-3.5 shrink-0" aria-label="লক্ষ্য কোর্স" /> : null}
                <span className="whitespace-normal break-words">{course.title_bn}</span>
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex w-full items-center gap-1.5 sm:w-auto">
          <Link
            href="/my-courses"
            className="inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-xl border border-dashed border-violet-300 bg-violet-50/70 px-3 py-1.5 font-bangla text-[0.75rem] font-bold leading-relaxed text-violet-800 transition hover:border-violet-400 hover:bg-violet-100 dark:border-violet-300/20 dark:bg-violet-500/10 dark:text-violet-200 dark:hover:bg-violet-500/20 sm:flex-none"
          >
            <Plus className="size-3.5 shrink-0" aria-hidden />
            কোর্স যোগ করুন
          </Link>
          <Link
            href="/my-courses"
            aria-label="কোর্স ব্যবস্থাপনা"
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text-subtle)] transition hover:border-violet-300 hover:text-violet-700 dark:hover:text-violet-200"
          >
            <Settings2 className="size-4" aria-hidden />
          </Link>
        </div>
      </div>
    </section>
  );
}

const QUICK_ACTIONS = [
  { href: "/practice", label: "প্র্যাকটিস প্রশ্ন", icon: FileQuestion, tone: "text-violet-600 bg-violet-100 dark:text-violet-300 dark:bg-violet-500/15" },
  { href: "/exams", label: "লাইভ পরীক্ষা", icon: Radio, tone: "text-red-600 bg-red-100 dark:text-red-300 dark:bg-red-500/15" },
  { href: "/custom-exam", label: "মডেল টেস্ট", icon: BookCopy, tone: "text-indigo-600 bg-indigo-100 dark:text-indigo-300 dark:bg-indigo-500/15" },
  { href: "/practice?mode=previous", label: "পূর্ববর্তী প্রশ্ন", icon: History, tone: "text-amber-600 bg-amber-100 dark:text-amber-300 dark:bg-amber-500/15" },
  { href: "/question-analysis", label: "প্রশ্ন বিশ্লেষণ", icon: BarChart3, tone: "text-teal-600 bg-teal-100 dark:text-teal-300 dark:bg-teal-500/15" },
  { href: "/routines", label: "স্টাডি রুটিন", icon: CalendarDays, tone: "text-emerald-600 bg-emerald-100 dark:text-emerald-300 dark:bg-emerald-500/15" },
  { href: "/bookmarks", label: "ভুল ও বুকমার্ক", icon: NotebookPen, tone: "text-pink-600 bg-pink-100 dark:text-pink-300 dark:bg-pink-500/15" },
  { href: "/analytics", label: "রিপোর্ট", icon: BarChart3, tone: "text-sky-600 bg-sky-100 dark:text-sky-300 dark:bg-sky-500/15" },
] as const;

/** Quick actions grid — the mockup's "দ্রুত প্রবেশ (Quick Actions)" card. */
export function QuickActions({ compact = false }: { compact?: boolean }) {
  if (compact) {
    return (
      <section className="jh-card p-4" aria-label="দ্রুত প্রবেশ">
        <h2 className="mb-2.5 text-[0.9375rem] font-bold text-[var(--text)]">⚡ দ্রুত প্রবেশ (Quick Actions)</h2>
        <div className="grid grid-cols-4 gap-2">
          {QUICK_ACTIONS.map((action) => {
            const Icon = action.icon;
            return (
              <Link
                key={action.label}
                href={action.href}
                className="flex flex-col items-center gap-1 rounded-xl border border-[var(--border)] p-2 text-center transition hover:border-[var(--brand)]/40 hover:shadow-sm"
              >
                <span className={cn("flex size-8 items-center justify-center rounded-lg", action.tone)}>
                  <Icon className="size-4" aria-hidden />
                </span>
                <span className="text-[0.5625rem] font-semibold leading-tight text-[var(--text-muted)]">{action.label}</span>
              </Link>
            );
          })}
        </div>
      </section>
    );
  }
  return (
    <section className="mt-5" aria-label="দ্রুত প্রবেশ">
      <h2 className="mb-2 text-[0.8125rem] font-bold text-[var(--text)]">⚡ দ্রুত প্রবেশ (Quick Actions)</h2>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {QUICK_ACTIONS.map((action) => {
          const Icon = action.icon;
          return (
            <Link
              key={action.label}
              href={action.href}
              className="jh-card flex flex-col items-center gap-1.5 p-3 text-center transition hover:border-[var(--brand)]/40 hover:shadow-md"
            >
              <span className={cn("flex size-9 items-center justify-center rounded-xl", action.tone)}>
                <Icon className="size-4" aria-hidden />
              </span>
              <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">{action.label}</span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
