/**
 * Routine → exam automation: the DECISION layer.
 *
 * The database detects routine changes and applies decided actions atomically
 * (`jh_log_routine_change`, `jh_apply_exam_sync`). Everything in between — which
 * exam a change affects, and whether that exam may be touched — is decided here,
 * as pure functions, so the rules can be tested without a database and read
 * without reading plpgsql.
 *
 * The governing rule from the brief:
 *
 *   "Routine changes must never modify started exams, completed exams, student
 *    submitted attempts, historical question snapshots or published results."
 *
 * That rule is enforced by the freeze trigger regardless of what this file
 * decides. This file exists so that the *normal* case produces a clear log row
 * instead of an exception: "we wanted to move this exam, but it has already
 * started, so nothing was changed."
 */

import { isFrozen, type ExamTiming } from "./status";

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type GenerationPolicy = "one_per_day" | "selected_days" | "weekly" | "topic_based" | "manual" | "none";
export type PublishedSync = "auto" | "approval" | "never";

export type GenerationRule = {
  id: string;
  course_id: string;
  plan_id: string | null;
  name_bn: string;
  generation_policy: GenerationPolicy;
  selected_days: number[];
  weekdays: number[];
  question_count: number;
  pyq_count: number;
  practice_count: number;
  duration_minutes: number;
  published_sync: PublishedSync;
  follow_date_changes: boolean;
  is_enabled: boolean;
};

export type DetectedChange = {
  id: string;
  course_id: string;
  plan_id: string | null;
  routine_id: string | null;
  routine_date: string | null;
  change_type: "topic_changed" | "date_changed" | "day_created" | "day_deleted" | "plan_archived" | "manual_run";
  status: string;
  detail_bn: string;
  details: Record<string, unknown> | null;
};

export type LinkedExam = ExamTiming & {
  id: string;
  course_id: string;
  title_bn: string;
  sync_status: string;
  source_plan_id: string | null;
  source_routine_day: string | null;
  routine_id: string | null;
  config_version: number;
  duration_minutes: number;
  has_submitted_attempts: boolean;
};

/** The narrow instruction the SQL applier understands. */
export type SyncAction =
  | { kind: "reschedule"; logId: string; scheduleId: string; payload: { deltaDays: number } }
  | { kind: "cancel_exam"; logId: string; scheduleId: string }
  | { kind: "create_draft"; logId: string; payload: Record<string, unknown> }
  | { kind: "mark_synced"; logId: string; detail: string }
  | { kind: "mark_pending"; logId: string; detail: string }
  | { kind: "mark_frozen"; logId: string; detail: string }
  | { kind: "mark_cancelled"; logId: string; detail: string };

export type PlanOutcome = {
  actions: SyncAction[];
  /** Human summary for the dashboard, in Bengali, one line per change. */
  summary: { logId: string; decision: string; reason: string }[];
};

// ---------------------------------------------------------------------------
// Rule resolution
// ---------------------------------------------------------------------------

/**
 * A plan-specific rule always beats the course-wide default. A disabled rule
 * means "this plan is not automated", not "fall back to the course default" —
 * otherwise an admin could not switch automation off for one plan.
 */
export function resolveRule(rules: GenerationRule[], courseId: string, planId: string | null): GenerationRule | null {
  const forCourse = rules.filter((rule) => rule.course_id === courseId && rule.is_enabled);
  const planRule = planId ? forCourse.find((rule) => rule.plan_id === planId) : undefined;
  if (planRule) return planRule;
  return forCourse.find((rule) => rule.plan_id === null) ?? null;
}

