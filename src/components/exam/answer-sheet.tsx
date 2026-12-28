"use client";

import * as React from "react";
import Link from "next/link";
import {
  Check, ChevronDown, CircleCheck, CircleDashed, CircleX, Download, ListFilter, MinusCircle,
  Printer, Search, TriangleAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatNumber, toBengaliDigits } from "@/lib/format";
import { cn } from "@/lib/cn";
import type { ReviewItem, SelfMark, SelfMarks } from "@/lib/types";

const OPTION_KEYS = ["ক", "খ", "গ", "ঘ", "ঙ"];

/**
 * Result state of one question. "flagged" is not a fourth answer — it is the
 * review mark the student can add, kept separate so nobody confuses "I will
 * look at it again" with "I answered it".
 */
export type SheetStatus = "correct" | "wrong" | "unanswered" | "lost";
export type SheetFilter = "all" | "correct" | "wrong" | "unanswered" | "lost" | "flagged";

/**
 * Status used both by the tally and by the per-row chip.
 *
 * `lost` is the honest case found in production: the student DID pick an option
 * but the answer never reached the server (save failed / paper was submitted
 * with a pending write), so it scored 0. Showing it as "অনুত্তরিত" would deny
 * they ever answered; showing it as "ভুল" would blame them for the loss.
 */
export function statusOf(item: ReviewItem): SheetStatus {
  const selected = item.selected_option;
  if (selected === null || selected === undefined) return "unanswered";
  if (item.correct_option === null || item.correct_option === undefined || item.correct_option < 0) {
    return "lost";
  }
  if (item.is_correct) return "correct";
  return "wrong";
}

export function tally(items: ReviewItem[]) {
  let correct = 0;
  let wrong = 0;
  let unanswered = 0;
  let lost = 0;
  for (const item of items) {
    const status = statusOf(item);
    if (status === "correct") correct += 1;
    else if (status === "wrong") wrong += 1;
    else if (status === "lost") lost += 1;
    else unanswered += 1;
  }
  return { correct, wrong, unanswered, lost, answered: correct + wrong, total: items.length };
}

/** Score the server would have produced for the answers on screen. */
export function recomputeScore(
  items: ReviewItem[],
  marks: { positive: number; negative: number },
) {
  let score = 0;
  for (const item of items) {
    const status = statusOf(item);
    if (status === "correct") score += marks.positive;
    else if (status === "wrong") score -= marks.negative;
  }
  return Math.round(score * 100) / 100;
}

/**
 * The 답안지 (OMR-style answer sheet).
 *
 * Two modes share one layout so a student recognises it immediately:
 *  - `preview` (exam still running): checklist rows, so they can tick right /
 *    wrong / not answered / flagged and spot mistakes before submitting.
 *  - `result` (submitted): the same row shape now carries the verdict chips.
 *
 * Both are colour-blind safe: every state has a shape (✓ × —) and a text label,
 * never colour alone.
 */
