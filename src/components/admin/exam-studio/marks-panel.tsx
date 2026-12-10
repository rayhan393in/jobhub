"use client";

import * as React from "react";
import { CircleCheck, Scale, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/cn";
import { marksProgress, splitMarks } from "@/lib/exams/dual-mode";
import type { DraftSection, Subject } from "./types";

/**
 * Marks split + live progress.
 *
 * Two ways to fill the same number, because both are legitimate admin habits:
 * type each subject's marks, or press "সমান ভাগ" and adjust. The progress bar
 * is the contract: it is green only when the parts sum to the paper's total,
 * and the generate button is disabled with the real remaining number otherwise.
 *
 * The split is a question count too — one question carries one mark everywhere
 * in this platform — so the same numbers drive the paper builder.
 */
export function MarksPanel({
  sections,
  subjects,
  totalMarks,
  onTotalChange,
  onChange,
  onEvenSplit,
  disabled,
}: {
  sections: DraftSection[];
  subjects: Subject[];
  totalMarks: number;
  onTotalChange: (value: number) => void;
  onChange: (subjectId: string, count: number) => void;
  onEvenSplit: () => void;
  disabled?: boolean;
}) {
  const marks = marksProgress(
    sections.map((section) => section.count),
    totalMarks,
  );

  const titleOf = (subjectId: string) =>
    subjects.find((subject) => subject.id === subjectId)?.title_bn ?? "বিষয়";

  const even = React.useMemo(() => splitMarks(totalMarks, sections.length), [totalMarks, sections.length]);

  return (
    <div className="space-y-2.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-[0.8125rem] font-bold text-[var(--text)]">নম্বর বণ্টন</h3>
          <p className="text-[0.625rem] text-[var(--text-subtle)]">
            ১ প্রশ্ন = ১ নম্বর · অংশগুলোর যোগফল মোট নম্বরের সমান হতে হবে
          </p>
        </div>
        <div className="flex items-end gap-1.5">
          <label className="flex flex-col gap-0.5">
            <span className="text-[0.5625rem] font-semibold text-[var(--text-subtle)]">মোট নম্বর</span>
            <input
              type="number"
              min={1}
              max={200}
              value={totalMarks}
              onChange={(event) => onTotalChange(Math.max(1, Math.min(200, Number(event.target.value) || 0)))}
              disabled={disabled}
              className="h-8 w-20 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[0.75rem] font-semibold tabular-nums text-[var(--text)] outline-none focus:border-[var(--brand)]"
            />
          </label>
          <button
            type="button"
            onClick={onEvenSplit}
            disabled={disabled || sections.length === 0}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] px-2 text-[0.625rem] font-semibold text-[var(--text-muted)] transition hover:border-[var(--brand)]/50 hover:text-[var(--brand)] disabled:opacity-50"
          >
            <Scale className="size-3" aria-hidden /> সমান ভাগ
          </button>
        </div>
      </div>

      {/* progress */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[0.625rem] font-semibold">
          <span className={marks.valid ? "text-emerald-600 dark:text-emerald-400" : "text-[var(--text-muted)]"}>
            বরাদ্দ {marks.sum} / {marks.target}
          </span>
          {marks.valid ? (
            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
              <CircleCheck className="size-3" aria-hidden /> যোগফল ঠিক
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
              <TriangleAlert className="size-3" aria-hidden />
              {marks.remaining > 0 ? `${marks.remaining} নম্বর বাকি` : `${Math.abs(marks.remaining)} নম্বর বেশি`}
            </span>
          )}
        </div>
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={marks.target}
          aria-valuenow={Math.min(marks.sum, marks.target)}
          aria-label="নম্বর বণ্টনের অগ্রগতি"
          className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-muted)]"
        >
          <div
            className={cn(
              "h-full rounded-full transition-[width]",
              marks.valid ? "bg-emerald-500" : marks.sum > marks.target ? "bg-red-500" : "bg-[var(--brand)]",
            )}
            style={{ width: `${marks.percent}%` }}
          />
        </div>
      </div>

      {/* per-section inputs */}
      <ul className="space-y-1">
        {sections.map((section, index) => {
          const overflow = section.count > totalMarks;
          return (
            <li key={section.subjectId} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[0.6875rem] font-medium text-[var(--text)]">
                {titleOf(section.subjectId)}
              </span>
              <span className="hidden shrink-0 text-[0.5625rem] text-[var(--text-subtle)] sm:inline">
                সমান হলে {even[index] ?? 0}
              </span>
              <div className="flex shrink-0 items-center overflow-hidden rounded-lg border border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => onChange(section.subjectId, Math.max(0, section.count - 1))}
                  disabled={disabled || section.count <= 0}
                  className="h-7 w-6 text-[0.75rem] font-bold text-[var(--text-muted)] transition hover:bg-[var(--surface-muted)] disabled:opacity-40"
                  aria-label={`${titleOf(section.subjectId)} ১ নম্বর কম`}
                >
                  −
                </button>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={section.count}
                  onChange={(event) =>
                    onChange(section.subjectId, Math.max(0, Math.min(200, Number(event.target.value) || 0)))
                  }
                  disabled={disabled}
                  className={cn(
                    "h-7 w-12 border-x border-[var(--border)] bg-transparent text-center text-[0.75rem] font-semibold tabular-nums outline-none focus:bg-[var(--brand-soft)]",
                    overflow ? "text-red-600" : "text-[var(--text)]",
                  )}
                  aria-label={`${titleOf(section.subjectId)} নম্বর`}
                />
                <button
                  type="button"
                  onClick={() => onChange(section.subjectId, Math.min(200, section.count + 1))}
                  disabled={disabled || section.count >= 200}
                  className="h-7 w-6 text-[0.75rem] font-bold text-[var(--text-muted)] transition hover:bg-[var(--surface-muted)] disabled:opacity-40"
                  aria-label={`${titleOf(section.subjectId)} ১ নম্বর বেশি`}
                >
                  +
                </button>
              </div>
              <button
                type="button"
                onClick={() => onChange(section.subjectId, marks.target - (marks.sum - section.count))}
                disabled={disabled}
                className="shrink-0 rounded-md border border-dashed border-[var(--border)] px-1.5 py-0.5 text-[0.5625rem] font-semibold text-[var(--text-subtle)] transition hover:border-[var(--brand)]/50 hover:text-[var(--brand)] disabled:opacity-40"
                title="এই অংশকে বাকিটা দিয়ে যোগফল পূর্ণ করুন"
              >
                পূর্ণ
              </button>
            </li>
          );
        })}
      </ul>
      {sections.length === 0 ? (
        <p className="text-[0.625rem] text-[var(--text-subtle)]">বিষয় বাছাই করলে এখানে নম্বর ভাগ করা যাবে।</p>
      ) : null}
    </div>
  );
}