/** Which routine days does this rule want an exam for? */
export function wantsExamForDay(rule: GenerationRule, dayNumber: number | null, weekday: number | null): boolean {
  switch (rule.generation_policy) {
    case "none":
    case "manual":
    case "topic_based":
      return false;
    case "one_per_day":
      return true;
    case "selected_days":
      if (dayNumber === null) return false;
      // Selected days are plan day numbers; every step is also honoured when a
      // single number is given ("day 7 only") — the list is explicit either way.
      return rule.selected_days.includes(dayNumber);
    case "weekly":
      if (weekday === null) return false;
      return rule.weekdays.length === 0 ? false : rule.weekdays.includes(weekday);
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Linking
// ---------------------------------------------------------------------------

/**
 * Finds the exam a change is about. Preference order matters:
 *
 *  1. an exam that points at this exact routines row (`routine_id`)
 *  2. an exam generated for the same plan + routine day
 *
 * Both are scoped to the change's course. An exam from another course can never
 * be returned, even if ids collide through bad data.
 */
export function findLinkedExam(change: DetectedChange, exams: LinkedExam[]): LinkedExam | null {
  const sameCourse = exams.filter((exam) => exam.course_id === change.course_id);
  if (change.routine_id) {
    const direct = sameCourse.find((exam) => exam.routine_id === change.routine_id);
    if (direct) return direct;
  }
  if (change.plan_id && change.routine_date) {
    return (
      sameCourse.find(
        (exam) =>
          exam.source_plan_id === change.plan_id &&
          exam.source_routine_day === change.routine_date &&
          exam.status !== "archived",
      ) ?? null
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/**
 * Decides what to do about ONE detected routine change.
 *
 * The three-way answer matches the brief's synchronisation policy exactly:
 *
 *  - exam is frozen (live / completed / has attempts)  → change nothing, log it
 *  - exam is still a draft                             → always safe to update
 *  - exam is published but not started                 → policy decides:
 *        auto     → update now
 *        approval → pending review, wait for an admin
 *        never    → pending review as well (the admin is told, nothing moves)
 */
export function decideForChange(
  change: DetectedChange,
  rule: GenerationRule | null,
  linked: LinkedExam | null,
  context: { now?: Date; previousRoutineDate?: string | null } = {},
): PlanOutcome {
  const now = context.now ?? new Date();
  const actions: SyncAction[] = [];
  const summary: PlanOutcome["summary"] = [];

  const decide = (decision: string, reason: string) => summary.push({ logId: change.id, decision, reason });

  // --- no rule and no exam: nothing to do, and nothing to report -------------
  if (!linked && !rule) {
    return { actions: [], summary: [] };
  }

  // --- a brand-new day, with no exam yet -----------------------------------
  if (!linked) {
    if (!rule || !rule.is_enabled) {
      return { actions: [], summary: [] };
    }
    if (change.change_type !== "day_created") {
      // A topic/date change on a day that has no exam is not actionable.
      return { actions: [], summary: [] };
    }
    if (!wantsExamForDay(rule, null, null)) {
      // Topic-day rules need the day's topics; the runner supplies dayNumber
      // and weekday through `context` when it knows them.
      const dayNumber = Number((change.details as Record<string, unknown> | null)?.day_number ?? Number.NaN);
      const weekday = Number((change.details as Record<string, unknown> | null)?.weekday ?? Number.NaN);
      if (!wantsExamForDay(rule, Number.isFinite(dayNumber) ? dayNumber : null, Number.isFinite(weekday) ? weekday : null)) {
        actions.push({ kind: "mark_synced", logId: change.id, detail: "এই নিয়মে এই দিনের পরীক্ষা স্বয়ংক্রিয়ভাবে তৈরি হয় না" });
        decide("এড়িয়ে যাওয়া হয়েছে", "নিয়ম অনুযায়ী এই দিনে পরীক্ষা তৈরি হয় না");
        return { actions, summary };
      }
    }
    // No clock time here on purpose: the routine knows the DAY, and the rule
    // knows the length. `jh_apply_exam_sync` derives the 17:00–21:30 Asia/Dhaka
    // window from the routine date (`jh_routine_day_timing`) and builds the
    // paper's composition from that day's own routine rows
    // (`jh_routine_day_composition`). Sending a guessed `startsAt` from the
    // planner would be a second source of truth.
    actions.push({
      kind: "create_draft",
      logId: change.id,
      payload: {
        ruleId: rule.id,
        questionCount: rule.question_count,
        durationMinutes: rule.duration_minutes,
        pyqCount: rule.pyq_count,
        practiceCount: rule.practice_count,
      },
    });
    decide("ড্রাফট তৈরি হবে", "নতুন রুটিন দিনের জন্য নিয়ম অনুযায়ী ড্রাফট পরীক্ষা তৈরি হবে");
    return { actions, summary };
  }

  // --- an exam exists: is it touchable? ------------------------------------
  if (isFrozen(linked, { hasSubmittedAttempts: linked.has_submitted_attempts, now })) {
    actions.push({
      kind: "mark_frozen",
      logId: change.id,
      detail: "পরীক্ষা শুরু/শেষ হয়েছে বা শিক্ষার্থীর উত্তর আছে — কিছু বদলানো হয়নি",
    });
    decide("ফ্রোজেন", "পরীক্ষা ইতিমধ্যে শুরু/শেষ — রুটিন বদলালেও পরীক্ষা অপরিবর্তিত");
    return { actions, summary };
  }

  const isDraft = linked.status === "draft";
  const policy: PublishedSync = rule?.published_sync ?? "approval";

  /** Applies the publish policy for a change that would alter the exam. */
  const mutate = (action: SyncAction, what: string): void => {
    if (isDraft || policy === "auto") {
      actions.push(action);
      decide(isDraft ? "আপডেট হয়েছে" : "স্বয়ংক্রিয় আপডেট", what);
      return;
    }
    actions.push({
      kind: "mark_pending",
      logId: change.id,
      detail: `প্রকাশিত পরীক্ষা — অনুমোদন প্রয়োজন: ${what}`,
    });
    decide("অনুমোদন অপেক্ষমাণ", `প্রকাশিত পরীক্ষা, নিয়ম = ${policy === "never" ? "কখনো না" : "অনুমোদন সাপেক্ষ"}`);
  };

  switch (change.change_type) {
    case "date_changed": {
      if (!rule?.follow_date_changes) {
        actions.push({ kind: "mark_synced", logId: change.id, detail: "তারিখ অনুসরণ বন্ধ — পরীক্ষার সময় অপরিবর্তিত" });
        decide("অপরিবর্তিত", "নিয়মে “তারিখ অনুসরণ” বন্ধ আছে");
        return { actions, summary };
      }
      const previous = context.previousRoutineDate;
      if (!previous || !change.routine_date) {
        actions.push({ kind: "mark_pending", logId: change.id, detail: "আগের তারিখ অজানা — সময় হাতে ঠিক করতে হবে" });
        decide("হস্তক্ষেপ প্রয়োজন", "আগের তারিখ জানা যায়নি, তাই কত দিন সরাতে হবে তা নির্ধারণ করা যায়নি");
        return { actions, summary };
      }
      const deltaDays = daysBetween(previous, change.routine_date);
      if (deltaDays === 0) {
        actions.push({ kind: "mark_synced", logId: change.id, detail: "তারিখ কার্যত বদলায়নি" });
        decide("অপরিবর্তিত", "তারিখ একই আছে");
        return { actions, summary };
      }
      mutate(
        { kind: "reschedule", logId: change.id, scheduleId: linked.id, payload: { deltaDays } },
        `রুটিনের দিন ${deltaDays > 0 ? "+" : ""}${deltaDays} দিন সরেছে, তাই পরীক্ষাও একই পরিমাণ সরবে`,
      );
      return { actions, summary };
    }

    case "day_deleted": {
      mutate(
        { kind: "cancel_exam", logId: change.id, scheduleId: linked.id },
        "রুটিন দিন মুছে ফেলা হয়েছে, তাই সংশ্লিষ্ট পরীক্ষা বাতিল হবে",
      );
      return { actions, summary };
    }

    case "plan_archived": {
      actions.push({
        kind: "mark_pending",
        logId: change.id,
        detail: "প্ল্যান আর্কাইভ/ড্রাফট — সংশ্লিষ্ট পরীক্ষা পর্যালোচনা করুন",
      });
      decide("পর্যালোচনা প্রয়োজন", "রুটিন প্ল্যান আর প্রকাশিত নয়");
      return { actions, summary };
    }

    case "topic_changed": {
      // The exam's questions were chosen at publish time. Changing the routine
      // topic does NOT rewrite a paper under the students' feet — "nothing" is
      // the correct default, and revalidation is an explicit admin action.
      actions.push({
        kind: "mark_pending",
        logId: change.id,
        detail: "রুটিনের টপিক বদলেছে — প্রশ্নের প্রাপ্যতা আবার যাচাই করুন",
      });
      decide("যাচাই প্রয়োজন", "টপিক বদলেছে; প্রকাশিত প্রশ্নপত্র স্বয়ংক্রিয়ভাবে বদলানো হয় না");
      return { actions, summary };
    }

    case "day_created":
    default: {
      // An exam already covers this day; a duplicate would be wrong.
      actions.push({ kind: "mark_synced", logId: change.id, detail: "এই দিনের পরীক্ষা ইতিমধ্যে আছে" });
      decide("অপরিবর্তিত", "এই দিনে ইতিমধ্যে একটি পরীক্ষা আছে");
      return { actions, summary };
    }
  }
}

// ---------------------------------------------------------------------------
// Plan-level aggregation
// ---------------------------------------------------------------------------

export function planSync(
  changes: DetectedChange[],
  rules: GenerationRule[],
  exams: LinkedExam[],
  context: { now?: Date } = {},
): PlanOutcome & { perChange: PlanOutcome[] } {
  const actions: SyncAction[] = [];
  const summary: PlanOutcome["summary"] = [];
  const perChange: PlanOutcome[] = [];

  for (const change of changes) {
    const rule = resolveRule(rules, change.course_id, change.plan_id);
    const linked = findLinkedExam(change, exams);
    const outcome = decideForChange(change, rule, linked, context);
    perChange.push(outcome);
    actions.push(...outcome.actions);
    summary.push(...outcome.summary);
  }

  return { actions, summary, perChange };
}

// ---------------------------------------------------------------------------
// Coverage / issues, for the dashboard
// ---------------------------------------------------------------------------

export type Coverage = {
  routineDays: number;
  linkedExams: number;
  synced: number;
  pending: number;
  outOfSync: number;
  frozen: number;
  failed: number;
  coveragePercent: number;
};

export function computeCoverage(input: {
  routineDays: number;
  exams: { sync_status: string; source_plan_id: string | null }[];
}): Coverage {
  const linked = input.exams.filter((exam) => exam.source_plan_id !== null);
  const count = (status: string) => linked.filter((exam) => exam.sync_status === status).length;
  const synced = count("synced");
  return {
    routineDays: input.routineDays,
    linkedExams: linked.length,
    synced,
    pending: count("pending_review"),
    outOfSync: count("out_of_sync"),
    frozen: count("frozen"),
    failed: count("failed"),
    coveragePercent:
      input.routineDays > 0 ? Math.min(100, Math.round((synced / input.routineDays) * 100)) : 0,
  };
}

export type SyncIssue = {
  severity: "critical" | "warning" | "info";
  code: string;
  message: string;
  scheduleId?: string;
};

/**
 * Turns the raw state into the "issues to fix" list the reference design shows.
 * Each issue names a concrete next action, because a warning nobody can act on
 * is noise.
 */
export function detectIssues(input: {
  exams: LinkedExam[];
  rules: GenerationRule[];
  courseId: string;
  now?: Date;
}): SyncIssue[] {
  const now = input.now ?? new Date();
  const issues: SyncIssue[] = [];
  const courseRules = input.rules.filter((rule) => rule.course_id === input.courseId && rule.is_enabled);

  for (const exam of input.exams) {
    if (exam.sync_status === "failed") {
      issues.push({
        severity: "critical",
        code: "sync_failed",
        message: `“${exam.title_bn}” সিঙ্ক করা যায়নি — আবার চালান`,
        scheduleId: exam.id,
      });
    }
    if (exam.sync_status === "out_of_sync") {
      issues.push({
        severity: "warning",
        code: "out_of_sync",
        message: `“${exam.title_bn}” রুটিনের সাথে মিলছে না`,
        scheduleId: exam.id,
      });
    }
    if (
      exam.status === "published" &&
      !exam.has_submitted_attempts &&
      new Date(exam.starts_at).getTime() < now.getTime() &&
      new Date(exam.ends_at).getTime() > now.getTime()
    ) {
      issues.push({
        severity: "info",
        code: "live_frozen",
        message: `“${exam.title_bn}” এখন লাইভ — রুটিন বদলালেও এর কনফিগ বদলাবে না`,
        scheduleId: exam.id,
      });
    }
    if (exam.source_plan_id && courseRules.length === 0) {
      issues.push({
        severity: "warning",
        code: "no_rule",
        message: `“${exam.title_bn}” রুটিন-লিংকড, কিন্তু কোনো সক্রিয় অটোমেশন নিয়ম নেই`,
        scheduleId: exam.id,
      });
    }
  }
  return issues;
}
