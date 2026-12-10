"use client";

import * as React from "react";
import { Check, Plus } from "lucide-react";
import { cn } from "@/lib/cn";
import type { Subject, SubjectCount } from "./types";

/**
 * The 10-subject bar.
 *
 * Any number of subjects may be selected — one, three, or all ten. The old
 * builder's "exactly three distinct subjects" rule is gone; the only thing this
 * component enforces is that a selected subject can be deselected and that a
 * deselected one never contributes marks.
 *
 * Each pill carries the subject's own approved question count, so the admin can
 * see where the bank is thin before committing to a split.
 */
export function SubjectBar({
  subjects,
  counts,
  selectedIds,
  onToggle,
  onSelectAll,
  onClear,
  disabled,
}: {
  subjects: Subject[];
  counts: SubjectCount[];
  selectedIds: string[];
  onToggle: (subjectId: string) => void;
  onSelectAll: () => void;
  onClear: () => void;
  disabled?: boolean;
}) {
  const countOf = React.useMemo(() => {
    const map = new Map<string, SubjectCount>();
    for (const row of counts) map.set(row.subjectId, row);
    return map;
  }, [counts]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h3 className="text-[0.8125rem] font-bold text-[var(--text)]">বিষয় নির্বাচন</h3>
          <span className="text-[0.625rem] text-[var(--text-subtle)]">
            ১ থেকে {subjects.length || 10}টি বিষয় — যত ইচ্ছা
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onSelectAll}
            disabled={disabled}
            className="rounded-lg border border-[var(--border)] px-2 py-1 text-[0.625rem] font-semibold text-[var(--text-muted)] transition hover:border-[var(--brand)]/50 hover:text-[var(--brand)] disabled:opacity-50"
          >
            সব বাছাই
          </button>
          <button
            type="button"
            onClick={onClear}
            disabled={disabled || selectedIds.length === 0}
            className="rounded-lg border border-[var(--border)] px-2 py-1 text-[0.625rem] font-semibold text-[var(--text-muted)] transition hover:border-[var(--danger)]/50 hover:text-[var(--danger)] disabled:opacity-50"
          >
            সব বাদ
          </button>
        </div>
      </div>

      <div
        role="group"
        aria-label="বিষয় নির্বাচন"
        className="flex flex-wrap gap-1.5 rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)] p-2"
      >
        {subjects.length === 0 ? (
          <p className="px-1 py-2 text-[0.6875rem] text-[var(--text-subtle)]">
            এই কোর্সে কোনো সক্রিয় বিষয় নেই।
          </p>
        ) : null}
        {subjects.map((subject) => {
          const selected = selectedIds.includes(subject.id);
          const counts_ = countOf.get(subject.id);
          const approved = counts_?.approved ?? 0;
          const pending = counts_?.pending ?? 0;
          const empty = approved + pending === 0;
          return (
            <button
              key={subject.id}
              type="button"
              role="switch"
              aria-checked={selected}
              onClick={() => onToggle(subject.id)}
              disabled={disabled}
              title={
                empty
                  ? "এই বিষয়ে কোনো প্রশ্ন নেই — নির্বাচন করলে পুরো প্রশ্নব্যাংক থেকে ব্যাকফিল হবে"
                  : `${approved} অনুমোদিত · ${pending} অপেক্ষমাণ`
              }
              className={cn(
                "group inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[0.6875rem] font-semibold transition",
                selected
                  ? "border-[var(--brand)] bg-[var(--brand)] text-white shadow-sm"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:border-[var(--brand)]/50 hover:text-[var(--text)]",
                disabled && "opacity-60",
              )}
            >
              <span
                className={cn(
                  "flex size-3.5 items-center justify-center rounded-full border",
                  selected ? "border-white/70 bg-white/20" : "border-[var(--border)]",
                )}
                aria-hidden
              >
                {selected ? <Check className="size-2.5" strokeWidth={3} /> : <Plus className="size-2.5" />}
              </span>
              <span className="max-w-[9rem] truncate">{subject.title_bn}</span>
              <span
                className={cn(
                  "rounded-full px-1.5 py-px text-[0.5625rem] tabular-nums",
                  selected
                    ? "bg-white/20 text-white"
                    : empty
                      ? "bg-[var(--surface-sunken)] text-[var(--text-subtle)]"
                      : approved > 0
                        ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300"
                        : "bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
                )}
              >
                {approved}
                {pending > 0 ? `+${pending}` : ""}
              </span>
            </button>
          );
        })}
      </div>
      <p className="text-[0.5625rem] leading-relaxed text-[var(--text-subtle)]">
        সবুজ সংখ্যা = অনুমোদিত+যাচাইকৃত, <span className="text-amber-600 dark:text-amber-400">+N</span> = রিভিউ-অপেক্ষমাণ।
        বিষয় না বাছলে দৈনিক রুটিন নিজে বিষয় ঠিক করবে।
      </p>
    </div>
  );
}
