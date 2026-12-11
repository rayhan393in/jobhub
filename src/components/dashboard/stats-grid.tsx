"use client";

import {
  BadgeCheck,
  CalendarCheck2,
  ClipboardList,
  CircleX,
  Target,
  TrendingUp,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { formatNumber } from "@/lib/format";
import type { StudentAnalytics } from "@/lib/types";
import { useTodayRoutineProgress } from "./today-routine-progress";

/**
 * Six honest, student-specific dashboard metrics. Today's routine card reads
 * the shared optimistic progress context, so its count/percentage cannot drift
 * from either the hero or the full routine below.
 */
export function StatsGrid({ summary }: { summary: StudentAnalytics["summary"] | undefined }) {
  const {
    summary: routine,
    sourceAvailable: routineSourceAvailable,
    progressAvailable: routineProgressAvailable,
  } = useTodayRoutineProgress();

  const hasReleasedResults = Boolean(summary && summary.released > 0);
  const routineValue = !routineSourceAvailable
    ? "—"
    : routine.total === 0
      ? "০"
      : routineProgressAvailable && routine.done !== null
        ? `${formatNumber(routine.done)} / ${formatNumber(routine.total)}`
        : `— / ${formatNumber(routine.total)}`;
  const routineHint = !routineSourceAvailable
    ? "রুটিনের তথ্য অনুপলব্ধ"
    : routine.total === 0
      ? "রুটিন নির্ধারিত হয়নি"
      : routineProgressAvailable && routine.percentage !== null
        ? `${formatNumber(routine.percentage)}% · আজকের নির্ধারিত ইউনিট থেকে`
        : `${formatNumber(routine.total)}টি নির্ধারিত ইউনিট · সম্পন্নতার তথ্য অনুপলব্ধ`;

  const cards = [
    {
      label: "আজকের রুটিন",
      value: routineValue,
      hint: routineHint,
      icon: CalendarCheck2,
      tone: "border-violet-200/80 from-violet-50 to-indigo-100/70 dark:border-violet-400/20 dark:from-violet-500/15 dark:to-indigo-500/10",
      iconBg: "bg-violet-600",
      num: "text-violet-950 dark:text-violet-100",
      routine: true,
    },
    {
      label: "মোট পরীক্ষা",
      value: summary ? formatNumber(summary.attempts) : "—",
      hint: summary ? `${formatNumber(summary.released)}টি ফলাফল প্রকাশিত` : "পরীক্ষার তথ্য অনুপলব্ধ",
      icon: ClipboardList,
      tone: "border-indigo-200/70 from-indigo-50 to-indigo-100/60 dark:border-indigo-500/20 dark:from-indigo-500/10 dark:to-indigo-500/5",
      iconBg: "bg-indigo-600",
      num: "text-indigo-950 dark:text-indigo-100",
      routine: false,
    },
    {
      label: "গড় নম্বর",
      value: hasReleasedResults ? formatNumber(summary?.avg_score) : "—",
      hint: hasReleasedResults ? "প্রকাশিত ফলাফলের গড়" : "প্রকাশিত ফলাফল নেই",
      icon: TrendingUp,
      tone: "border-sky-200/70 from-sky-50 to-sky-100/60 dark:border-sky-500/20 dark:from-sky-500/10 dark:to-sky-500/5",
      iconBg: "bg-sky-600",
      num: "text-sky-950 dark:text-sky-100",
      routine: false,
    },
    {
      label: "গড় সঠিকতা",
      value: hasReleasedResults ? `${formatNumber(summary?.avg_accuracy)}%` : "—",
      hint: hasReleasedResults ? "প্রকাশিত ফলাফলের উত্তর থেকে" : "প্রকাশিত ফলাফল নেই",
      icon: Target,
      tone: "border-emerald-200/70 from-emerald-50 to-emerald-100/60 dark:border-emerald-500/20 dark:from-emerald-500/10 dark:to-emerald-500/5",
      iconBg: "bg-emerald-600",
      num: "text-emerald-950 dark:text-emerald-100",
      routine: false,
    },
    {
      label: "সঠিক উত্তর",
      value: hasReleasedResults ? formatNumber(summary?.correct) : "—",
      hint: hasReleasedResults ? "প্রকাশিত পরীক্ষায় সঠিক" : "প্রকাশিত ফলাফল নেই",
      icon: BadgeCheck,
      tone: "border-teal-200/70 from-teal-50 to-teal-100/60 dark:border-teal-500/20 dark:from-teal-500/10 dark:to-teal-500/5",
      iconBg: "bg-teal-600",
      num: "text-teal-950 dark:text-teal-100",
      routine: false,
    },
    {
      label: "ভুল উত্তর",
      value: hasReleasedResults ? formatNumber(summary?.wrong) : "—",
      hint: hasReleasedResults ? "প্রকাশিত পরীক্ষায় ভুল" : "প্রকাশিত ফলাফল নেই",
      icon: CircleX,
      tone: "border-rose-200/70 from-rose-50 to-rose-100/60 dark:border-rose-500/20 dark:from-rose-500/10 dark:to-rose-500/5",
      iconBg: "bg-rose-600",
      num: "text-rose-950 dark:text-rose-100",
      routine: false,
    },
  ];

  return (
    <section className="mt-5" aria-labelledby="dashboard-metrics-heading">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div>
          <p className="text-[0.625rem] font-extrabold uppercase tracking-[0.14em] text-[var(--brand)]">বাস্তব রেকর্ড</p>
          <h2 id="dashboard-metrics-heading" className="mt-0.5 font-bangla text-[1rem] font-extrabold text-[var(--text)] sm:text-[1.125rem]">
            অগ্রগতি এক নজরে
          </h2>
        </div>
        <p className="text-[0.6875rem] font-medium text-[var(--text-subtle)]">
          শুধু আপনার নির্ধারিত রুটিন ও প্রকাশিত ফলাফলের তথ্য
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3 xl:grid-cols-6">
        {cards.map((card) => {
          const Icon = card.icon;
          const showRoutineProgress = card.routine
            && routineSourceAvailable
            && routine.total > 0
            && routineProgressAvailable
            && routine.done !== null
            && routine.percentage !== null;
          return (
            <article
              key={card.label}
              className={cn("min-w-0 rounded-2xl border bg-gradient-to-br p-3 shadow-[0_8px_24px_-22px_rgba(36,27,99,0.5)] transition-shadow hover:shadow-[0_12px_28px_-22px_rgba(36,27,99,0.45)] sm:p-3.5", card.tone)}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 whitespace-normal break-words font-bangla text-[0.75rem] font-bold leading-relaxed text-[var(--text-muted)] sm:text-[0.8125rem]">
                  {card.label}
                </p>
                <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg text-white shadow-sm", card.iconBg)}>
                  <Icon className="size-3.5" aria-hidden />
                </span>
              </div>
              <p className={cn("mt-2 break-words text-[1.25rem] font-extrabold tabular-nums leading-tight sm:text-[1.375rem] 2xl:text-[1.5rem]", card.num)}>
                {card.value}
              </p>
              <p className="mt-1 min-h-[2.4em] whitespace-normal break-words font-bangla text-[0.6875rem] font-medium leading-relaxed text-[var(--text-subtle)]">
                {card.hint}
              </p>
              {showRoutineProgress ? (
                <div
                  className="mt-2 h-1.5 overflow-hidden rounded-full bg-violet-200/80 dark:bg-violet-950/70"
                  role="progressbar"
                  aria-label="আজকের নির্ধারিত ইউনিটের অগ্রগতি"
                  aria-valuemin={0}
                  aria-valuemax={routine.total}
                  aria-valuenow={routine.done ?? 0}
                >
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-violet-600 to-indigo-500 transition-[width] duration-300"
                    style={{ width: `${routine.percentage}%` }}
                  />
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}
