/**
 * Which exams the routine should own, and what state each should be in.
 *
 * Pure functions only — no database, no clock of its own. The route that calls
 * these passes in what it read, and the decisions are unit-testable. This file
 * exists because the automation engine had a real gap: it reacted perfectly to
 * *changes* (`jh_log_routine_change` → decision → `jh_apply_exam_sync`) but
 * never asked "what should exist right now?". A published routine with no exams
 * produced silence, and exams whose window had closed stayed `published`
 * forever, so the daily-exam list filled up with dead papers.
 *
 * The governing rule stays the same as `./automation`: never touch an exam a
 * student has answered, and never resurrect a plan that was archived on purpose.
 */

// ---------------------------------------------------------------------------
// Shapes (the narrow columns the planner actually needs)
// ---------------------------------------------------------------------------

export type RoutineDay = {
  /** ISO date, `YYYY-MM-DD`, in Dhaka terms. */
  date: string;
  /** How many routine sessions that day holds — a day with none is not a day. */
  sessions: number;
  /** Slot labels in the day, used only for display ("P1 · P2 · P3"). */
  slots: string[];
};

export type ExistingExam = {
  id: string;
  /** The routine day this exam was generated from; null for hand-made exams. */
  routine_date: string | null;
  status: "draft" | "published" | "cancelled" | "completed" | "archived";
  starts_at: string;
  ends_at: string;
  result_release_at: string;
  has_submitted_attempts: boolean;
};

export type PlanSnapshot = {
  id: string;
  title_bn: string;
  status: "draft" | "published" | "archived";
  start_date: string | null;
  end_date: string | null;
};

/** What the planner wants to happen to one exam that already exists. */
export type LifecycleAction = {
  kind: "complete" | "cancel";
  examId: string;
  routineDate: string | null;
  reason: string;
};

/** A routine day that should have an exam and does not. */
export type MissingDay = {
  date: string;
  sessions: number;
  slots: string[];
  /** True when the day is already past — a draft is pointless, record it instead. */
  stale: boolean;
};

export type RoutineAudit = {
  /** Days in the routine with no exam at all. */
  missing: MissingDay[];
  /** Exams whose end passed but whose status still claims they are live. */
  lifecycle: LifecycleAction[];
  /** Exams that look fine. */
  healthy: number;
  /** Days that are in the past — counted separately so the UI can exclude them. */
  pastDays: number;
  futureDays: number;
};

// ---------------------------------------------------------------------------
// Clock handling
// ---------------------------------------------------------------------------

/** Dhaka is a fixed +06:00 offset; the app never observes DST here. */
export const DHAKA_OFFSET_MS = 6 * 3600_000;