export function AnswerSheet({
  items,
  mode,
  flaggedIds,
  showKey,
  markLabel = "পর্যালোচনা",
  onToggleFlag,
  selfMarks,
  onSelfMark,
}: {
  items: ReviewItem[];
  mode: "preview" | "result";
  flaggedIds: string[];
  showKey: boolean;
  markLabel?: string;
  /** The student's own ticks (checklist mode). */
  selfMarks?: SelfMarks;
  onSelfMark?: (questionId: string, mark: SelfMark | null) => void;
  /**
   * Supplied while the paper is still open: the mark is then persisted through
   * the exam session (it survives a refresh). On a submitted attempt there is
   * nothing to save, so the sheet keeps it locally.
   */
  onToggleFlag?: (questionId: string) => void;
}) {
  const [flagged, setFlagged] = React.useState<Set<string>>(() => new Set(flaggedIds));
  const [filter, setFilter] = React.useState<SheetFilter>("all");
  const [query, setQuery] = React.useState("");
  const [compact, setCompact] = React.useState(false);

  const counts = React.useMemo(() => {
    const base = tally(items);
    return {
      ...base,
      flagged: items.filter((i) => (onToggleFlag ? flaggedIds.includes(i.question_id) : flagged.has(i.question_id))).length,
    };
  }, [items, flagged, flaggedIds, onToggleFlag]);

  const visible = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter((item) => {
      if (filter === "flagged" && !isFlagged(item.question_id)) return false;
      if (filter !== "all" && filter !== "flagged" && statusOf(item) !== filter) return false;
      if (!needle) return true;
      return (
        String(item.position).includes(needle) ||
        item.statement.toLowerCase().includes(needle) ||
        item.options.some((option) => option?.toLowerCase().includes(needle))
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, flagged, flaggedIds, onToggleFlag, filter, query]);

  // Derived, not copied: while the caller owns the marks (`onToggleFlag`) the
  // prop IS the truth, so a refreshed session can never drift out of sync.
  const isFlagged = (questionId: string) =>
    onToggleFlag ? flaggedIds.includes(questionId) : flagged.has(questionId);

  const toggleFlag = (questionId: string) => {
    if (onToggleFlag) {
      onToggleFlag(questionId);
      return;
    }
    setFlagged((current) => {
      const next = new Set(current);
      if (next.has(questionId)) next.delete(questionId);
      else next.add(questionId);
      return next;
    });
  };

  const pending = mode === "preview" ? items.filter((item) => statusOf(item) === "unanswered").length : 0;

  return (
    <section className="mt-5" aria-labelledby="sheet-h">
      <div className="jh-card overflow-hidden">
        {/* Header + tallies */}
        <div className="jh-hero-field border-b border-[var(--border)] p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="sheet-h" className="text-[1rem] font-bold tracking-[-0.02em] text-[var(--text)]">
                {mode === "preview" ? "আপনার উত্তরপত্র" : "উত্তরপত্র"}
              </h2>
              <p className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                {mode === "preview"
                  ? "জমা দেওয়ার আগে নিচের তালিকা মিলিয়ে নিন — প্রতিটি প্রশ্নে টিক দিতে পারেন: সঠিক / ভুল / অনুত্তরিত, আর “পরে দেখব”। আপনার টিক শুধু আপনার জন্য — স্কোরে কোনো প্রভাব নেই।"
                  : showKey
                    ? "প্রতিটি প্রশ্নে আপনার উত্তর, সঠিক উত্তর ও সংক্ষিপ্ত ব্যাখ্যা একসাথে।"
                    : "আপনার দেওয়া উত্তরগুলো এখানে — সঠিক উত্তর ক্লাসের সবাই জমা দেওয়ার পর দেখা যাবে।"}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[0.6875rem] font-semibold text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                <Printer className="size-3.5" aria-hidden /> প্রিন্ট
              </button>
              {mode === "result" ? (
                <Link
                  href="#review-h"
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[0.6875rem] font-semibold text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  <Download className="size-3.5" aria-hidden /> ব্যাখ্যা
                </Link>
              ) : null}
            </div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <TallyChip
              icon={<CircleCheck className="size-3.5" />}
              label="সঠিক"
              value={counts.correct}
              tone="text-mint-700 dark:text-mint-400"
              active={filter === "correct"}
              onClick={() => setFilter(filter === "correct" ? "all" : "correct")}
            />
            <TallyChip
              icon={<CircleX className="size-3.5" />}
              label="ভুল"
              value={counts.wrong}
              tone="text-red-600 dark:text-red-400"
              active={filter === "wrong"}
              onClick={() => setFilter(filter === "wrong" ? "all" : "wrong")}
            />
            <TallyChip
              icon={<CircleDashed className="size-3.5" />}
              label="অনুত্তরিত"
              value={counts.unanswered}
              tone="text-[var(--text-muted)]"
              active={filter === "unanswered"}
              onClick={() => setFilter(filter === "unanswered" ? "all" : "unanswered")}
            />
            <TallyChip
              icon={<MinusCircle className="size-3.5" />}
              label={markLabel}
              value={counts.flagged}
              tone="text-amber-700 dark:text-amber-400"
              active={filter === "flagged"}
              onClick={() => setFilter(filter === "flagged" ? "all" : "flagged")}
            />
          </div>

          {mode === "result" && counts.lost > 0 ? (
            <p className="mt-2.5 rounded-lg bg-amber-50 px-3 py-2 text-[0.75rem] leading-relaxed text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
              <b>{formatNumber(counts.lost)}টি</b> প্রশ্নে আপনি উত্তর বেছেছিলেন, কিন্তু সেটি সার্ভারে
              পৌঁছায়নি — তাই নম্বর হয়নি। নিচে ওই প্রশ্নগুলো <b>সংরক্ষিত হয়নি</b> হিসেবে দেখানো হয়েছে।
            </p>
          ) : null}

          {mode === "preview" && pending > 0 ? (
            <p className="mt-2.5 rounded-lg bg-amber-50 px-3 py-2 text-[0.75rem] leading-relaxed text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
              <b>{formatNumber(pending)}টি</b> প্রশ্নে এখনো উত্তর দেওয়া হয়নি — চাইলে ফিরে গিয়ে দিতে পারেন।
            </p>
          ) : null}
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] px-4 py-2.5">
          <label className="flex items-center gap-1.5 text-[0.75rem] font-medium text-[var(--text-muted)]">
            <ListFilter className="size-3.5" aria-hidden />
            দেখান
            <span className="relative inline-flex">
              <select
                value={filter}
                onChange={(event) => setFilter(event.target.value as SheetFilter)}
                className="appearance-none rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-2.5 pr-7 text-[0.75rem] font-semibold text-[var(--text)] outline-none focus:border-[var(--brand)]"
                aria-label="উত্তরপত্র ফিল্টার"
              >
                <option value="all">সব প্রশ্ন ({formatNumber(counts.total)})</option>
                <option value="correct">সঠিক ({formatNumber(counts.correct)})</option>
                <option value="wrong">ভুল ({formatNumber(counts.wrong)})</option>
                <option value="unanswered">অনুত্তরিত ({formatNumber(counts.unanswered)})</option>
                {counts.lost > 0 ? (
                  <option value="lost">সংরক্ষিত হয়নি ({formatNumber(counts.lost)})</option>
                ) : null}
                <option value="flagged">{markLabel} ({formatNumber(counts.flagged)})</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--text-subtle)]" aria-hidden />
            </span>
          </label>

          <label className="relative flex min-w-[8rem] flex-1 items-center gap-1.5 sm:max-w-[14rem]">
            <Search className="pointer-events-none absolute left-2 size-3.5 text-[var(--text-subtle)]" aria-hidden />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="প্রশ্ন খুঁজুন…"
              aria-label="প্রশ্ন খুঁজুন"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-7 pr-2 text-[0.75rem] text-[var(--text)] outline-none placeholder:text-[var(--text-subtle)] focus:border-[var(--brand)]"
            />
          </label>

          <button
            type="button"
            onClick={() => setCompact((value) => !value)}
            aria-pressed={compact}
            className={cn(
              "rounded-lg px-2 py-1.5 text-[0.6875rem] font-semibold ring-1",
              compact
                ? "bg-[var(--brand-soft)] text-[var(--brand)] ring-transparent"
                : "bg-[var(--surface)] text-[var(--text-muted)] ring-[var(--border)]",
            )}
          >
            {compact ? "বিস্তারিত" : "সংক্ষিপ্ত"}
          </button>

          <span className="ml-auto text-[0.6875rem] tabular-nums text-[var(--text-subtle)]">
            {formatNumber(visible.length)} / {formatNumber(items.length)}
          </span>
        </div>

        {/* Rows */}
        {visible.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-[0.875rem] font-semibold text-[var(--text)]">এই ফিল্টারে কোনো প্রশ্ন নেই</p>
            <button
              type="button"
              onClick={() => {
                setFilter("all");
                setQuery("");
              }}
              className="mt-2 text-[0.8125rem] font-semibold text-[var(--brand)] hover:underline"
            >
              সব প্রশ্ন দেখুন
            </button>
          </div>
        ) : (
          <ol className="divide-y divide-[var(--border)]">
            {visible.map((item) => {
              const status = statusOf(item);
              const marked = isFlagged(item.question_id);
              return (
                <li
                  key={item.question_id}
                  id={`q-${item.position}`}
                  className={cn(
                    "px-3 py-2.5 sm:px-4",
                    marked && "bg-amber-50/60 dark:bg-amber-500/5",
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    {/* Position + status icon */}
                    <span className="flex flex-col items-center gap-1 pt-0.5">
                      <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-[var(--surface-sunken)] px-1 text-[0.6875rem] font-bold tabular-nums text-[var(--text-muted)]">
                        {toBengaliDigits(item.position)}
                      </span>
                      <StatusIcon status={status} />
                    </span>

                    <div className="min-w-0 flex-1">
                      <p
                        className={cn(
                          "font-bangla text-[0.875rem] leading-[1.7] text-[var(--text)]",
                          compact ? "line-clamp-1" : "line-clamp-2",
                        )}
                      >
                        {item.statement}
                      </p>

                      {/* OMR dots: the student's own answer, always visible */}
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                        <span className="text-[0.625rem] font-semibold uppercase tracking-[0.08em] text-[var(--text-subtle)]">
                          আপনার উত্তর
                        </span>
                        <div className="flex items-center gap-1" role="group" aria-label={`প্রশ্ন ${item.position} আপনার উত্তর`}>
                          {item.options.map((_, index) => {
                            const picked = item.selected_option === index;
                            const isKey = showKey && item.correct_option === index;
                            return (
                              <span
                                key={index}
                                className={cn(
                                  "relative inline-flex size-6 items-center justify-center rounded-full border text-[0.625rem] font-bold",
                                  picked && isKey && "border-mint-600 bg-mint-600 text-white",
                                  picked && !isKey && status === "lost" && "border-amber-500 bg-amber-500 text-white",
                                  picked && !isKey && status !== "lost" && "border-red-500 bg-red-500 text-white",
                                  !picked && isKey && "border-dashed border-mint-600 text-mint-700 dark:text-mint-400",
                                  !picked && !isKey && "border-[var(--border-strong)] text-[var(--text-subtle)]",
                                )}
                                title={isKey ? `${OPTION_KEYS[index]} — সঠিক উত্তর` : OPTION_KEYS[index]}
                              >
                                {OPTION_KEYS[index]}
                              </span>
                            );
                          })}
                        </div>

                        {status === "unanswered" ? (
                          <span className="text-[0.6875rem] font-medium text-[var(--text-subtle)]">দেওয়া হয়নি</span>
                        ) : null}
                        {status === "lost" ? (
                          <Badge tone="warning">
                            <TriangleAlert className="size-3" aria-hidden /> সংরক্ষিত হয়নি
                          </Badge>
                        ) : null}

                        {/* Verdict chips — only when the key is available */}
                        {showKey && status === "correct" ? (
                          <Badge tone="success">
                            <Check className="size-3" aria-hidden /> সঠিক
                          </Badge>
                        ) : null}
                        {showKey && status === "wrong" ? (
                          <Badge tone="danger">
                            <CircleX className="size-3" aria-hidden /> ভুল
                          </Badge>
                        ) : null}
                        {showKey && status === "unanswered" ? <Badge tone="neutral">অনুত্তরিত</Badge> : null}

                        <div className="ml-auto flex items-center gap-1">
                          {(["correct", "wrong", "unanswered", "lost"] as const).map((option) => {
                            const own = selfMarks?.[item.question_id];
                            // UI label → stored mark ("অনুত্তরিত" is stored as
                            // `not_answered`, never guessed from the answer).
                            const mark: SelfMark | null =
                              option === "correct"
                                ? "correct"
                                : option === "wrong"
                                  ? "wrong"
                                  : option === "unanswered"
                                    ? "not_answered"
                                    : null;
                            // "সংরক্ষিত হয়নি" cannot be self-ticked: it describes what
                            // the server did, not what the student thinks.
                            const clickable = Boolean(onSelfMark) && mark !== null;
                            const checked = clickable ? own === mark : status === option;
                            return (
                              <button
                                key={option}
                                type="button"
                                disabled={!clickable}
                                onClick={() => {
                                  if (mark) onSelfMark?.(item.question_id, mark);
                                }}
                                aria-pressed={checked}
                                title={clickable ? "নিজের বিচারে টিক দিন" : undefined}
                                className={cn(
                                  "inline-flex items-center gap-0.5 rounded-md border px-1.5 py-1 text-[0.625rem] font-semibold transition-colors",
                                  checked
                                    ? option === "correct"
                                      ? "border-mint-300 bg-mint-50 text-mint-700 dark:border-mint-600/40 dark:bg-mint-600/15 dark:text-mint-300"
                                      : option === "wrong"
                                        ? "border-red-300 bg-red-50 text-red-700 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-300"
                                        : option === "lost"
                                          ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200"
                                          : "border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--text-muted)]"
                                    : "border-[var(--border)] text-[var(--text-subtle)]",
                                  clickable && "hover:border-[var(--brand)] hover:text-[var(--text)]",
                                  !clickable && "cursor-default",
                                )}
                              >
                                <ChecklistBox
                                  on={checked}
                                  tone={option === "lost" ? "amber" : "brand"}
                                />
                                {option === "correct"
                                  ? "সঠিক"
                                  : option === "wrong"
                                    ? "ভুল"
                                    : option === "lost"
                                      ? "সংরক্ষিত নয়"
                                      : "অনুত্তরিত"}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            onClick={() => toggleFlag(item.question_id)}
                            aria-pressed={marked}
                            className={cn(
                              "inline-flex items-center gap-1 rounded-md border px-1.5 py-1 text-[0.625rem] font-semibold transition-colors",
                              marked
                                ? "border-amber-300 bg-amber-100 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/20 dark:text-amber-200"
                                : "border-[var(--border)] text-[var(--text-subtle)] hover:text-[var(--text-muted)]",
                            )}
                            title="আবার দেখতে চাই"
                          >
                            <ChecklistBox on={marked} tone="amber" />
                            {markLabel}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}

function TallyChip({
  icon, label, value, tone, active, onClick,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  tone: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors",
        active
          ? "border-[var(--brand)] bg-[var(--brand-soft)]"
          : "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)]",
      )}
    >
      <span className={cn("inline-flex items-center gap-1 text-[0.6875rem] font-semibold", tone)}>
        {icon}
        {label}
      </span>
      <span className="text-[0.875rem] font-bold tabular-nums text-[var(--text)]">{toBengaliDigits(value)}</span>
    </button>
  );
}

function StatusIcon({ status }: { status: SheetStatus }) {
  if (status === "correct") return <CircleCheck className="size-3.5 text-mint-600" aria-label="সঠিক" />;
  if (status === "wrong") return <CircleX className="size-3.5 text-red-500" aria-label="ভুল" />;
  if (status === "lost") return <TriangleAlert className="size-3.5 text-amber-500" aria-label="সংরক্ষিত হয়নি" />;
  return <CircleDashed className="size-3.5 text-[var(--text-subtle)]" aria-label="অনুত্তরিত" />;
}

/**
 * A tiny drawn checkbox: no OS styling, identical in dark mode and in print.
 * The unticked state uses `--border-strong` (3.4:1 on white, 3.1:1 on the dark
 * card) because at 50% opacity it fell to ~2.3:1 and all but vanished on a
 * phone in sunlight.
 */
function ChecklistBox({ on, tone = "brand" }: { on: boolean; tone?: "brand" | "amber" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-2.5 shrink-0 items-center justify-center rounded-[3px] border",
        on
          ? tone === "amber"
            ? "border-amber-500 bg-amber-500 text-white"
            : "border-current bg-current text-white"
          : "border-[var(--border-strong)]",
      )}
    >
      {on ? (
        <svg viewBox="0 0 12 12" className="size-2" fill="none" stroke="currentColor" strokeWidth="2.2">
          <path d="M2 6.2 4.6 8.8 10 3.4" />
        </svg>
      ) : null}
    </span>
  );
}
