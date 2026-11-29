import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BarChart3, Info, TrendingUp } from "lucide-react";
import { PageHeader } from "@/components/dashboard/dashboard-shell";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { getCurrentUser } from "@/lib/auth";
import { getServerClient } from "@/lib/supabase/server";
import { listCourses } from "@/lib/queries";
import { formatDateTime, formatNumber, formatPercent } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "আমার পারফরম্যান্স" };

/**
 * The student's own performance, inside the routine/exam group.
 *
 * It calls `jh_my_performance(course)` — which takes NO user id and reads
 * `auth.uid()` itself — so there is no parameter to tamper with and no way to
 * read another student's numbers. Only RELEASED results are counted: an
 * unreleased result is not the student's to see yet, and showing it here would
 * leak it before the exam's release time.
 *
 * Every number is measured. Where there is nothing to measure the page says so
 * instead of drawing an empty chart.
 */

type MyPerformance = {
  attempts: number;
  avg_score: number | null;
  best_score: number | null;
  avg_accuracy: number | null;
  released_results: number;
  topics: { topic_id: string; title: string; answered: number; correct: number; accuracy: number }[];
  exams: {
    id: string;
    title_bn: string;
    starts_at: string;
    total_marks: number;
    score: number | null;
    accuracy: number | null;
    submitted_at: string | null;
    is_released: boolean | null;
    rank: number | null;
  }[];
  routine: { done: number; recorded: number; minutes: number } | null;
};