/** Today's date in Dhaka as `YYYY-MM-DD`. */
export function dhakaToday(now: Date = new Date()): string {
  return new Date(now.getTime() + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Where an exam should sit given the clock.
 *
 * `result_release_at` is the last moment the exam has any meaning: the score is
 * out, so nothing can be answered and nothing can change. That — not `ends_at`
 * — is the line for `completed`, because an exam that ended five minutes ago
 * may still be releasing results.
 *
 * Drafts are never auto-completed: a draft that was never published has no
 * student impact, and silently flipping it would destroy the admin's work.
 */
export function lifecycleFor(
  exam: ExistingExam,
  now: Date = new Date(),
): LifecycleAction | null {
  if (exam.status !== "published") return null;
  if (exam.has_submitted_attempts) {
    // Students answered. Even once the window closes the row must be closed
    // gracefully, which `completed` does — it keeps the paper and the results.
    const closed = new Date(exam.result_release_at).getTime();
    if (Number.isFinite(closed) && now.getTime() >= closed) {
      return {
        kind: "complete",
        examId: exam.id,
        routineDate: exam.routine_date,
        reason: "ফলাফল প্রকাশের সময় পেরিয়েছে — সম্পন্ন হিসেবে চিহ্নিত",
      };
    }
    return null;
  }
  const closed = new Date(exam.result_release_at).getTime();
  if (!Number.isFinite(closed) || now.getTime() < closed) return null;
  return {
    kind: "complete",
    examId: exam.id,
    routineDate: exam.routine_date,
    reason: "শিক্ষার্থী অংশ নেয়নি এবং সময় পেরিয়েছে — সম্পন্ন হিসেবে চিহ্নিত",
  };
}

/**
 * The full audit for one course/plan.
 *
 * `graceDays` is deliberate: a day that just passed (yesterday) must not be
 * reported as a missing exam the moment the clock rolls over, because the
 * admin may still be inside the generation window. Only days older than the
 * grace period, and days from *today* forward, are candidates.
 */
export function auditRoutine(
  plan: PlanSnapshot | null,
  days: RoutineDay[],
  exams: ExistingExam[],
  options: { now?: Date; graceDays?: number } = {},
): RoutineAudit {
  const now = options.now ?? new Date();
  const graceDays = options.graceDays ?? 0;
  const today = dhakaToday(now);

  // An archived or draft plan is not the live schedule; auditing it would
  // report hundreds of "missing exams" for a plan nobody is studying.
  if (!plan || plan.status !== "published") {
    return { missing: [], lifecycle: [], healthy: 0, pastDays: 0, futureDays: 0 };
  }

  const byDate = new Map<string, ExistingExam>();
  for (const exam of exams) {
    if (!exam.routine_date) continue;
    if (exam.status === "archived") continue;
    // One exam per routine day is the rule the generator follows; if history
    // holds duplicates, the live one wins so we never propose a second paper.
    const current = byDate.get(exam.routine_date);
    if (!current || (current.status === "cancelled" && exam.status !== "cancelled")) {
      byDate.set(exam.routine_date, exam);
    }
  }

  const lifecycle: LifecycleAction[] = [];
  const seen = new Set<string>();
  for (const exam of exams) {
    // Only the representative exam per day decides lifecycle; a cancelled
    // duplicate must not be "completed" as well.
    if (exam.routine_date && byDate.get(exam.routine_date)?.id !== exam.id) continue;
    if (seen.has(exam.id)) continue;
    seen.add(exam.id);
    const action = lifecycleFor(exam, now);
    if (action) lifecycle.push(action);
  }

  const missing: MissingDay[] = [];
  let pastDays = 0;
  let futureDays = 0;
  let healthy = 0;

  for (const day of days) {
    if (day.sessions <= 0) continue;
    const existing = byDate.get(day.date);
    if (existing && existing.status !== "cancelled") {
      healthy += 1;
      continue;
    }
    // `dayAge` counts forward from today, so an older day is negative.
    const age = dayAge(today, day.date);
    const isPast = age < -graceDays;
    if (isPast) pastDays += 1;
    else futureDays += 1;
    if (isPast) {
      // Older than the grace window: a paper can no longer be sat, so this is
      // a bookkeeping gap, not a "create it now" instruction.
      missing.push({ date: day.date, sessions: day.sessions, slots: day.slots, stale: true });
      continue;
    }
    missing.push({ date: day.date, sessions: day.sessions, slots: day.slots, stale: false });
  }

  missing.sort((a, b) => a.date.localeCompare(b.date));
  return { missing, lifecycle, healthy, pastDays, futureDays };
}

/** Whole days from `today` to `date`; negative means the date is in the past. */
export function dayAge(today: string, date: string): number {
  const t = Date.parse(`${today}T00:00:00Z`);
  const d = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(t) || Number.isNaN(d)) return 0;
  return Math.round((d - t) / 86_400_000);
}

// ---------------------------------------------------------------------------
// What a generated exam is called, and what it asks
// ---------------------------------------------------------------------------

/**
 * A title a student can identify a week later.
 *
 * The previous generator titled every paper "রুটিন পরীক্ষা — ০১/১২/২০২৬" on a
 * plan whose exams stopped at day 90; the title carried a date but not the
 * *day* or the plan, so two exams from different plans on the same date were
 * indistinguishable. Both are included here.
 */
export function examTitleFor(plan: PlanSnapshot, day: RoutineDay, dayNumber: number | null): {
  title_bn: string;
  title_en: string;
} {
  const slots = day.slots.filter(Boolean);
  const slotPart = slots.length > 0 ? ` · ${slots.join(" · ")}` : "";
  const dayPart = dayNumber === null ? "" : ` (দিন ${toBn(dayNumber)})`;
  return {
    title_bn: `${plan.title_bn}${dayPart} — ${toBnDate(day.date)}${slotPart}`,
    title_en: `${plan.title_bn}${dayPart} — ${day.date}`,
  };
}

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];

export function toBn(value: number): string {
  return String(value).replace(/[0-9]/g, (digit) => BN_DIGITS[Number(digit)]);
}

export function toBnDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  // `y`/`m`/`d` arrive as strings from the split; the day and month are
  // numbers to drop any leading zero, the year is already plain.
  if (!y || !m || !d) return iso;
  return `${toBn(Number(d))}/${toBn(Number(m))}/${toBn(Number(y))}`;
}

// ---------------------------------------------------------------------------
// Difficulty from what the student actually knows
// ---------------------------------------------------------------------------

export type TopicMastery = {
  topic_id: string;
  attempted: number;
  correct: number;
};

/**
 * Picks the difficulty for a day's paper from the student body's real accuracy.
 *
 * Why per-topic: a routine day mixes P1 (the day's main subject) with lighter
 * subjects, and those have different histories. One course-wide difficulty
 * would make the P1 block too easy while a strong student's revision block
 * starves.
 *
 * The thresholds come from what the exam actually measures, not from a guess:
 * below 45% accuracy the exam is too hard to be useful as practice, above 75%
 * it stops discriminating. Rows with fewer than 5 attempts are ignored — one
 * unlucky student must not move a whole paper.
 */
export function difficultyForTopics(
  topicIds: string[],
  mastery: TopicMastery[],
): "easy" | "medium" | "hard" {
  const wanted = new Set(topicIds);
  let attempted = 0;
  let correct = 0;
  for (const row of mastery) {
    if (!wanted.has(row.topic_id)) continue;
    if (row.attempted < 5) continue;
    attempted += row.attempted;
    correct += row.correct;
  }
  if (attempted === 0) return "medium";
  const accuracy = correct / attempted;
  if (accuracy < 0.45) return "easy";
  if (accuracy > 0.75) return "hard";
  return "medium";
}
