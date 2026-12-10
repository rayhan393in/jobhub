"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  CalendarCheck, CircleAlert, CircleCheck, Copy, Database, Eye, FileWarning, Layers, Loader2,
  Radio, Rocket, Save, Sparkles, TriangleAlert, Wand2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { formatNumber } from "@/lib/format";
import { poolBadge, splitMarks } from "@/lib/exams/dual-mode";
import { CourseSelector, useCoursePlan, type CourseOption } from "@/components/admin/course-context";
import { SubjectBar } from "./subject-bar";
import { MarksPanel } from "./marks-panel";
import { TaxonomyPicker } from "./taxonomy-picker";
import type { ContextPayload, DraftSection, PreviewPayload } from "./types";

/**
 * Exam Studio — the dual-mode creator.
 *
 * The two modes are separate states, not a checkbox: switching mode swaps the
 * whole panel (and the request `source`), so a routine paper can never inherit a
 * half-built manual selection or vice versa. Both modes share one preview and
 * one build endpoint, which is what keeps "what you see" equal to "what is
 * saved".
 *
 * There is no approval queue here. Routine mode previews, then builds; manual
 * mode previews on demand and builds when the marks add up.
 */

type Mode = "routine" | "manual";

type BuildResponse = {
  paperId?: string;
  scheduleId?: string | null;
  requestedTotal?: number;
  achievedTotal?: number;
  approvedUsed?: number;
  pendingUsed?: number;
  warnings?: Array<{ code: string; message: string }>;
  difficulty?: { target: Record<string, number>; achieved: Record<string, number> };
  marks?: { requested: number; valid: boolean };
  error?: string;
};

const EMPTY_CONTEXT: ContextPayload = {
  subjects: [],
  topics: [],
  subtopics: [],
  microTopics: [],
  subjectCounts: [],
  course: { approved: 0, pending: 0, draft: 0 },
  totalMarks: 100,
};

