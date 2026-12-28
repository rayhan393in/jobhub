import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ArrowLeft, CircleAlert, Clock3, CircleCheck, CircleX, MinusCircle, RotateCcw, Target, Trophy, Lock, FileDown,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { getCurrentUser } from "@/lib/auth";
import { getAttemptPaper, getAttemptReview } from "@/lib/exam-service";
import { getSystemSettings } from "@/lib/admin-queries";
import { getServerClient } from "@/lib/supabase/server";
import { computeSubjectBreakdown, computeTopicBreakdown, weakTopics } from "@/lib/result-breakdown";
import { SectionBreakdown } from "./section-breakdown";
import { formatClock, formatDateTime, formatNumber, formatPercent } from "@/lib/format";
import { MODE_LABELS, type AttemptMode, type ReviewItem } from "@/lib/types";
import { cn } from "@/lib/cn";
import { AnswerReview } from "./answer-review";
import { AnswerSheet, recomputeScore, tally } from "@/components/exam/answer-sheet";
import { canShowAnswerSheet } from "@/lib/exam-sheet-policy";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "ফলাফল" };

export default async function ResultPage({ params }: { params: Promise<{ attemptId: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const { attemptId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(attemptId)) notFound();

  let paper;
  let review;
  try {
    [paper, review] = await Promise.all([getAttemptPaper(attemptId), getAttemptReview(attemptId)]);
  } catch {
    notFound();
  }

  // Requirement 7: the admin decides whether students get a printable sheet.
  const settings = await getSystemSettings();
  const pdfFlags = (settings.pdf_downloads ?? {}) as Record<string, unknown>;
  const pdfEnabled =
    Boolean(review.released) &&
    (pdfFlags.question_paper === true || pdfFlags.answer_key === true || pdfFlags.performance_report === true);

  if (paper.attempt.status === "in_progress") {
    redirect(`/exam/${attemptId}`);
  }

  const mode = (paper.attempt.mode as AttemptMode) ?? "custom";
  // Phase 1: the student's own summary is visible the moment they submit.
  // Phase 2: `released` additionally unlocks the answer key + leaderboard.
  const showKey = review.released;
  // review.items carries the key and is empty while the embargo is on, so the
  // sheet falls back to the student's own answers from the paper they sat.
  const sheetEnabled = canShowAnswerSheet(settings);
  const sheetItems: ReviewItem[] = !sheetEnabled
    ? []
    : review.items.length > 0
      ? review.items
      : (paper.questions ?? []).map((question) => ({
          ...question,
          correct_option: -1,
          selected_option:
            paper.saved_answers?.find((answer) => answer.question_id === question.question_id)
              ?.selected_option ?? null,
          is_correct: false,
          explanation: "",
        }));
  const hasSummary = review.score !== null && review.score !== undefined;
  const answered = (review.correct ?? 0) + (review.wrong ?? 0);
  const durationSeconds = review.duration_seconds ?? null;

  // The sheet the student actually sees, tallied once so the summary strip and
  // the safety check below can never disagree with the rows underneath.
  const sheet = tally(sheetItems);
  // Found in production: nine answers on screen, `correct = 0`, `wrong = 0`,
  // and only 3 of 9 reached the server. When the stored numbers cannot be true
  // for the answers visible, say so instead of showing a silent contradiction.
  const storedLooksOff =
    hasSummary &&
    sheet.total > 0 &&
    (review.correct ?? 0) + (review.wrong ?? 0) + (review.unanswered ?? 0) !== sheet.total;
  const marking = (settings.marking ?? {}) as { positive_marks?: number; negative_marks?: number };
  const recoveredScore =
    storedLooksOff && showKey
      ? recomputeScore(sheetItems, {
          positive: Number(marking.positive_marks ?? 1),
          negative: Number(marking.negative_marks ?? 0.5),
        })
      : null;

  // Subject (main 90 / secondary 10) + topic breakdown — only once the key is
  // released, from exactly the same items the review shows.
  let breakdown: ReactNode = null;
  if (showKey && review.items.length > 0) {
    const supabase = await getServerClient();
    const subjectIds = [...new Set(review.items.map((item) => item.subject_id).filter(Boolean))] as string[];
    const topicIds = [...new Set(review.items.map((item) => item.topic_id).filter(Boolean))] as string[];

    let subjectTitles = new Map<string, string>();
    let topicTitles = new Map<string, string>();
    let positive = paper.attempt.total_questions
      ? paper.attempt.total_marks / paper.attempt.total_questions
      : 1;
    let negative = 0;
    let mainSubjectId: string | null = null;
    let secondarySubjectId: string | null = null;

    if (supabase) {
      const [{ data: subjectRows }, { data: topicRows }, scheduleResult] = await Promise.all([
        subjectIds.length
          ? supabase.from("subjects").select("id, title_bn").in("id", subjectIds)
          : Promise.resolve({ data: [] as { id: string; title_bn: string }[] }),
        topicIds.length
          ? supabase.from("topics").select("id, title_bn").in("id", topicIds)
          : Promise.resolve({ data: [] as { id: string; title_bn: string }[] }),
        paper.attempt.schedule_id
          ? supabase
              .from("exam_schedules")
              .select("positive_marks, negative_marks, settings")
              .eq("id", paper.attempt.schedule_id)
              .maybeSingle()
          : Promise.resolve({ data: null }),
      ]);
      subjectTitles = new Map((subjectRows ?? []).map((row) => [row.id, row.title_bn]));
      topicTitles = new Map((topicRows ?? []).map((row) => [row.id, row.title_bn]));
      const schedule = scheduleResult.data as
        | { positive_marks: number | null; negative_marks: number | null; settings: Record<string, unknown> | null }
        | null;
      if (schedule) {
        positive = Number(schedule.positive_marks ?? positive);
        negative = Number(schedule.negative_marks ?? 0);
        const scheduleSettings = schedule.settings ?? {};
        mainSubjectId = (scheduleSettings.main_subject_id as string | undefined) ?? null;
        secondarySubjectId = (scheduleSettings.secondary_subject_id as string | undefined) ?? null;
      }
    }

    const sections = computeSubjectBreakdown(review.items, {
      positiveMarks: positive,
      negativeMarks: negative,
      mainSubjectId,
      secondarySubjectId,
    });
    const topics = computeTopicBreakdown(review.items);
    breakdown = (
      <SectionBreakdown
        sections={sections}
        topics={topics}
        weak={weakTopics(topics)}
        subjectTitles={subjectTitles}
        topicTitles={topicTitles}
      />
    );
  }

  return (
    <div className="mx-auto w-full max-w-4xl">
      <Link
        href="/dashboard"
        className="inline-flex items-center gap-1 text-[0.75rem] font-medium text-[var(--text-muted)] hover:text-[var(--brand)]"
      >
        <ArrowLeft className="size-3.5" aria-hidden />
        ড্যাশবোর্ড
      </Link>

      {/* Summary */}
      <div className="jh-card mt-3 overflow-hidden">
        <div className="jh-hero-field border-b border-[var(--border)] p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <Badge tone="brand">{MODE_LABELS[mode]?.bn ?? "পরীক্ষা"}</Badge>
              <h1 className="mt-2.5 text-[1.375rem] font-bold tracking-[-0.03em] text-[var(--text)]">
                {showKey ? "ফলাফল ও উত্তরপত্র" : hasSummary ? "আপনার ব্যক্তিগত ফলাফল" : "ফলাফল প্রকাশের অপেক্ষায়"}
              </h1>
              <p className="mt-1 text-[0.75rem] text-[var(--text-muted)]">
                {paper.attempt.submitted_at
                  ? `${formatDateTime(paper.attempt.submitted_at)}-এ জমা দেওয়া হয়েছে`
                  : "জমা দেওয়া হয়েছে"}
              </p>
            </div>
            {hasSummary ? (
              <div className="text-right">
                <p className="text-[0.625rem] font-medium uppercase tracking-[0.1em] text-[var(--text-subtle)]">
                  আপনার স্কোর
                </p>
                <p className="mt-0.5 flex items-baseline justify-end gap-0.5 text-[2rem] font-extrabold leading-none tracking-[-0.04em] text-[var(--text)]">
                  {formatNumber(review.score ?? 0)}
                  <span className="text-[0.875rem] font-semibold text-[var(--text-subtle)]">
                    /{formatNumber(review.total_marks ?? paper.attempt.total_marks)}
                  </span>
                </p>
                <p className="mt-1 text-[0.6875rem] font-semibold text-[var(--brand)]">
                  {formatPercent(review.accuracy ?? 0)} নির্ভুলতা
                  {durationSeconds !== null ? ` · সময় ${formatClock(durationSeconds)}` : ""}
                </p>
              </div>
            ) : (
              <div className="max-w-xs rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <p className="flex items-center gap-1.5 text-[0.75rem] font-semibold text-[var(--text)]">
                  <Lock className="size-3.5 text-[var(--brand)]" aria-hidden />
                  ফলাফল প্রকাশের অপেক্ষায়
                </p>
                <p className="mt-1 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                  {review.result_release_at
                    ? `${formatDateTime(review.result_release_at)}-এর পরে স্কোর ও উত্তর-ব্যাখ্যা দেখা যাবে।`
                    : "নির্ধারিত সময়ে ফলাফল প্রকাশিত হবে।"}
                </p>
              </div>
            )}
          </div>
        </div>

        {hasSummary ? (
          <div className="grid grid-cols-2 divide-x divide-y divide-[var(--border)] sm:grid-cols-5 sm:divide-y-0">
            {[
              { icon: <CircleCheck className="size-4" />, label: "সঠিক", value: review.correct ?? 0, tone: "text-mint-600 dark:text-mint-500" },
              { icon: <CircleX className="size-4" />, label: "ভুল", value: review.wrong ?? 0, tone: "text-red-600 dark:text-red-400" },
              { icon: <MinusCircle className="size-4" />, label: "অনুত্তরিত", value: review.unanswered ?? 0, tone: "text-[var(--text-subtle)]" },
              {
                icon: <CircleAlert className="size-4" />,
                label: "সংরক্ষিত হয়নি",
                value: sheet.lost,
                tone: "text-amber-600 dark:text-amber-400",
              },
              { icon: <Target className="size-4" />, label: "উত্তর দেওয়া", value: answered, tone: "text-[var(--brand)]" },
            ].map((item) => (
              <div key={item.label} className="p-4 text-center">
                <span className="inline-flex items-center gap-1 text-[0.6875rem] font-medium text-[var(--text-muted)]">
                  {item.icon}
                  {item.label}
                </span>
                <p className={cn("mt-1 text-[1.25rem] font-bold tabular-nums", item.tone)}>
                  {formatNumber(item.value)}
                </p>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {storedLooksOff ? (
        <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-500/30 dark:bg-amber-500/10">
          <h2 className="flex items-center gap-2 text-[0.875rem] font-semibold text-amber-900 dark:text-amber-200">
            <CircleAlert className="size-4" aria-hidden /> ফলাফলে অসংগতি পাওয়া গেছে
          </h2>
          <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-amber-800 dark:text-amber-200/90">
            সংরক্ষিত ফলাফলে লেখা {formatNumber((review.correct ?? 0) + (review.wrong ?? 0))}টি উত্তর,
            কিন্তু উত্তরপত্রে আপনার দেওয়া উত্তর {formatNumber(sheet.answered + sheet.lost)}টি। এর মধ্যে{" "}
            <b>{formatNumber(sheet.lost)}টি</b> উত্তর সার্ভারে পৌঁছায়নি — জমা দেওয়ার আগে সেগুলো সংরক্ষণ হয়নি।
            নিচের উত্তরপত্রই আপনার দেওয়া উত্তর দেখাচ্ছে; এই অসংগতি ADMIN-কে জানানো হয়েছে।
          </p>
          {recoveredScore !== null ? (
            <p className="mt-1.5 text-[0.75rem] text-amber-800/80 dark:text-amber-200/70">
              উত্তরপত্র অনুযায়ী সম্ভাব্য স্কোর: {formatNumber(recoveredScore)} — এটি অফিসিয়াল স্কোর নয়।
            </p>
          ) : null}
        </div>
      ) : null}

      {!showKey ? (
        <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <h2 className="flex items-center gap-2 text-[0.9375rem] font-semibold text-[var(--text)]">
            <Clock3 className="size-4 text-[var(--brand)]" aria-hidden />
            সঠিক উত্তর ও লিডারবোর্ড প্রকাশের অপেক্ষায়
          </h2>
          <ul className="mt-2 space-y-1.5 text-[0.8125rem] leading-relaxed text-[var(--text-muted)]">
            <li>আপনার নিজের উত্তরপত্র নিচেই আছে — কোন প্রশ্নে কী দিয়েছেন তা এখনই মিলিয়ে নিতে পারেন।</li>
            <li>
              {review.answer_sheet_instant === false
                ? `আপনার ক্লাসের ${formatNumber(review.answer_sheet_pending_attempts ?? 0)} জন এখনো পরীক্ষা দিচ্ছেন — তাঁরা শেষ হলেই সঠিক উত্তর ও ব্যাখ্যা খুলে যাবে।`
                : review.result_release_at
                  ? `${formatDateTime(review.result_release_at)}-এর পর সঠিক উত্তর, ব্যাখ্যা ও লিডারবোর্ড (র‍্যাঙ্কসহ) প্রকাশিত হবে।`
                  : "নির্ধারিত সময়ে সঠিক উত্তর, ব্যাখ্যা ও লিডারবোর্ড প্রকাশিত হবে।"}
            </li>
            <li>লাইভ পরীক্ষার সময় অন্য কারও ফলাফল দেখা যায় না — সবাই একই নিয়মে ফল পায়।</li>
          </ul>
        </div>
      ) : null}

      {/* The answer sheet is available the moment the exam is submitted — the
          answer key appears on it only when the embargo allows (see showKey). */}
      {sheetEnabled && sheetItems.length > 0 ? (
        <AnswerSheet
          items={sheetItems}
          mode="result"
          showKey={showKey}
          flaggedIds={(paper.saved_answers ?? [])
            .filter((answer) => answer.marked_for_review)
            .map((answer) => answer.question_id)}
        />
      ) : null}

      {breakdown}

      {/* Question review with "দেখান" filter dropdown */}
      {showKey && review.items.length > 0 ? (
        <AnswerReview
          items={review.items}
          flaggedIds={(paper.saved_answers ?? [])
            .filter((answer) => answer.marked_for_review)
            .map((answer) => answer.question_id)}
        />
      ) : null}

      <div className="mt-6 flex flex-wrap gap-2">
        {pdfEnabled ? (
          <ButtonLink href={`/results/${attemptId}/sheet`} size="md">
            <FileDown className="size-3.5" aria-hidden />
            PDF ডাউনলোড
          </ButtonLink>
        ) : null}
        {showKey ? (
          <ButtonLink href="/leaderboard" size="md" variant="secondary">
            <Trophy className="size-3.5" aria-hidden />
            লিডারবোর্ড
          </ButtonLink>
        ) : null}
        <ButtonLink href="/practice" size="md">
          <RotateCcw className="size-3.5" aria-hidden />
          আবার অনুশীলন
        </ButtonLink>
        <ButtonLink href="/analytics" variant="secondary" size="md">
          <Trophy className="size-3.5" aria-hidden />
          বিশ্লেষণ দেখুন
        </ButtonLink>
        <ButtonLink href="/dashboard" variant="ghost" size="md">
          ড্যাশবোর্ড
        </ButtonLink>
      </div>

      <div className="mt-4 pb-6">
        <Progress value={review.total_marks ? ((review.score ?? 0) / review.total_marks) * 100 : 0} />
      </div>
    </div>
  );
}
