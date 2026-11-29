"use client";

import * as React from "react";
import {
  BarChart3, BookOpen, Download, FileText, Info, Layers, Lightbulb,
  ListChecks, RefreshCcw, TrendingUp, Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { formatDateTime, formatNumber, formatPercent } from "@/lib/format";
import { Kpi, Notice } from "@/components/admin/exam-ui";
import { CourseSelector, useCoursePlan, type CourseOption } from "@/components/admin/course-context";
import type { AnalyticsPayload } from "@/lib/analytics/types";

/**
 * Performance & Analytics.
 *
 * Two visual languages on purpose, because conflating them is how dashboards
 * become untrustworthy:
 *
 *   • Measured — counters, tables and the accuracy bars. Each is a direct
 *     aggregate of stored rows and is labelled with its denominator.
 *   • Rule-based — the recommendation cards, under a heading that says these
 *     are rules with thresholds, never predictions.
 *
 * There is no chart drawn from anything other than a real series. Where a
 * series would be empty the panel says why instead of drawing a flat line.
 */

type ReportType = "students" | "topics" | "exams" | "routine" | "recommendations";

const REPORTS: { key: ReportType; label: string; hint: string }[] = [
  { key: "students", label: "শিক্ষার্থী রিপোর্ট", hint: "প্রতি শিক্ষার্থীর নম্বর, নির্ভুলতা, রুটিন অগ্রগতি" },
  { key: "topics", label: "টপিক রিপোর্ট", hint: "প্রশ্নভিত্তিক নির্ভুলতা ও রুটিন কভারেজ" },
  { key: "exams", label: "পরীক্ষা রিপোর্ট", hint: "অংশগ্রহণ, গড় নম্বর, পাসের হার" },
  { key: "routine", label: "রুটিন রিপোর্ট", hint: "প্ল্যানভিত্তিক সম্পন্নতা ও অনুসরণ" },
  { key: "recommendations", label: "সুপারিশ রিপোর্ট", hint: "নিয়মভিত্তিক পর্যবেক্ষণ ও করণীয়" },
];

const SEVERITY_TONE: Record<string, "danger" | "warning" | "info" | "success"> = {
  critical: "danger",
  warning: "warning",
  info: "info",
  positive: "success",
};

const SEVERITY_LABEL: Record<string, string> = {
  critical: "জরুরি",
  warning: "সতর্কতা",
  info: "তথ্য",
  positive: "ইতিবাচক",
};

type Tab = "overview" | "students" | "topics" | "exams" | "routine" | "advice";

export function PerformanceDashboard({
  courses,
  initialCourseId,
}: {
  courses: CourseOption[];
  initialCourseId: string;
}) {
  const course = useCoursePlan({ courses, defaultCourseId: initialCourseId });
  const [payload, setPayload] = React.useState<AnalyticsPayload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<Tab>("overview");
  const [report, setReport] = React.useState<ReportType | null>(null);

  const load = React.useCallback(async (courseId: string, planId: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams({ courseId });
      if (planId) query.set("planId", planId);
      const response = await fetch(`/api/admin/performance?${query.toString()}`, { cache: "no-store" });
      const data = (await response.json()) as AnalyticsPayload & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "অ্যানালিটিক্স লোড করা যায়নি।");
      setPayload(data);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "অ্যানালিটিক্স লোড করা যায়নি।");
      setPayload(null);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (course.courseId) void load(course.courseId, course.planId);
  }, [course.courseId, course.planId, load]);

  const totals = payload?.totals;
  const students = payload?.students ?? [];
  const topics = payload?.topics ?? [];
  const exams = payload?.exams ?? [];
  const plans = payload?.plans ?? [];
  const health = payload?.health;
  const recommendations = payload?.recommendations ?? [];

  const download = (type: ReportType) => {
    const query = new URLSearchParams({ courseId: course.courseId, type });
    if (course.planId) query.set("planId", course.planId);
    // A programmatic anchor: navigating by assignment to window.location trips
    // the compiler's "cannot modify an external value" rule.
    const link = document.createElement("a");
    link.href = `/api/admin/performance/export?${query.toString()}`;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const printQuery = new URLSearchParams({ course: course.courseId });
  if (course.planId) printQuery.set("plan", course.planId);

  return (
    <div className="mx-auto w-full max-w-[1500px] space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
            <BarChart3 className="size-5" aria-hidden />
          </span>
          <div>
            <h1 className="text-[1.25rem] font-bold leading-tight tracking-[-0.02em] text-[var(--text)] sm:text-[1.5rem]">
              পারফরম্যান্স ও অ্যানালিটিক্স
            </h1>
            <p className="mt-0.5 text-pretty text-[0.75rem] text-[var(--text-muted)]">
              প্রতিটি সংখ্যা বাস্তব পরীক্ষার প্রচেষ্টা, ফলাফল ও রুটিন অগ্রগতি থেকে — কোনো নমুনা বা অনুমান নয়।
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => void load(course.courseId, course.planId)} loading={loading}>
            <RefreshCcw className="size-3.5" aria-hidden /> রিফ্রেশ
          </Button>
          <ButtonLink size="sm" variant="outline" href={`/admin/performance/report?${printQuery.toString()}`}>
            <FileText className="size-3.5" aria-hidden /> রিপোর্ট (PDF)
          </ButtonLink>
          <Button size="sm" onClick={() => setReport("students")} disabled={loading}>
            <Download className="size-3.5" aria-hidden /> CSV ডাউনলোড
          </Button>
        </div>
      </div>

      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <CourseSelector courses={courses} value={course.courseId} onChange={course.setCourse} />
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">রুটিন প্ল্যান (ঐচ্ছিক)</span>
            <select
              value={course.planId ?? "all"}
              onChange={(event) => course.setPlan(event.target.value === "all" ? null : event.target.value)}
              className="h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-[0.8125rem] text-[var(--text)] outline-none focus:border-[var(--brand)]"
            >
              <option value="all">সব প্ল্যান</option>
              {plans.map((plan) => (
                <option key={plan.plan_id} value={plan.plan_id}>
                  {plan.plan_title}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {error ? <Notice tone="error">{error}</Notice> : null}

      {loading && !payload ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="h-14 animate-pulse rounded-2xl bg-[var(--surface-muted)]" />
          ))}
        </div>
      ) : null}

      {payload ? (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Kpi icon={<Users className="size-4" aria-hidden />} value={formatNumber(totals?.students ?? 0)} label="শিক্ষার্থী (প্রচেষ্টা আছে)" />
            <Kpi icon={<BookOpen className="size-4" aria-hidden />} value={formatNumber(totals?.attempts ?? 0)} label="জমা দেওয়া পরীক্ষা" tone="accent" />
            <Kpi icon={<ListChecks className="size-4" aria-hidden />} value={formatNumber(totals?.answered ?? 0)} label="পর্যালোচিত উত্তর" tone="info" />
            <Kpi
              icon={<TrendingUp className="size-4" aria-hidden />}
              value={totals?.accuracy === null || totals?.accuracy === undefined ? "—" : formatPercent(totals.accuracy)}
              label="সামগ্রিক নির্ভুলতা"
              tone="success"
            />
            <Kpi
              icon={<BarChart3 className="size-4" aria-hidden />}
              value={health?.score === null || health?.score === undefined ? "—" : formatPercent(health.score)}
              label="কোর্স স্কোর"
              tone="brand"
            />
            <Kpi icon={<Layers className="size-4" aria-hidden />} value={formatNumber(totals?.plans ?? 0)} label="রুটিন প্ল্যান" tone="warning" />
          </div>

          {/* the honest empty state */}
          {(totals?.answered ?? 0) === 0 && (totals?.attempts ?? 0) === 0 ? (
            <Notice tone="info">
              এই কোর্সে এখনো কোনো পরীক্ষার উত্তর জমা পড়েনি। শিক্ষার্থীরা পরীক্ষা দিলে সব সংখ্যা এখানে স্বয়ংক্রিয়ভাবে
              দেখাবে — কোনো নমুনা তথ্য দেখানো হচ্ছে না।
            </Notice>
          ) : null}

          <div className="flex gap-1 overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1">
            {([
              ["overview", "সারসংক্ষেপ", BarChart3],
              ["students", `শিক্ষার্থী (${students.length})`, Users],
              ["topics", `টপিক (${topics.length})`, BookOpen],
              ["exams", `পরীক্ষা (${exams.length})`, ListChecks],
              ["routine", `রুটিন (${plans.length})`, Layers],
              ["advice", `সুপারিশ (${recommendations.length})`, Lightbulb],
            ] as const).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-[0.75rem] font-semibold transition",
                  tab === key
                    ? "bg-[var(--brand)] text-white shadow-sm"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]",
                )}
              >
                <Icon className="size-3.5" aria-hidden /> {label}
              </button>
            ))}
          </div>

          {tab === "overview" ? (
            <div className="grid gap-3 lg:grid-cols-2">
              <Panel title="কোর্স স্কোরের উপাদান" hint="ভারযুক্ত গড় — শুধু যে উপাদানগুলো মাপা যায় সেগুলোই গণনায় আসে">
                {health && health.components.length > 0 ? (
                  <ul className="space-y-2">
                    {health.components.map((component) => (
                      <li key={component.label}>
                        <div className="flex items-center justify-between text-[0.6875rem]">
                          <span className="font-medium text-[var(--text)]">{component.label}</span>
                          <span className="text-[var(--text-muted)]">
                            {component.value === null ? "মাপা যায়নি" : formatPercent(component.value)} · ওজন{" "}
                            {Math.round(component.weight * 100)}%
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                          <div
                            className="h-full rounded-full bg-[var(--brand)]"
                            style={{ width: `${Math.min(100, component.value ?? 0)}%` }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[0.75rem] text-[var(--text-muted)]">স্কোর গণনার মতো কোনো ডেটা নেই।</p>
                )}
              </Panel>

              <Panel title="সর্বশেষ পরীক্ষাগুলোর ফল" hint="প্রকৃত অংশগ্রহণ থেকে">
                {exams.filter((exam) => exam.submitted > 0).length === 0 ? (
                  <p className="text-[0.75rem] text-[var(--text-muted)]">কোনো পরীক্ষায় কেউ অংশ নেয়নি।</p>
                ) : (
                  <ul className="space-y-2">
                    {exams
                      .filter((exam) => exam.submitted > 0)
                      .slice(0, 6)
                      .map((exam) => (
                        <li key={exam.schedule_id}>
                          <div className="flex items-center justify-between gap-2 text-[0.6875rem]">
                            <span className="truncate font-medium text-[var(--text)]">{exam.title_bn}</span>
                            <span className="shrink-0 text-[var(--text-muted)]">
                              {formatNumber(exam.submitted)} জমা · {formatPercent(exam.avg_accuracy ?? 0)}
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                            <div
                              className="h-full rounded-full bg-emerald-500"
                              style={{ width: `${Math.min(100, exam.avg_accuracy ?? 0)}%` }}
                            />
                          </div>
                        </li>
                      ))}
                  </ul>
                )}
              </Panel>
            </div>
          ) : null}

          {tab === "students" ? (
            <Table
              head={["শিক্ষার্থী", "জমা", "গড় নম্বর", "সর্বোচ্চ", "নির্ভুলতা", "রুটিন", "সর্বশেষ"]}
              empty="কোনো শিক্ষার্থী পরীক্ষা দেয়নি।"
              rows={students.map((row) => [
                <span key="n" className="font-semibold text-[var(--text)]">{row.full_name}</span>,
                formatNumber(row.submitted),
                row.avg_score === null ? "—" : formatNumber(row.avg_score),
                row.best_score === null ? "—" : formatNumber(row.best_score),
                row.avg_accuracy === null ? "—" : formatPercent(row.avg_accuracy),
                `${formatNumber(row.routine_days_done)}/${formatNumber(row.routine_days_total)}`,
                row.last_attempt_at ? formatDateTime(row.last_attempt_at) : "—",
              ])}
            />
          ) : null}

          {tab === "topics" ? (
            <Table
              head={["টপিক", "বিষয়", "উত্তর", "সঠিক", "নির্ভুলতা", "শিক্ষার্থী", "রুটিন দিন"]}
              empty="কোনো উত্তর পর্যালোচিত হয়নি — টপিকভিত্তিক সংখ্যা তৈরি করা সম্ভব নয়।"
              rows={topics.map((row) => [
                <span key="t" className="font-semibold text-[var(--text)]">{row.topic_title}</span>,
                row.subject_title,
                formatNumber(row.answered),
                formatNumber(row.correct),
                <span key="a" className={cn("font-semibold", row.accuracy < 60 ? "text-red-600" : "text-emerald-600")}>
                  {formatPercent(row.accuracy)}
                </span>,
                formatNumber(row.students),
                formatNumber(row.routine_days),
              ])}
            />
          ) : null}

          {tab === "exams" ? (
            <Table
              head={["পরীক্ষা", "অবস্থা", "অংশগ্রহণ", "জমা", "গড় নম্বর", "নির্ভুলতা", "পাসের হার", "গড় সময়"]}
              empty="এই কোর্সে কোনো পরীক্ষা নেই।"
              rows={exams.map((row) => [
                <span key="t" className="font-semibold text-[var(--text)]">{row.title_bn}</span>,
                row.status,
                formatNumber(row.participants),
                formatNumber(row.submitted),
                row.avg_score === null ? "—" : formatNumber(row.avg_score),
                row.avg_accuracy === null ? "—" : formatPercent(row.avg_accuracy),
                row.pass_rate === null ? "—" : formatPercent(row.pass_rate),
                row.avg_duration_seconds === null
                  ? "—"
                  : `${Math.round(row.avg_duration_seconds / 60)} মিনিট`,
              ])}
            />
          ) : null}

          {tab === "routine" ? (
            <Table
              head={["প্ল্যান", "অবস্থা", "মোট দিন", "নথিভুক্ত", "সম্পন্ন", "সম্পন্নতা", "অনুসরণ", "শিক্ষার্থী"]}
              empty="এই কোর্সে কোনো রুটিন প্ল্যান নেই।"
              rows={plans.map((row) => [
                <span key="t" className="font-semibold text-[var(--text)]">{row.plan_title}</span>,
                row.plan_status,
                formatNumber(row.total_days),
                formatNumber(row.recorded_days),
                formatNumber(row.completed_days),
                row.completion === null ? "—" : formatPercent(row.completion),
                <span key="a" className={cn("font-semibold", (row.adoption ?? 0) < 40 ? "text-amber-600" : "text-emerald-600")}>
                  {row.adoption === null ? "—" : formatPercent(row.adoption)}
                </span>,
                formatNumber(row.students),
              ])}
            />
          ) : null}

          {tab === "advice" ? (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
              <div className="border-b border-[var(--border)] px-3 py-2.5">
                <div className="flex items-center gap-1.5">
                  <Lightbulb className="size-3.5 text-[var(--brand)]" aria-hidden />
                  <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">নিয়মভিত্তিক সুপারিশ</h2>
                </div>
                <p className="mt-0.5 text-[0.6875rem] text-[var(--text-muted)]">
                  এগুলো অনুমান নয় — প্রতিটি লাইন একটি নির্দিষ্ট থ্রেশহোল্ড পেরোনোর ফল, এবং মান ও থ্রেশহোল্ড দুটোই দেখানো হচ্ছে।
                </p>
              </div>
              <ul className="divide-y divide-[var(--border)]">
                {recommendations.map((row) => (
                  <li key={`${row.rule}-${row.title}`} className="flex items-start gap-2 px-3 py-2.5">
                    <Badge tone={SEVERITY_TONE[row.severity] ?? "neutral"}>{SEVERITY_LABEL[row.severity]}</Badge>
                    <div className="min-w-0 flex-1">
                      <p className="text-[0.8125rem] font-semibold text-[var(--text)]">{row.title}</p>
                      <p className="mt-0.5 text-[0.6875rem] text-[var(--text-muted)]">{row.detail}</p>
                      <p className="mt-0.5 text-[0.625rem] text-[var(--text-subtle)]">
                        {row.measured ? `মাপা মান: ${row.measured.value}${row.measured.unit}` : "মাপা মান নেই"}
                        {row.threshold !== null ? ` · থ্রেশহোল্ড: ${row.threshold}` : ""}
                      </p>
                      <p className="mt-1 text-[0.6875rem] font-medium text-[var(--brand)]">→ {row.action}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}

      {/* report picker */}
      {report ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#0f0c2e]/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="w-full max-w-lg overflow-hidden rounded-t-3xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl sm:rounded-3xl">
            <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
              <div>
                <h2 className="text-[0.875rem] font-bold text-[var(--text)]">কোন রিপোর্ট ডাউনলোড করবেন?</h2>
                <p className="text-[0.6875rem] text-[var(--text-muted)]">CSV — এক্সেলে খুলবে, বাংলা লেখা ঠিক থাকবে</p>
              </div>
              <button
                type="button"
                onClick={() => setReport(null)}
                className="rounded-lg p-1 text-[var(--text-subtle)] hover:bg-[var(--surface-muted)]"
                aria-label="বন্ধ করুন"
              >
                ✕
              </button>
            </div>
            <ul className="divide-y divide-[var(--border)]">
              {REPORTS.map((entry) => (
                <li key={entry.key}>
                  <button
                    type="button"
                    onClick={() => {
                      download(entry.key);
                      setReport(null);
                    }}
                    className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left hover:bg-[var(--surface-muted)]"
                  >
                    <span className="min-w-0">
                      <span className="block text-[0.8125rem] font-semibold text-[var(--text)]">{entry.label}</span>
                      <span className="block text-[0.625rem] text-[var(--text-muted)]">{entry.hint}</span>
                    </span>
                    <Download className="size-4 shrink-0 text-[var(--brand)]" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Panel({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
      <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">{title}</h2>
      <p className="mb-2 text-[0.625rem] text-[var(--text-subtle)]">{hint}</p>
      {children}
    </div>
  );
}

function Table({
  head,
  rows,
  empty,
}: {
  head: string[];
  rows: React.ReactNode[][];
  empty: string;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
      {rows.length === 0 ? (
        <div className="flex flex-col items-center gap-1 px-4 py-8 text-center">
          <Info className="size-6 text-[var(--text-subtle)]" aria-hidden />
          <p className="text-[0.75rem] text-[var(--text-muted)]">{empty}</p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-[0.75rem]">
            <thead className="bg-[var(--surface-muted)] text-[0.625rem] uppercase tracking-wide text-[var(--text-subtle)]">
              <tr>
                {head.map((label) => (
                  <th key={label} className="whitespace-nowrap px-3 py-2 font-semibold">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rows.map((row, index) => (
                <tr key={index} className="text-[var(--text-muted)]">
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className="whitespace-nowrap px-3 py-2">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
