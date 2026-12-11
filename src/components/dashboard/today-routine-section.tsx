"use client";

import * as React from "react";
import Link from "next/link";
import {
  BookOpenCheck,
  CalendarDays,
  Check,
  CircleHelp,
  ChevronDown,
  CircleCheck,
  Clock3,
  ExternalLink,
  ListTree,
} from "lucide-react";
import { formatDate, formatNumber } from "@/lib/format";
import { summarizeRoutineGroup, type TodayRoutineTask } from "@/lib/today-routine";
import { useTodayRoutineProgress } from "./today-routine-progress";

type TopicGroup = { id: string; title: string; tasks: TodayRoutineTask[] };
type SubjectGroup = { id: string; title: string; topics: TopicGroup[] };
type CourseGroup = { id: string; title: string; subjects: SubjectGroup[] };

function groupTasks(tasks: TodayRoutineTask[]): CourseGroup[] {
  const courses = new Map<string, CourseGroup>();
  for (const task of tasks) {
    let course = courses.get(task.courseId);
    if (!course) {
      course = { id: task.courseId, title: task.courseTitleBn, subjects: [] };
      courses.set(task.courseId, course);
    }

    let subject = course.subjects.find((item) => item.id === task.subjectId);
    if (!subject) {
      subject = { id: task.subjectId, title: task.subjectTitleBn, topics: [] };
      course.subjects.push(subject);
    }

    let topic = subject.topics.find((item) => item.id === task.topicId);
    if (!topic) {
      topic = { id: task.topicId, title: task.topicTitleBn, tasks: [] };
      subject.topics.push(topic);
    }
    topic.tasks.push(task);
  }
  return [...courses.values()];
}

function SlotBadge({ slotLabel }: { slotLabel: string | null }) {
  if (!slotLabel) return null;
  const tone = slotLabel.startsWith("P1 Main")
    ? "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-400/25 dark:bg-rose-400/10 dark:text-rose-200"
    : slotLabel.startsWith("P2 Second")
      ? "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-400/25 dark:bg-amber-400/10 dark:text-amber-200"
      : slotLabel.startsWith("P3/P4 Third")
        ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-200"
        : "border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]";
  return (
    <span className={`rounded-full border px-2 py-1 text-[0.625rem] font-bold leading-snug ${tone}`}>
      {slotLabel}
    </span>
  );
}

function ProgressCaption({ tasks, available = true }: { tasks: TodayRoutineTask[]; available?: boolean }) {
  const { done, total, percentage } = summarizeRoutineGroup(tasks, available);
  return (
    <span className="flex shrink-0 flex-wrap items-center justify-end gap-x-2 text-[0.6875rem] font-bold text-[var(--text-muted)]">
      <span>{done === null ? "—" : formatNumber(done)}/{formatNumber(total)}</span>
      {percentage !== null ? <span className="text-[var(--brand)]">{formatNumber(percentage)}%</span> : null}
    </span>
  );
}