export default async function MyPerformancePage({
  searchParams,
}: {
  searchParams?: Promise<{ course?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const params = searchParams ? await searchParams : undefined;
  const courses = await listCourses();
  const course = courses.find((entry) => entry.id === params?.course) ?? courses[0];
  const supabase = await getServerClient();

  let data: MyPerformance | null = null;
  if (supabase && course) {
    const { data: result, error } = await supabase.rpc("jh_my_performance", { p_course_id: course.id });
    if (!error && result) data = result as unknown as MyPerformance;
  }

  const hasData = (data?.attempts ?? 0) > 0;
  const weakTopics = (data?.topics ?? []).filter((topic) => Number(topic.accuracy) < 60);

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4">
      <PageHeader
        eyebrow="আমার পারফরম্যান্স"
        title={course?.title_bn ?? "পারফরম্যান্স"}
        description="আপনার নিজের পরীক্ষার ফলাফল ও রুটিন অগ্রগতি — শুধু প্রকাশিত ফলাফল গণনা করা হয়।"
      />

      {courses.length > 1 ? (
        <div className="flex flex-wrap gap-1.5">
          {courses.map((entry) => (
            <Link
              key={entry.id}
              href={`/my-performance?course=${entry.id}`}
              className={`rounded-lg border px-2.5 py-1 text-[0.6875rem] font-semibold transition ${
                entry.id === course?.id
                  ? "border-[var(--brand)] bg-[var(--brand)] text-white"
                  : "border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--brand)]/40"
              }`}
            >
              {entry.title_bn}
            </Link>
          ))}
        </div>
      ) : null}

      {!hasData ? (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-10 text-center">
          <BarChart3 className="size-7 text-[var(--text-subtle)]" aria-hidden />
          <p className="text-[0.875rem] font-semibold text-[var(--text)]">এখনো কোনো পরীক্ষা দেননি</p>
          <p className="max-w-sm text-[0.75rem] text-[var(--text-muted)]">
            একটি পরীক্ষা দিলে এখানে আপনার নম্বর, নির্ভুলতা, দুর্বল টপিক আর রুটিন অগ্রগতি দেখাবে।
          </p>
          <ButtonLink size="sm" href="/exams" className="mt-1">
            পরীক্ষা দেখুন
          </ButtonLink>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ["পরীক্ষা", formatNumber(data!.attempts)],
              ["গড় নম্বর", data!.avg_score === null ? "—" : formatNumber(Number(data!.avg_score))],
              ["সর্বোচ্চ", data!.best_score === null ? "—" : formatNumber(Number(data!.best_score))],
              ["গড় নির্ভুলতা", data!.avg_accuracy === null ? "—" : formatPercent(Number(data!.avg_accuracy))],
            ].map(([label, value]) => (
              <div key={label} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
                <p className="text-[0.625rem] text-[var(--text-subtle)]">{label}</p>
                <p className="text-[1.125rem] font-extrabold text-[var(--text)]">{value}</p>
              </div>
            ))}
          </div>

          {data!.routine && data!.routine.recorded > 0 ? (
            <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">রুটিন অগ্রগতি</h2>
              <p className="mt-0.5 text-[0.6875rem] text-[var(--text-muted)]">
                {formatNumber(data!.routine.done)} দিন সম্পন্ন · {formatNumber(data!.routine.recorded)} দিন নথিভুক্ত ·{" "}
                {formatNumber(data!.routine.minutes)} মিনিট পড়েছেন
              </p>
            </section>
          ) : (
            <p className="flex items-start gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-[0.6875rem] text-[var(--text-muted)]">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              রুটিনে এখনো কোনো দিন সম্পন্ন হিসেবে চিহ্নিত করেননি — রুটিন পেজ থেকে টিক দিলে এখানে দেখাবে।
            </p>
          )}

          <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
            <div className="border-b border-[var(--border)] px-3 py-2.5">
              <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">পরীক্ষার ফলাফল</h2>
              <p className="text-[0.625rem] text-[var(--text-subtle)]">
                শুধু প্রকাশিত ফলাফল দেখা যায় — বাকিগুলো প্রকাশের পর দেখাবে।
              </p>
            </div>
            <ul className="divide-y divide-[var(--border)]">
              {(data!.exams ?? []).map((exam) => (
                <li key={exam.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-[0.8125rem] font-semibold text-[var(--text)]">{exam.title_bn}</p>
                    <p className="text-[0.625rem] text-[var(--text-subtle)]">
                      {formatDateTime(exam.starts_at)}
                      {exam.submitted_at ? ` · জমা ${formatDateTime(exam.submitted_at)}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {exam.is_released ? (
                      <>
                        <Badge tone="success">
                          {exam.score === null ? "—" : formatNumber(Number(exam.score))} /{" "}
                          {formatNumber(Number(exam.total_marks))}
                        </Badge>
                        {exam.rank ? <Badge tone="brand">র‍্যাংক {formatNumber(exam.rank)}</Badge> : null}
                      </>
                    ) : (
                      <Badge tone="neutral">ফলাফল এখনো প্রকাশিত হয়নি</Badge>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="flex items-center gap-1.5">
              <TrendingUp className="size-3.5 text-[var(--brand)]" aria-hidden />
              <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">টপিকভিত্তিক অবস্থা</h2>
            </div>
            {(data!.topics ?? []).length === 0 ? (
              <p className="mt-1.5 text-[0.6875rem] text-[var(--text-muted)]">
                টপিকভিত্তিক হিসাবের জন্য অন্তত ৩টি উত্তর প্রয়োজন — এখনো যথেষ্ট নয়।
              </p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {data!.topics.slice(0, 12).map((topic) => {
                  const weak = weakTopics.some((entry) => entry.topic_id === topic.topic_id);
                  return (
                    <li key={topic.topic_id}>
                      <div className="flex items-center justify-between gap-2 text-[0.6875rem]">
                        <span className="truncate text-[var(--text)]">{topic.title}</span>
                        <span className={weak ? "font-semibold text-amber-600" : "text-[var(--text-muted)]"}>
                          {formatPercent(Number(topic.accuracy))} ({formatNumber(topic.correct)}/{formatNumber(topic.answered)})
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                        <div
                          className={`h-full rounded-full ${weak ? "bg-amber-500" : "bg-emerald-500"}`}
                          style={{ width: `${Math.min(100, Number(topic.accuracy))}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {weakTopics.length > 0 ? (
              <p className="mt-2 rounded-lg bg-[var(--brand-soft)] px-2.5 py-1.5 text-[0.6875rem] text-[var(--brand)]">
                {weakTopics.length}টি টপিকে নির্ভুলতা ৬০%-এর নিচে — রুটিন ম্যানেজারে এই টপিকগুলো বেশি দিন রাখুন।
              </p>
            ) : null}
          </section>
        </>
      )}
    </div>
  );
}