export function ExamStudio({
  courses,
  initialCourseId,
  canEdit,
  today,
}: {
  courses: CourseOption[];
  initialCourseId: string;
  canEdit: boolean;
  today: string;
}) {
  const router = useRouter();
  // The shared course context (URL-backed) so a course change survives a
  // refresh and cannot disagree with the other management modules.
  const course = useCoursePlan({ courses, defaultCourseId: initialCourseId });

  const [mode, setMode] = React.useState<Mode>("routine");
  const [context, setContext] = React.useState<ContextPayload>(EMPTY_CONTEXT);
  const [loadingContext, setLoadingContext] = React.useState(false);

  // --- shared paper settings ------------------------------------------------
  const [totalMarks, setTotalMarks] = React.useState(100);
  const [allowPending, setAllowPending] = React.useState(true);
  const [durationMinutes, setDurationMinutes] = React.useState(60);
  const [negativeMarks, setNegativeMarks] = React.useState(0.5);

  // --- mode 1 ---------------------------------------------------------------
  const [routineDate, setRoutineDate] = React.useState(today);

  // --- mode 2 ---------------------------------------------------------------
  const [sections, setSections] = React.useState<DraftSection[]>([]);

  // --- feedback -------------------------------------------------------------
  const [preview, setPreview] = React.useState<PreviewPayload | null>(null);
  const [result, setResult] = React.useState<BuildResponse | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  // ---------------------------------------------------------------- load tree
  const loadContext = React.useCallback(async (courseId: string) => {
    if (!courseId) return;
    setLoadingContext(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/exam-studio?mode=context&courseId=${encodeURIComponent(courseId)}`, {
        cache: "no-store",
      });
      const data = (await response.json()) as ContextPayload & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "ট্যাক্সোনমি লোড করা যায়নি।");
      setContext({ ...EMPTY_CONTEXT, ...data });
      // A course switch invalidates every manual selection: subject ids belong
      // to the previous course and would silently select nothing.
      setSections([]);
      setPreview(null);
      setResult(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "ট্যাক্সোনমি লোড করা যায়নি।");
    } finally {
      setLoadingContext(false);
    }
  }, []);

  React.useEffect(() => {
    if (course.courseId) void loadContext(course.courseId);
  }, [course.courseId, loadContext]);

  // ------------------------------------------------------------- manual edits
  const toggleSubject = (subjectId: string) => {
    setPreview(null);
    setSections((current) => {
      const exists = current.some((section) => section.subjectId === subjectId);
      if (exists) {
        const next = current.filter((section) => section.subjectId !== subjectId);
        return rebalanceCounts(next, totalMarks);
      }
      const added = [
        ...current,
        { subjectId, count: 0, topicIds: [], subtopicIds: [], microTopicIds: [] } satisfies DraftSection,
      ];
      return rebalanceCounts(added, totalMarks);
    });
  };

  const evenSplit = () => {
    setPreview(null);
    setSections((current) => {
      const parts = splitMarks(totalMarks, current.length);
      return current.map((section, index) => ({ ...section, count: parts[index] ?? 0 }));
    });
  };

  const updateSection = (subjectId: string, patch: Partial<DraftSection>) => {
    setPreview(null);
    setSections((current) => current.map((section) => (section.subjectId === subjectId ? { ...section, ...patch } : section)));
  };

  const changeTotalMarks = (value: number) => {
    setTotalMarks(value);
    setPreview(null);
  };

  const marksSum = sections.reduce((sum, section) => sum + section.count, 0);

  // -------------------------------------------------------------------- fetch
  const requestPreview = React.useCallback(async () => {
    setBusy("preview");
    setError(null);
    setResult(null);
    try {
      const body =
        mode === "routine"
          ? {
              mode: "preview" as const,
              source: "routine" as const,
              courseId: course.courseId,
              date: routineDate,
              totalQuestions: totalMarks,
              allowPending,
            }
          : {
              mode: "preview" as const,
              source: "manual" as const,
              courseId: course.courseId,
              totalQuestions: totalMarks,
              allowPending,
              sections: sections
                .filter((section) => section.count > 0)
                .map((section) => ({
                  subjectId: section.subjectId,
                  count: section.count,
                  topicIds: section.topicIds,
                  subtopicIds: section.subtopicIds,
                  microTopicIds: section.microTopicIds,
                })),
            };
      const response = await fetch("/api/admin/exam-studio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await response.json()) as PreviewPayload;
      if (!response.ok) throw new Error(data.error ?? "প্রিভিউ তৈরি হয়নি।");
      setPreview(data);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "প্রিভিউ তৈরি হয়নি।");
    } finally {
      setBusy(null);
    }
  }, [allowPending, course.courseId, mode, routineDate, sections, totalMarks]);

  const build = React.useCallback(
    async (options: { publish: boolean; saveAs: "draft_exam" | "published_exam" | "practice" }) => {
      if (mode === "manual" && (sections.length === 0 || marksSum !== totalMarks)) {
        setError(
          sections.length === 0
            ? "প্রথমে কমপক্ষে একটি বিষয় বাছাই করুন।"
            : `নম্বরের যোগফল ${marksSum} — মোট ${totalMarks} হতে হবে।`,
        );
        return;
      }
      setBusy("build");
      setError(null);
      setResult(null);
      try {
        const base = {
          mode: "build" as const,
          courseId: course.courseId,
          totalQuestions: totalMarks,
          allowPending,
          durationMinutes,
          negativeMarks,
          totalMarks,
          saveAs: options.saveAs,
          publish: options.publish,
        };
        const body =
          mode === "routine"
            ? { ...base, source: "routine" as const, date: routineDate }
            : {
                ...base,
                source: "manual" as const,
                sections: sections
                  .filter((section) => section.count > 0)
                  .map((section) => ({
                    subjectId: section.subjectId,
                    count: section.count,
                    topicIds: section.topicIds,
                    subtopicIds: section.subtopicIds,
                    microTopicIds: section.microTopicIds,
                  })),
              };
        const response = await fetch("/api/admin/exam-studio", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = (await response.json()) as BuildResponse;
        if (!response.ok) throw new Error(data.error ?? "প্রশ্নপত্র তৈরি হয়নি।");
        setResult(data);
        router.refresh();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "প্রশ্নপত্র তৈরি হয়নি।");
      } finally {
        setBusy(null);
      }
    },
    [allowPending, course.courseId, durationMinutes, marksSum, mode, negativeMarks, router, routineDate, sections, totalMarks],
  );

  const selectedSubjectIds = sections.map((section) => section.subjectId);
  const currentTotal = mode === "manual" ? marksSum : totalMarks;
  const marksValid = mode === "routine" || currentTotal === totalMarks;
  const canGenerate = canEdit && mode === "manual" ? sections.length > 0 && marksValid : canEdit;

  return (
    <div className="space-y-3">
      {/* mode switch + course */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
          <CourseSelector courses={courses} value={course.courseId} onChange={course.setCourse} />
          <div
            role="tablist"
            aria-label="তৈরির ধরন"
            className="flex flex-1 gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-1"
          >
            {(
              [
                ["routine", "রুটিন-ভিত্তিক", Sparkles, "আজকের রুটিন থেকে স্বয়ংক্রিয়"],
                ["manual", "ম্যানুয়াল ক্রিয়েটর", Wand2, "১–১০ বিষয় নিজে বাছুন"],
              ] as const
            ).map(([key, label, Icon, hint]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={mode === key}
                onClick={() => {
                  setMode(key);
                  setPreview(null);
                  setResult(null);
                  setError(null);
                }}
                className={cn(
                  "flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[0.75rem] font-semibold transition",
                  mode === key
                    ? "bg-[var(--surface)] text-[var(--brand)] shadow-sm ring-1 ring-[var(--brand)]/20"
                    : "text-[var(--text-muted)] hover:text-[var(--text)]",
                )}
                title={hint}
              >
                <Icon className="size-3.5" aria-hidden /> {label}
              </button>
            ))}
          </div>
        </div>

        {/* bank summary */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[0.625rem]">
          <Badge tone={context.course.approved > 0 ? "success" : "warning"}>
            <Database className="size-2.5" aria-hidden /> {formatNumber(context.course.approved)} অনুমোদিত
          </Badge>
          {context.course.pending > 0 ? (
            <Badge tone="warning">{formatNumber(context.course.pending)} অপেক্ষমাণ/ড্রাফট</Badge>
          ) : null}
          {loadingContext ? (
            <span className="inline-flex items-center gap-1 text-[var(--text-subtle)]">
              <Loader2 className="size-3 animate-spin" aria-hidden /> লোড হচ্ছে…
            </span>
          ) : null}
          <label className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2 py-1 text-[0.625rem] font-medium text-[var(--text-muted)]">
            <input
              type="checkbox"
              checked={allowPending}
              onChange={(event) => {
                setAllowPending(event.target.checked);
                setPreview(null);
              }}
              className="size-3.5 rounded accent-[var(--brand)]"
            />
            রিভিউ-অপেক্ষমাণ/ড্রাফট প্রশ্ন অন্তর্ভুক্ত করুন
          </label>
        </div>
      </div>

      {error ? (
        <p role="alert" className="flex items-start gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[0.75rem] font-medium text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {error}
        </p>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-3">
          {mode === "routine" ? (
            <RoutinePanel
              date={routineDate}
              onDateChange={(value) => {
                setRoutineDate(value);
                setPreview(null);
              }}
              totalMarks={totalMarks}
              durationMinutes={durationMinutes}
              negativeMarks={negativeMarks}
              onDurationChange={setDurationMinutes}
              onNegativeChange={setNegativeMarks}
              allowPending={allowPending}
              busy={busy}
              canEdit={canEdit}
              onPreview={() => void requestPreview()}
              onBuild={(publish) => void build({ publish, saveAs: publish ? "published_exam" : "draft_exam" })}
            />
          ) : (
            <>
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
                <SubjectBar
                  subjects={context.subjects}
                  counts={context.subjectCounts}
                  selectedIds={selectedSubjectIds}
                  onToggle={toggleSubject}
                  onSelectAll={() => {
                    setPreview(null);
                    setSections((current) => {
                      const existing = new Set(current.map((section) => section.subjectId));
                      const added = context.subjects
                        .filter((subject) => !existing.has(subject.id))
                        .map((subject) => ({
                          subjectId: subject.id,
                          count: 0,
                          topicIds: [],
                          subtopicIds: [],
                          microTopicIds: [],
                        }) satisfies DraftSection);
                      return rebalanceCounts([...current, ...added], totalMarks);
                    });
                  }}
                  onClear={() => {
                    setPreview(null);
                    setSections([]);
                  }}
                  disabled={!canEdit || loadingContext}
                />
              </div>

              <MarksPanel
                sections={sections}
                subjects={context.subjects}
                totalMarks={totalMarks}
                onTotalChange={changeTotalMarks}
                onChange={(subjectId, count) => updateSection(subjectId, { count })}
                onEvenSplit={evenSplit}
                disabled={!canEdit}
              />

              {sections.length > 0 ? (
                <div className="space-y-1.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
                  <div className="flex items-baseline justify-between">
                    <h3 className="text-[0.8125rem] font-bold text-[var(--text)]">ট্যাক্সোনমি ড্রিল-ডাউন</h3>
                    <span className="text-[0.5625rem] text-[var(--text-subtle)]">ঐচ্ছিক — না বাছলে পুরো বিষয়</span>
                  </div>
                  {sections.map((section) => (
                    <TaxonomyPicker
                      key={section.subjectId}
                      section={section}
                      subjectTitle={
                        context.subjects.find((subject) => subject.id === section.subjectId)?.title_bn ?? "বিষয়"
                      }
                      topics={context.topics}
                      subtopics={context.subtopics}
                      microTopics={context.microTopics}
                      onChange={(patch) => updateSection(section.subjectId, patch)}
                      disabled={!canEdit}
                    />
                  ))}
                </div>
              ) : null}

              <div className="grid gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:grid-cols-2">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[0.5625rem] font-semibold text-[var(--text-subtle)]">সময় (মিনিট)</span>
                  <input
                    type="number"
                    min={5}
                    max={240}
                    value={durationMinutes}
                    onChange={(event) => setDurationMinutes(Math.max(5, Math.min(240, Number(event.target.value) || 60)))}
                    className="h-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[0.75rem] tabular-nums outline-none focus:border-[var(--brand)]"
                  />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[0.5625rem] font-semibold text-[var(--text-subtle)]">নেগেটিভ মার্ক</span>
                  <input
                    type="number"
                    min={0}
                    max={5}
                    step={0.25}
                    value={negativeMarks}
                    onChange={(event) => setNegativeMarks(Math.max(0, Math.min(5, Number(event.target.value) || 0)))}
                    className="h-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[0.75rem] tabular-nums outline-none focus:border-[var(--brand)]"
                  />
                </label>
              </div>
            </>
          )}
        </div>

        {/* right rail: preview + result */}
        <div className="min-w-0 space-y-3">
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[0.8125rem] font-bold text-[var(--text)]">
                <Eye className="size-3.5 text-[var(--brand)]" aria-hidden /> প্রিভিউ
              </h3>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void requestPreview()}
                loading={busy === "preview"}
                disabled={!canEdit || loadingContext}
              >
                প্রিভিউ তৈরি
              </Button>
            </div>

            <div className="mt-2 space-y-2">
              <Button
                className="w-full"
                onClick={() => void build({ publish: false, saveAs: "draft_exam" })}
                loading={busy === "build"}
                disabled={!canGenerate}
              >
                <Sparkles className="size-3.5" aria-hidden />
                {totalMarks} প্রশ্নের প্রিভিউ তৈরি ও সংরক্ষণ
              </Button>
              <div className="grid grid-cols-2 gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void build({ publish: true, saveAs: "published_exam" })}
                  loading={busy === "build"}
                  disabled={!canGenerate}
                >
                  <Rocket className="size-3.5" aria-hidden /> তৈরি ও প্রকাশ
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void build({ publish: false, saveAs: "practice" })}
                  loading={busy === "build"}
                  disabled={!canGenerate}
                >
                  <Save className="size-3.5" aria-hidden /> প্র্যাকটিস পেপার
                </Button>
              </div>
              <p className="text-[0.5625rem] leading-relaxed text-[var(--text-subtle)]">
                পুলে প্রশ্ন থাকলে তৈরি অবশ্যই হবে — অনুপাত বা সংখ্যা না মিললে ব্যাকফিল হবে, ত্রুটি নয়।
              </p>
            </div>
          </div>

          {mode === "manual" && sections.length > 0 ? (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <h3 className="text-[0.8125rem] font-bold text-[var(--text)]">পুল অবস্থা</h3>
              <p className="text-[0.625rem] text-[var(--text-subtle)]">
                সবুজ = অনুমোদিত প্রশ্নেই যথেষ্ট, হলুদ = ব্যাকফিল/অপেক্ষমাণ লাগবে
              </p>
              <ul className="mt-1.5 space-y-1">
                {sections.map((section) => {
                  const counts = context.subjectCounts.find((row) => row.subjectId === section.subjectId);
                  const verdict = poolBadge({
                    approved: counts?.approved ?? 0,
                    pending: counts?.pending ?? 0,
                    requested: section.count,
                    allowPending,
                  });
                  return (
                    <li key={section.subjectId} className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          verdict.tone === "success" ? "bg-emerald-500" : verdict.tone === "warning" ? "bg-amber-500" : "bg-red-500",
                        )}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 truncate text-[0.625rem] text-[var(--text)]">
                        {context.subjects.find((subject) => subject.id === section.subjectId)?.title_bn ?? "বিষয়"}
                      </span>
                      <span
                        className={cn(
                          "shrink-0 text-[0.5625rem] font-medium",
                          verdict.tone === "success"
                            ? "text-emerald-600 dark:text-emerald-400"
                            : verdict.tone === "warning"
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-red-600 dark:text-red-400",
                        )}
                      >
                        {verdict.label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {result?.paperId ? <ResultCard result={result} /> : null}
          {preview ? <PreviewCard preview={preview} /> : null}
          {!preview && !result ? <EmptyHint mode={mode} /> : null}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-panels
// ---------------------------------------------------------------------------

function RoutinePanel({
  date,
  onDateChange,
  totalMarks,
  durationMinutes,
  negativeMarks,
  onDurationChange,
  onNegativeChange,
  allowPending,
  busy,
  canEdit,
  onPreview,
  onBuild,
}: {
  date: string;
  onDateChange: (value: string) => void;
  totalMarks: number;
  durationMinutes: number;
  negativeMarks: number;
  onDurationChange: (value: number) => void;
  onNegativeChange: (value: number) => void;
  allowPending: boolean;
  busy: string | null;
  canEdit: boolean;
  onPreview: () => void;
  onBuild: (publish: boolean) => void;
}) {
  return (
    <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
      <div>
        <h3 className="flex items-center gap-1.5 text-[0.875rem] font-bold text-[var(--text)]">
          <CalendarCheck className="size-4 text-[var(--brand)]" aria-hidden /> স্বয়ংক্রিয় দৈনিক পরীক্ষা
        </h3>
        <p className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
          আজকের প্রকাশিত রুটিনের বিষয় ও টপিক থেকে {totalMarks}টি প্রশ্ন। কম পড়লে আগের রুটিনের সবচেয়ে কম
          ব্যবহৃত প্রশ্ন দিয়ে ব্যাকফিল — অনুমোদিত না থাকলে রিভিউ-অপেক্ষমাণ প্রশ্নও {allowPending ? "যুক্ত হবে" : "যুক্ত হবে না"}।
        </p>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        <label className="flex flex-col gap-0.5">
          <span className="text-[0.5625rem] font-semibold text-[var(--text-subtle)]">পরীক্ষার তারিখ</span>
          <input
            type="date"
            value={date}
            onChange={(event) => onDateChange(event.target.value)}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[0.75rem] outline-none focus:border-[var(--brand)]"
          />
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-[0.5625rem] font-semibold text-[var(--text-subtle)]">সময় (মিনিট)</span>
          <input
            type="number"
            min={5}
            max={240}
            value={durationMinutes}
            onChange={(event) => onDurationChange(Math.max(5, Math.min(240, Number(event.target.value) || 60)))}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[0.75rem] tabular-nums outline-none focus:border-[var(--brand)]"
          />
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-[0.5625rem] font-semibold text-[var(--text-subtle)]">নেগেটিভ মার্ক</span>
          <input
            type="number"
            min={0}
            max={5}
            step={0.25}
            value={negativeMarks}
            onChange={(event) => onNegativeChange(Math.max(0, Math.min(5, Number(event.target.value) || 0)))}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[0.75rem] tabular-nums outline-none focus:border-[var(--brand)]"
          />
        </label>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={onPreview}
          disabled={!canEdit || busy === "preview"}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--brand)] px-2.5 text-[0.6875rem] font-semibold text-[var(--brand)] transition hover:bg-[var(--brand-soft)] disabled:opacity-50"
        >
          {busy === "preview" ? (
            <Loader2 className="size-3 animate-spin" aria-hidden />
          ) : (
            <Eye className="size-3" aria-hidden />
          )}
          রুটিন প্রিভিউ
        </button>
        <button
          type="button"
          onClick={() => onBuild(false)}
          disabled={!canEdit}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 text-[0.6875rem] font-semibold text-[var(--text-muted)] transition hover:border-[var(--brand)]/50 hover:text-[var(--brand)] disabled:opacity-50"
        >
          <Save className="size-3" aria-hidden /> ড্রাফট সংরক্ষণ
        </button>
        <button
          type="button"
          onClick={() => onBuild(true)}
          disabled={!canEdit}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--brand)] px-2.5 text-[0.6875rem] font-semibold text-white transition hover:brightness-110 disabled:opacity-50"
        >
          <Radio className="size-3" aria-hidden /> তৈরি ও প্রকাশ
        </button>
      </div>

      <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-2">
        <p className="text-[0.5625rem] leading-relaxed text-[var(--text-subtle)]">
          আবশ্যক নয়: রুটিনের বাইরে আলাদা বিষয় বাছাই। রুটিন না থাকলে পরিকল্পনার শেষ প্রকাশিত দিনের বিষয়
          ব্যবহার হবে, এবং ঘাটতি পুরো প্রশ্নব্যাংক থেকে পূরণ হবে — কোনো সিদ্ধান্ত-কিউ বা ব্লক নেই।
        </p>
      </div>
    </div>
  );
}

function PreviewCard({ preview }: { preview: PreviewPayload }) {
  const tone =
    preview.health === "sufficient"
      ? "border-emerald-200 bg-emerald-50/60 dark:border-emerald-500/30 dark:bg-emerald-500/5"
      : preview.health === "fallback"
        ? "border-amber-200 bg-amber-50/60 dark:border-amber-500/30 dark:bg-amber-500/5"
        : "border-red-200 bg-red-50/60 dark:border-red-500/30 dark:bg-red-500/5";

  const HeadingIcon =
    preview.health === "sufficient" ? CircleCheck : preview.health === "fallback" ? CircleAlert : FileWarning;

  return (
    <div className={cn("rounded-2xl border p-3", tone)}>
      <div className="flex items-start gap-1.5">
        <HeadingIcon
          className={cn(
            "mt-0.5 size-4 shrink-0",
            preview.health === "sufficient"
              ? "text-emerald-600 dark:text-emerald-400"
              : preview.health === "fallback"
                ? "text-amber-600 dark:text-amber-400"
                : "text-red-600 dark:text-red-400",
          )}
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <p className="text-[0.8125rem] font-bold text-[var(--text)]">
            {preview.health === "sufficient"
              ? "প্রশ্নব্যাংক যথেষ্ট — সব প্রশ্ন অনুমোদিত"
              : preview.health === "fallback"
                ? "ব্যাকফিল/অপেক্ষমাণ প্রশ্ন লাগবে"
                : "কোনো প্রশ্ন পাওয়া যায়নি"}
          </p>
          <p className="text-[0.625rem] text-[var(--text-muted)]">
            {formatNumber(preview.plannedTotal)} / {formatNumber(preview.requestedTotal)} প্রশ্ন
            {preview.source === "routine" && preview.date ? ` · ${preview.date}` : ""}
            {preview.routineDays ? ` · রুটিনের ${preview.routineDays} দিন` : ""}
          </p>
        </div>
        {preview.usesPending ? <Badge tone="warning">অপেক্ষমাণ</Badge> : null}
      </div>

      {preview.sections.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {preview.sections.map((section) => (
            <li
              key={section.subjectId}
              className="flex items-center gap-1.5 rounded-lg bg-[var(--surface)]/70 px-2 py-1 text-[0.625rem]"
            >
              <span className="min-w-0 flex-1 truncate font-semibold text-[var(--text)]">{section.subjectTitle}</span>
              <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
                {formatNumber(section.fromScope)}
                {section.fromSubject > 0 ? ` + ${formatNumber(section.fromSubject)}` : ""}
                {section.fromCourse > 0 ? ` + ${formatNumber(section.fromCourse)}` : ""}
                {" / "}
                {formatNumber(section.requested)}
              </span>
              {section.needsPending ? <Badge tone="warning">pending</Badge> : null}
              {section.backfills && !section.needsPending ? <Badge tone="info">backfill</Badge> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {preview.warnings.length > 0 ? (
        <ul className="mt-2 space-y-0.5">
          {preview.warnings.slice(0, 4).map((warning, index) => (
            <li key={`${warning.code}-${index}`} className="text-[0.5625rem] leading-relaxed text-[var(--text-muted)]">
              • {warning.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ResultCard({ result }: { result: BuildResponse }) {
  const short = (result.achievedTotal ?? 0) < (result.requestedTotal ?? 0);
  return (
    <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3 dark:border-emerald-500/30 dark:bg-emerald-500/5">
      <p className="flex items-center gap-1.5 text-[0.8125rem] font-bold text-emerald-700 dark:text-emerald-300">
        <CircleCheck className="size-4" aria-hidden />
        {result.scheduleId ? "পরীক্ষা প্রকাশিত" : "প্রশ্নপত্র তৈরি হয়েছে"}
      </p>
      <dl className="mt-1.5 grid grid-cols-2 gap-1 text-[0.625rem]">
        <div className="rounded-lg bg-[var(--surface)]/70 px-2 py-1">
          <dt className="text-[var(--text-subtle)]">প্রশ্ন</dt>
          <dd className="font-bold tabular-nums text-[var(--text)]">
            {formatNumber(result.achievedTotal ?? 0)} / {formatNumber(result.requestedTotal ?? 0)}
          </dd>
        </div>
        <div className="rounded-lg bg-[var(--surface)]/70 px-2 py-1">
          <dt className="text-[var(--text-subtle)]">অনুমোদিত / অপেক্ষমাণ</dt>
          <dd className="font-bold tabular-nums text-[var(--text)]">
            {formatNumber(result.approvedUsed ?? 0)} / {formatNumber(result.pendingUsed ?? 0)}
          </dd>
        </div>
      </dl>
      {result.difficulty?.achieved ? (
        <p className="mt-1.5 text-[0.5625rem] text-[var(--text-muted)]">
          কঠিনতা (বেস্ট-এফোর্ট): কঠিন {result.difficulty.achieved.hard ?? 0} · মধ্যম{" "}
          {result.difficulty.achieved.medium ?? 0} · সহজ {result.difficulty.achieved.easy ?? 0}
        </p>
      ) : null}
      {short ? (
        <p className="mt-1.5 rounded-lg bg-amber-100/70 px-2 py-1 text-[0.5625rem] font-medium text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
          লক্ষ্যের চেয়ে কম প্রশ্ন — প্রশ্নব্যাংক ছোট। কম প্রশ্নেই কাগজ সংরক্ষিত হয়েছে।
        </p>
      ) : null}
      {result.scheduleId ? (
        <p className="mt-1.5 flex items-center gap-1 text-[0.5625rem] text-[var(--text-subtle)]">
          <Copy className="size-2.5" aria-hidden /> শিডিউল {result.scheduleId.slice(0, 8)} · পেপার{" "}
          {(result.paperId ?? "").slice(0, 8)}
        </p>
      ) : null}
    </div>
  );
}

function EmptyHint({ mode }: { mode: Mode }) {
  return (
    <div className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-4 text-center">
      <Layers className="mx-auto size-6 text-[var(--text-subtle)]" aria-hidden />
      <p className="mt-1.5 text-[0.75rem] font-semibold text-[var(--text)]">
        {mode === "routine" ? "রুটিন প্রিভিউ দেখুন" : "বিষয় বাছাই করে নম্বর ভাগ করুন"}
      </p>
      <p className="mt-0.5 text-[0.625rem] text-[var(--text-muted)]">
        {mode === "routine"
          ? "আজকের রুটিনের টপিক, ঘাটতি ও ফলব্যাক আগেই দেখা যাবে।"
          : "প্রতি বিষয়ে নম্বর দিন — যোগফল ১০০ হলে তৈরি বাটন সক্রিয় হবে।"}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Keeps a manual selection coherent while the admin adds/removes subjects:
 * existing counts are preserved, and only the leftover marks are spread evenly
 * over the new sections. Re-running an even split on every toggle would wipe a
 * deliberate 40/30/30.
 */
function rebalanceCounts(sections: DraftSection[], totalMarks: number): DraftSection[] {
  if (sections.length === 0) return sections;
  const currentSum = sections.reduce((sum, section) => sum + section.count, 0);
  if (currentSum === totalMarks) return sections;

  if (currentSum === 0) {
    const parts = splitMarks(totalMarks, sections.length);
    return sections.map((section, index) => ({ ...section, count: parts[index] ?? 0 }));
  }

  if (currentSum > totalMarks) {
    // Shrink the largest sections until the total fits.
    let excess = currentSum - totalMarks;
    const next = sections.map((section) => ({ ...section }));
    while (excess > 0) {
      const largest = next.reduce((best, section, index) => (section.count > next[best].count ? index : best), 0);
      if (next[largest].count === 0) break;
      next[largest].count -= 1;
      excess -= 1;
    }
    return next;
  }

  const parts = splitMarks(totalMarks - currentSum, sections.length);
  return sections.map((section, index) => ({ ...section, count: section.count + (parts[index] ?? 0) }));
}