function RoutineUnitRow({ task, pending, progressAvailable, onToggle }: {
  task: TodayRoutineTask;
  pending: boolean;
  progressAvailable: boolean;
  onToggle: (key: string) => void;
}) {
  const done = task.status === "done";
  const unknown = task.status === "unknown";
  const label = task.subtopicTitleBn ?? task.topicTitleBn;
  const practiceHref = task.courseSlug
    ? `/custom-exam?course=${encodeURIComponent(task.courseSlug)}&topic=${encodeURIComponent(task.topicId)}`
    : `/custom-exam?topic=${encodeURIComponent(task.topicId)}`;

  return (
    <li className={`rounded-xl border p-3 transition-colors ${
      done
        ? "border-emerald-200 bg-emerald-50/60 dark:border-emerald-400/20 dark:bg-emerald-400/[0.07]"
        : "border-[var(--border)] bg-[var(--surface)]"
    }`}>
      <div className="flex min-w-0 flex-col gap-2.5 sm:flex-row sm:items-center">
        <button
          type="button"
          aria-pressed={done}
          aria-label={unknown ? `${label} — সংরক্ষিত অগ্রগতি পাওয়া যায়নি` : `${label} — ${done ? "সম্পন্ন, আবার চাপলে অসম্পন্ন হবে" : "সম্পন্ন হিসেবে চিহ্নিত করুন"}`}
          disabled={pending || !progressAvailable}
          onClick={() => onToggle(task.key)}
          className="flex min-w-0 flex-1 items-start gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-70"
        >
          <span className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-lg border-2 transition-colors ${
            done
              ? "border-emerald-500 bg-emerald-500 text-white"
              : unknown
                ? "border-amber-400 bg-amber-50 text-amber-700 dark:bg-amber-400/10 dark:text-amber-200"
                : "border-[var(--border-strong)] bg-[var(--surface)] text-transparent"
          }`} aria-hidden>
            {done ? <Check className="size-4" /> : unknown ? <CircleHelp className="size-3.5" /> : null}
          </span>
          <span className="min-w-0 flex-1">
            <span className={`block whitespace-normal break-words [overflow-wrap:anywhere] text-[0.875rem] font-semibold leading-relaxed ${
              done ? "text-emerald-900 dark:text-emerald-200" : "text-[var(--text)]"
            }`}>
              {label}
            </span>
            {task.objectiveBn ? (
              <span className="mt-0.5 block whitespace-normal break-words [overflow-wrap:anywhere] text-[0.75rem] leading-relaxed text-[var(--text-muted)]">
                {task.objectiveBn}
              </span>
            ) : null}
          </span>
        </button>

        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:max-w-[18rem] sm:justify-end">
          <SlotBadge slotLabel={task.slotLabel} />
          <span className="inline-flex items-center gap-1 text-[0.6875rem] font-medium text-[var(--text-subtle)]">
            <Clock3 className="size-3.5 shrink-0" aria-hidden />
            {formatNumber(task.minutes)} মি.
          </span>
          <Link
            href={practiceHref}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--brand-soft)] px-2.5 py-1.5 text-[0.6875rem] font-bold text-[var(--brand)] transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
          >
            <BookOpenCheck className="size-3.5 shrink-0" aria-hidden />
            প্র্যাকটিস
            <ExternalLink className="size-3 shrink-0" aria-hidden />
          </Link>
        </div>
      </div>
    </li>
  );
}

export function TodayRoutineSection({ today }: { today: string }) {
  const { tasks, summary, pendingKeys, saveError, sourceAvailable, progressAvailable, toggleTask } = useTodayRoutineProgress();
  const groups = React.useMemo(() => groupTasks(tasks), [tasks]);
  const [collapsedGroups, setCollapsedGroups] = React.useState<Set<string>>(() => new Set());

  const syncExpandedState = React.useCallback((key: string, isOpen: boolean) => {
    setCollapsedGroups((current) => {
      const currentlyOpen = !current.has(key);
      if (currentlyOpen === isOpen) return current;
      const next = new Set(current);
      if (isOpen) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  return (
    <section id="today-routine" className="jh-card mt-4 scroll-mt-20 overflow-hidden border-violet-200/80 shadow-[0_18px_42px_-30px_rgba(76,29,149,0.55)] dark:border-violet-400/15" aria-labelledby="today-routine-title">
      <header className="relative flex flex-wrap items-center justify-between gap-3 overflow-hidden border-b border-violet-200/70 bg-gradient-to-r from-violet-50 via-white to-indigo-50 px-4 py-4 dark:border-violet-300/10 dark:from-violet-500/[0.11] dark:via-[var(--surface)] dark:to-indigo-500/[0.1] sm:px-5 sm:py-5">
        <div aria-hidden className="pointer-events-none absolute -right-10 -top-16 size-44 rounded-full bg-[radial-gradient(circle,rgba(139,92,246,0.12),transparent_68%)]" />
        <div className="relative flex min-w-0 items-center gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-600 to-indigo-600 text-white shadow-[0_8px_18px_-8px_rgba(91,33,182,0.8)]">
            <CalendarDays className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h2 id="today-routine-title" className="font-bangla text-[1rem] font-extrabold text-[var(--text)] sm:text-[1.1875rem]">
                আজকের পড়ার রুটিন
              </h2>
              {sourceAvailable ? (
                <span className="rounded-full border border-violet-200 bg-white/80 px-2 py-0.5 text-[0.625rem] font-bold text-violet-700 dark:border-violet-300/15 dark:bg-violet-400/10 dark:text-violet-200">
                  {summary.total > 0 ? `${formatNumber(summary.total)}টি নির্ধারিত ইউনিট` : "রুটিন নির্ধারিত হয়নি"}
                </span>
              ) : (
                <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[0.625rem] font-bold text-rose-700 dark:border-rose-300/15 dark:bg-rose-400/10 dark:text-rose-200">
                  তথ্য অনুপলব্ধ
                </span>
              )}
            </div>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 font-bangla text-[0.75rem] font-medium leading-relaxed text-[var(--text-muted)]">
              <span>{formatDate(`${today}T12:00:00`, "bn", { weekday: "long", day: "numeric", month: "long" })}</span>
              <span aria-hidden>·</span>
              <span>বিষয় → টপিক → সাবটপিক</span>
            </p>
          </div>
        </div>
        <div className="relative flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end">
          {summary.percentage !== null && progressAvailable ? (
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[0.6875rem] font-extrabold text-emerald-800 dark:border-emerald-300/15 dark:bg-emerald-400/10 dark:text-emerald-200">
              {formatNumber(summary.percentage)}% সম্পন্ন
            </span>
          ) : null}
          <Link href="/routines" className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[var(--brand)]/25 bg-white/90 px-3 py-2 text-[0.75rem] font-bold text-[var(--brand)] shadow-sm transition hover:bg-[var(--brand-soft)] dark:bg-[var(--surface)]">
            <ListTree className="size-4" aria-hidden />
            সম্পূর্ণ রুটিন
          </Link>
        </div>
      </header>

      <div className="p-3.5 sm:p-5">
        {!sourceAvailable || (summary.total > 0 && !progressAvailable) || saveError ? (
          <p role="alert" className="mb-3 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-[0.8125rem] font-semibold leading-relaxed text-rose-800 dark:border-rose-400/25 dark:bg-rose-400/10 dark:text-rose-200">
            {!sourceAvailable
              ? "আজকের রুটিনের তথ্য লোড করা যায়নি। পরে আবার চেষ্টা করুন।"
              : !progressAvailable
                ? "সংরক্ষিত অগ্রগতি লোড করা যায়নি। বর্তমান অগ্রগতি না জেনে সম্পন্নতার হিসাব বা টিক দেওয়া বন্ধ রাখা হয়েছে।"
                : saveError}
          </p>
        ) : null}

        {!sourceAvailable ? (
          <div className="rounded-2xl border border-dashed border-rose-300 bg-rose-50/50 px-4 py-7 text-center dark:border-rose-300/20 dark:bg-rose-400/[0.04]">
            <h3 className="font-bangla text-[0.9375rem] font-extrabold text-[var(--text)]">রুটিনের তথ্য লোড করা যায়নি</h3>
            <p className="mt-1 text-[0.75rem] leading-relaxed text-[var(--text-muted)]">অ্যাসাইনমেন্ট ডেটা পাওয়া গেলে আজকের সম্পূর্ণ বিষয়, টপিক ও সাবটপিক এখানে দেখা যাবে।</p>
          </div>
        ) : summary.total === 0 ? (
          <div className="rounded-2xl border border-dashed border-violet-300 bg-violet-50/60 px-4 py-7 text-center dark:border-violet-300/20 dark:bg-violet-400/[0.05] sm:px-6">
            <span className="mx-auto flex size-11 items-center justify-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)]">
              <CalendarDays className="size-5" aria-hidden />
            </span>
            <h3 className="mt-3 font-bangla text-[0.9375rem] font-extrabold text-[var(--text)]">রুটিন নির্ধারিত হয়নি</h3>
            <p className="mx-auto mt-1 max-w-xl text-[0.75rem] leading-relaxed text-[var(--text-muted)]">
              আজকের জন্য কোনো প্রকাশিত অ্যাসাইনমেন্ট পাওয়া যায়নি। নতুন রুটিন প্রকাশ হলে এখানে বিষয়, টপিক ও সাবটপিকসহ দেখা যাবে।
            </p>
            <Link href="/routines" className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-[var(--brand)] px-3.5 py-2 text-[0.75rem] font-bold text-white transition hover:brightness-110">
              রুটিন দেখুন →
            </Link>
          </div>
        ) : (
          <>
            <div className="mb-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)] p-3.5 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CircleCheck className="size-4 text-emerald-600 dark:text-emerald-300" aria-hidden />
                  <p className="text-[0.8125rem] font-bold text-[var(--text)]">আজকের নির্ধারিত অগ্রগতি</p>
                </div>
                <p className="text-[0.8125rem] font-extrabold tabular-nums text-[var(--brand)]">
                  {summary.done === null ? "—" : formatNumber(summary.done)} / {formatNumber(summary.total)}
                  {summary.percentage !== null ? ` · ${formatNumber(summary.percentage)}%` : ""}
                </p>
              </div>
              {progressAvailable && summary.done !== null && summary.percentage !== null ? (
                <div
                  className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-sunken)]"
                  role="progressbar"
                  aria-label="আজকের নির্ধারিত ইউনিটের অগ্রগতি"
                  aria-valuemin={0}
                  aria-valuemax={summary.total}
                  aria-valuenow={summary.done}
                >
                  <div className="h-full rounded-full bg-gradient-to-r from-violet-600 to-indigo-500 transition-[width] duration-300" style={{ width: `${summary.percentage}%` }} />
                </div>
              ) : null}
              <p className="mt-1 text-[0.6875rem] text-[var(--text-subtle)]">
                {progressAvailable
                  ? "প্রগতি গণনা করা হয়েছে আজকের স্বতন্ত্র নির্ধারিত সাবটপিক/টপিক থেকে।"
                  : "আজকের নির্ধারিত ইউনিটগুলো দেখানো হয়েছে; সংরক্ষিত অগ্রগতি না পাওয়ায় কোনো শতাংশ দেখানো হয়নি।"}
              </p>
            </div>

            <div className="space-y-3">
              {groups.map((course) => {
                const courseTasks = course.subjects.flatMap((subject) => subject.topics.flatMap((topic) => topic.tasks));
                return (
                  <section key={course.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:p-4" aria-label={course.title}>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2.5">
                      <h3 className="font-bangla whitespace-normal break-words [overflow-wrap:anywhere] text-[0.875rem] font-extrabold text-[var(--text)] sm:text-[0.9375rem]">
                        {course.title}
                      </h3>
                      <ProgressCaption tasks={courseTasks} available={progressAvailable} />
                    </div>
                    <div className="space-y-2.5">
                      {course.subjects.map((subject) => {
                        const subjectTasks = subject.topics.flatMap((topic) => topic.tasks);
                        const expansionKey = `subject:${course.id}:${subject.id}`;
                        return (
                          <details
                            key={subject.id}
                            open={!collapsedGroups.has(expansionKey)}
                            onToggle={(event) => syncExpandedState(expansionKey, event.currentTarget.open)}
                            className="group/subject rounded-xl border border-violet-200/70 bg-violet-50/30 dark:border-violet-300/10 dark:bg-violet-400/[0.025]"
                          >
                            <summary className="flex cursor-pointer list-none flex-wrap items-start gap-2 rounded-xl px-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] [&::-webkit-details-marker]:hidden">
                              <ChevronDown className="mt-0.5 size-4 shrink-0 text-[var(--brand)] transition-transform group-open/subject:rotate-180" aria-hidden />
                              <span className="min-w-0 flex-1 whitespace-normal break-words [overflow-wrap:anywhere] font-bangla text-[0.875rem] font-bold leading-relaxed text-[var(--text)]">{subject.title}</span>
                              <ProgressCaption tasks={subjectTasks} available={progressAvailable} />
                            </summary>
                            <div className="space-y-2 px-2 pb-2 sm:px-3 sm:pb-3">
                              {subject.topics.map((topic) => {
                                const topicProgress = summarizeRoutineGroup(topic.tasks, progressAvailable);
                                const expansionKey = `topic:${course.id}:${subject.id}:${topic.id}`;
                                return (
                                  <details
                                    key={topic.id}
                                    open={!collapsedGroups.has(expansionKey)}
                                    onToggle={(event) => syncExpandedState(expansionKey, event.currentTarget.open)}
                                    className="group/topic overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]"
                                  >
                                    <summary className="flex cursor-pointer list-none flex-wrap items-start gap-2 px-3 py-2.5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] [&::-webkit-details-marker]:hidden">
                                      <ChevronDown className="mt-0.5 size-4 shrink-0 text-indigo-600 transition-transform group-open/topic:rotate-180 dark:text-indigo-300" aria-hidden />
                                      <span className="min-w-0 flex-1 whitespace-normal break-words [overflow-wrap:anywhere] font-bangla text-[0.8125rem] font-semibold leading-relaxed text-[var(--text)]">{topic.title}</span>
                                      <span className="shrink-0 text-[0.6875rem] font-bold text-[var(--text-muted)]">
                                        {topicProgress.done === null ? "—" : formatNumber(topicProgress.done)}/{formatNumber(topicProgress.total)}
                                        {topicProgress.percentage !== null ? ` · ${formatNumber(topicProgress.percentage)}%` : ""}
                                      </span>
                                    </summary>
                                    <ul className="space-y-2 border-t border-[var(--border)] bg-[var(--surface-muted)]/60 p-2.5 sm:p-3">
                                      {topic.tasks.map((task) => (
                                        <RoutineUnitRow
                                          key={task.key}
                                          task={task}
                                          pending={pendingKeys.has(task.key)}
                                          progressAvailable={progressAvailable}
                                          onToggle={(key) => void toggleTask(key)}
                                        />
                                      ))}
                                    </ul>
                                  </details>
                                );
                              })}
                            </div>
                          </details>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
